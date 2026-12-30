import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { Manifest, ManifestEntry } from "../src/tools/receipts-inbox/manifest";
import { runPull } from "../src/tools/receipts-inbox/pull";
import type { CliRun } from "../src/shared/run-lock/cli";
import { logRun, runLogged } from "../src/shared/write-path/cli";
import { fakePorts } from "../src/sandbox/fakes/ports";
import { DEMO_PERSON, DEMO_PROGRAM, DEMO_RUN, logRows, toolSpreadsheetIn } from "./helpers/log-rows";
import { FakeInboxDrive } from "./receipts-inbox-fakes";

const INBOX = ["2026 Test Finances", "Receipts inbox"];

/** The inbox fake with a download that records where each file went. */
class PullDrive extends FakeInboxDrive {
  downloads: { fileId: string; localPath: string }[] = [];

  override async download(fileId: string, localPath: string): Promise<void> {
    this.downloads.push({ fileId, localPath });
  }
}

const entry = (fileId: string, driveName: string, extra: Partial<ManifestEntry> = {}): ManifestEntry => ({
  fileId,
  driveName,
  md5: `md5-${fileId}`,
  localPath: `dl/${fileId}.pdf`,
  status: "new",
  read: null,
  ...extra,
});

function setup(manifest: Manifest = { entries: [] }) {
  const drive = new PullDrive();
  const inboxId = drive.addPath(INBOX);
  const lines: string[] = [];
  const dirs: string[] = [];
  const ports = {
    drive,
    makeDir: (path: string) => void dirs.push(path),
    log: (line: string) => void lines.push(line),
  };
  const options = (dryRun: boolean) => ({ dryRun, inboxPaths: [INBOX], localDir: "dl", manifest });
  return { drive, inboxId, lines, dirs, ports, options };
}

describe("runPull", () => {
  it("downloads each new PDF and adds it to the manifest as new and unread", async () => {
    const s = setup({
      entries: [
        entry("scan-a", "Scan A.pdf", {
          status: "filed",
          filed: { tab: "(6) June 2026", row: 3, name: "Bakery_€4.80_04.06.2026.pdf" },
        }),
      ],
    });
    s.drive.addScan(s.inboxId, "scan-a", "Scan A.pdf", "md5-a");
    s.drive.addScan(s.inboxId, "scan-b", "Scan B.pdf", "md5-b");
    s.drive.addScan(s.inboxId, "scan-c", "Scan C.pdf", "md5-c");

    const result = await runPull(s.ports, s.options(false));

    expect(s.dirs).toEqual(["dl"]);
    // Joined as this platform joins paths (#78a).
    const [b, c] = [join("dl", "scan-b.pdf"), join("dl", "scan-c.pdf")];
    expect(s.drive.downloads).toEqual([
      { fileId: "scan-b", localPath: b },
      { fileId: "scan-c", localPath: c },
    ]);
    expect(result.pulled).toEqual([
      { fileId: "scan-b", driveName: "Scan B.pdf", md5: "md5-b", localPath: b },
      { fileId: "scan-c", driveName: "Scan C.pdf", md5: "md5-c", localPath: c },
    ]);
    expect(result.known).toBe(1);
    expect(result.manifest.entries.map((e) => [e.fileId, e.status, e.read])).toEqual([
      ["scan-a", "filed", null],
      ["scan-b", "new", null],
      ["scan-c", "new", null],
    ]);
    expect(result.manifest.entries[0]!.filed).toEqual({
      tab: "(6) June 2026",
      row: 3,
      name: "Bakery_€4.80_04.06.2026.pdf",
    });
  });

  it("in a dry run downloads nothing and leaves the manifest as it was, but still lists the new PDFs", async () => {
    const before: Manifest = { entries: [entry("scan-a", "Scan A.pdf")] };
    const s = setup(before);
    s.drive.addScan(s.inboxId, "scan-a", "Scan A.pdf", "md5-a");
    s.drive.addScan(s.inboxId, "scan-b", "Scan B.pdf", "md5-b");

    const result = await runPull(s.ports, s.options(true));

    expect(s.drive.downloads).toEqual([]);
    expect(result.pulled.map((p) => p.fileId)).toEqual(["scan-b"]);
    expect(result.manifest).toEqual(before);
    expect(result.known).toBe(1);
  });

  it("lists a file that is not a PDF so it is scanned again, and does not pull it", async () => {
    const s = setup();
    s.drive.addScan(s.inboxId, "photo", "Till.jpg", "md5-p", "image/jpeg");
    s.drive.addScan(s.inboxId, "odd", "Odd", "md5-o").mimeType = undefined;
    s.drive.addScan(s.inboxId, "scan-b", "Scan B.pdf", "md5-b");

    const result = await runPull(s.ports, s.options(false));

    expect(s.lines).toEqual([
      "Not a PDF, scan it again: Till.jpg (image/jpeg)",
      "Not a PDF, scan it again: Odd (unknown type)",
    ]);
    expect(result.pulled.map((p) => p.fileId)).toEqual(["scan-b"]);
    expect(result.notPdf.map((f) => f.name)).toEqual(["Till.jpg", "Odd"]);
  });

  it("takes an empty MD5 when Drive gives none", async () => {
    const s = setup();
    s.drive.addScan(s.inboxId, "scan-b", "Scan B.pdf", "md5-b");
    s.drive.files[0]!.md5Checksum = undefined;

    const result = await runPull(s.ports, s.options(false));

    expect(result.pulled[0]!.md5).toBe("");
  });

  it("stops before any download when the inbox folder is missing, and never creates it", async () => {
    const s = setup();
    const missing = ["2026 Test Finances", "No such inbox"];

    await expect(runPull(s.ports, { ...s.options(false), inboxPaths: [missing] })).rejects.toThrow(
      "No inbox folder at 2026 Test Finances / No such inbox",
    );
    expect(s.drive.folders.map((f) => f.name)).toEqual(INBOX);
    expect(s.drive.downloads).toEqual([]);
  });
});

// #52b step 7: pull only reads Google, so a live, logged pull adds only its two run rows to the log.
describe("runPull on the write path", () => {
  it("logs only run started and run finished", async () => {
    const fakes = fakePorts(DEMO_PROGRAM, { now: new Date("2026-11-14T14:20:05.000Z"), person: DEMO_PERSON });
    const { toolFolder, tool } = await toolSpreadsheetIn(fakes);
    fakes.drive.putFile(fakes.drive.addPath(INBOX), "Scan 1.pdf", new TextEncoder().encode("%PDF-scan"));
    const run: CliRun = { lockLine: `taken (run ${DEMO_RUN})`, shouldStop: () => false, runId: DEMO_RUN, person: DEMO_PERSON };
    const logging = logRun(fakes, run, {
      via: "CLI receipts-inbox pull",
      why: "Pull new scans from the inbox",
      dryRun: false,
      toolSpreadsheet: tool,
      version: "0.1.0",
      offsetMinutes: () => 60,
    });

    const { result, log } = await runLogged(
      logging,
      async (ports) =>
        runPull(
          { drive: await ports.openDrive(), makeDir: fakes.disk.makeDir, log: () => {} },
          { dryRun: false, inboxPaths: [INBOX], localDir: "/local/receipts-inbox", manifest: { entries: [] } },
        ),
      (r) => `Pulled ${r.pulled.length} new PDFs`,
    );

    expect(result.pulled).toHaveLength(1);
    expect((await logRows(fakes, toolFolder)).map((r) => [r.Kind, r.Why])).toEqual([
      ["log made", "The first change of 2026 starts its log"],
      ["run started", "Pull new scans from the inbox"],
      ["run finished", "Pulled 1 new PDFs"],
    ]);
    expect(log.summaryRows).toEqual([
      ["Log rows", 2],
      ["Refused (filled cell)", 0],
    ]);
  });
});

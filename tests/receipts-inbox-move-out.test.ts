// moveOutOfInbox (#61a): the move `file` made for copies and personal-card receipts until 61a, extracted unchanged
// for the app's Personal Card action (61c) and #64's. Synthetic data only.

import { describe, expect, it } from "vitest";
import { receiptsInboxPath, resolveDriveTarget, type SpreadsheetTarget } from "../src/shared/config";
import type { ChangeKeys } from "../src/shared/write-path/changes";
import { withLog } from "../src/shared/write-path/run";
import { COPY_WHY, moveOutOfInbox, PERSONAL_WHY } from "../src/tools/receipts-inbox/move-out";
import { fakePorts } from "../src/sandbox/fakes/ports";
import { YEAR_FOLDER } from "./amazon-receipts-fakes";
import { FakeInboxDrive } from "./receipts-inbox-fakes";
import { DEMO_PERSON, DEMO_PROGRAM, demoContext, logRows, toolSpreadsheetIn } from "./helpers/log-rows";

const INBOX = [YEAR_FOLDER, "TEST", "Receipts inbox"];
const PERSONAL = [YEAR_FOLDER, "TEST", "Personal cards"];
const DUPLICATES = [YEAR_FOLDER, "TEST", "Duplicates"];

function world() {
  const drive = new FakeInboxDrive();
  const inboxId = drive.addPath(INBOX);
  drive.addScan(inboxId, "file1", "Scan file1.pdf", "md5-file1");
  drive.addScan(inboxId, "file2", "Scan file2.pdf", "md5-file2");
  const scans = [
    { fileId: "file1", name: "Scan file1.pdf" },
    { fileId: "file2", name: "Scan file2.pdf" },
  ];
  return { drive, inboxId, scans };
}

function recordingKeys(): { calls: string[]; keys: ChangeKeys } {
  const calls: string[] = [];
  return {
    calls,
    keys: {
      assign: (key, why, what) => calls.push(`assign ${key} "${why}" files ${(what.files ?? []).join(",")}`),
      under: async (_key, _why, body) => body(() => ""),
    },
  };
}

describe("moveOutOfInbox", () => {
  it("moves each scan to the folder under its own name, creating the folder, main scan first", async () => {
    const w = world();
    const { keys } = recordingKeys();
    const moved = await moveOutOfInbox(w.drive, {
      inboxId: w.inboxId,
      path: PERSONAL,
      scans: w.scans,
      why: PERSONAL_WHY,
      keys,
      dryRun: false,
      taken: new Map(),
    });
    expect(moved).toEqual({ name: "Scan file1.pdf", moved: ["file1", "file2"], error: null });
    const personal = w.drive.folders.find((f) => f.name === "Personal cards")!;
    expect(w.drive.files.map((f) => [f.id, f.name, f.folderId])).toEqual([
      ["file1", "Scan file1.pdf", personal.id],
      ["file2", "Scan file2.pdf", personal.id],
    ]);
  });

  it("sets the properties a scan comes with in its move, and none for one without", async () => {
    const w = world();
    const { keys } = recordingKeys();
    await moveOutOfInbox(w.drive, {
      inboxId: w.inboxId,
      path: PERSONAL,
      scans: [{ ...w.scans[0]!, properties: { "scan.personalCard": "0007" } }, w.scans[1]!],
      why: PERSONAL_WHY,
      keys,
      dryRun: false,
      taken: new Map(),
    });
    expect(w.drive.files.map((f) => f.properties)).toEqual([{ "scan.personalCard": "0007" }, {}]);
    expect(w.drive.moves.map((m) => "properties" in m.opts)).toEqual([true, false]);
    // One write for each scan: the decision is in its move.
    expect(w.drive.propertyWrites).toHaveLength(1);
  });

  it("gives a name already in the folder a (2), and remembers the names it gave across calls", async () => {
    const w = world();
    w.drive.addFile(w.drive.addPath(DUPLICATES), "Scan file1.pdf");
    const taken = new Map<string, Set<string>>();
    const { keys } = recordingKeys();
    const opts = { inboxId: w.inboxId, path: DUPLICATES, why: COPY_WHY, keys, dryRun: false, taken };
    const first = await moveOutOfInbox(w.drive, { ...opts, scans: [w.scans[0]!] });
    const second = await moveOutOfInbox(w.drive, {
      ...opts,
      scans: [{ fileId: "file2", name: "Scan file1.pdf" }],
    });
    expect(first.name).toBe("Scan file1 (2).pdf");
    expect(second.name).toBe("Scan file1 (3).pdf");
  });

  it("moves nothing in a dry run, and says what the name would be", async () => {
    const w = world();
    const { keys } = recordingKeys();
    const moved = await moveOutOfInbox(w.drive, {
      inboxId: w.inboxId,
      path: PERSONAL,
      scans: w.scans,
      why: PERSONAL_WHY,
      keys,
      dryRun: true,
      taken: new Map(),
    });
    expect(moved).toEqual({ name: "Scan file1.pdf", moved: [], error: null });
    expect(w.drive.moves).toEqual([]);
    expect(w.drive.folders.some((f) => f.name === "Personal cards")).toBe(false);
  });

  it("gives the error when a move fails, and leaves the scan in the inbox", async () => {
    const w = world();
    w.drive.moveFile = async () => {
      throw new Error("Drive said no");
    };
    const { keys } = recordingKeys();
    const moved = await moveOutOfInbox(w.drive, {
      inboxId: w.inboxId,
      path: PERSONAL,
      scans: w.scans,
      why: PERSONAL_WHY,
      keys,
      dryRun: false,
      taken: new Map(),
    });
    expect(moved).toEqual({ name: null, moved: [], error: "Drive said no" });
    expect(w.drive.files.every((f) => f.folderId === w.inboxId)).toBe(true);
  });

  it("assigns the receipt's scans to its main scan's key, with the Why", async () => {
    const w = world();
    const { calls, keys } = recordingKeys();
    await moveOutOfInbox(w.drive, {
      inboxId: w.inboxId,
      path: PERSONAL,
      scans: w.scans,
      why: PERSONAL_WHY,
      keys,
      dryRun: false,
      taken: new Map(),
    });
    expect(calls).toEqual([`assign file1 "Paid with a personal card" files file1,file2`]);
  });
});

describe("moveOutOfInbox through the write path", () => {
  const FINANCE: SpreadsheetTarget = { id: "demo-test-copy", isProduction: false, label: "the test copy" };
  const DRIVE = resolveDriveTarget(DEMO_PROGRAM, {});

  it("logs every scan's move first, as one Change for the receipt", async () => {
    const fakes = fakePorts(DEMO_PROGRAM, { now: new Date("2026-11-19T14:20:05.000Z"), person: DEMO_PERSON });
    const { toolFolder, tool } = await toolSpreadsheetIn(fakes);
    await fakes.sheet(FINANCE.id).addMonth("(10) October 2026", []);
    const inboxPath = receiptsInboxPath(DEMO_PROGRAM, DRIVE, 2026);
    const inboxId = fakes.drive.addPath(inboxPath);
    fakes.drive.addScan(inboxId, "file1", "Scan 0001.pdf", "md5-file1");
    fakes.drive.addScan(inboxId, "file2", "Scan 0002.pdf", "md5-file2");
    const logged = withLog(fakes, demoContext(tool));

    const moved = await moveOutOfInbox(await logged.openDrive(), {
      inboxId,
      path: [...inboxPath.slice(0, -1), "Personal cards"],
      scans: [
        { fileId: "file1", name: "Scan 0001.pdf" },
        { fileId: "file2", name: "Scan 0002.pdf" },
      ],
      why: PERSONAL_WHY,
      keys: logged,
      dryRun: false,
      taken: new Map(),
    });

    expect(moved.moved).toEqual(["file1", "file2"]);
    const rows = (await logRows(fakes, toolFolder)).filter((r) => r.Kind === "file moved");
    expect(rows.map((r) => r["Old value"])).toEqual(["Scan 0001.pdf", "Scan 0002.pdf"]);
    expect(new Set(rows.map((r) => r.Change)).size).toBe(1);
    expect(rows.every((r) => r.Why === PERSONAL_WHY)).toBe(true);
  });
});

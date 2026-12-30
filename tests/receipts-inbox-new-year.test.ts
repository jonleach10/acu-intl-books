// Two years' receipts inboxes in one run (#402): from January to March, December's scans still wait in last year's inbox.
// The runs themselves, on the in-memory fakes. Synthetic data only.

import { describe, expect, it } from "vitest";
import { type FakePorts, fakePorts } from "../src/sandbox/fakes/ports";
import { cell } from "../src/sandbox/fakes/sheets";
import { monthFolderPath, receiptsInboxPath, resolveDriveTarget, type SpreadsheetTarget } from "../src/shared/config";
import { parseAliasTable } from "../src/tools/import-bank-statement/aliases";
import { type Manifest, validateManifest } from "../src/tools/receipts-inbox/manifest";
import { runPull } from "../src/tools/receipts-inbox/pull";
import { pullEmail } from "../src/tools/receipts-inbox/pull-email";
import { runFile } from "../src/tools/receipts-inbox/run";
import { DEMO_PERSON, DEMO_PROGRAM } from "./helpers/log-rows";

const DECEMBER = "(12) December 2026";
const JANUARY = "(1) January 2027";
const FINANCE: SpreadsheetTarget = { id: "demo-test-copy", isProduction: false, label: "the test copy" };
const DRIVE = resolveDriveTarget(DEMO_PROGRAM, {});
/** The years a run reads on 04.01.2027, newest first. */
const YEARS = [2027, 2026];
const inboxPath = (year: number): string[] => receiptsInboxPath(DEMO_PROGRAM, DRIVE, year);
const monthFolder = (w: World, year: number, month: number): string =>
  w.fakes.drive.addPath(monthFolderPath(DEMO_PROGRAM, DRIVE, year, month));

interface World {
  fakes: FakePorts;
  /** Each year's inbox, by its folder ID. */
  last: string;
  current: string;
}

function world(): World {
  const fakes = fakePorts(DEMO_PROGRAM, { now: new Date("2027-01-04T12:00:00"), person: DEMO_PERSON });
  return { fakes, last: fakes.drive.addPath(inboxPath(2026)), current: fakes.drive.addPath(inboxPath(2027)) };
}

const pdf = (text: string) => new TextEncoder().encode(`%PDF-${text}`);

it("pull finds the scans in both, the newest year's first", async () => {
  const { fakes, last, current } = world();
  fakes.drive.putFile(last, "December scan.pdf", pdf("december"));
  fakes.drive.putFile(current, "January scan.pdf", pdf("january"));

  const { manifest } = await runPull(
    { drive: fakes.drive, makeDir: fakes.disk.makeDir, log: () => {} },
    { dryRun: false, inboxPaths: YEARS.map(inboxPath), localDir: "/demo/inbox", manifest: { entries: [] } },
  );

  expect(manifest.entries.map((e) => e.driveName)).toEqual(["January scan.pdf", "December scan.pdf"]);
});

describe("pull-email", () => {
  async function pulled({ fakes }: World): Promise<Manifest> {
    const { gmail, drive, disk } = fakes;
    gmail.messages.set("m1", {
      payload: {
        mimeType: "multipart/mixed",
        headers: [
          { name: "From", value: "Netzmuster <rechnung@netzmuster.example>" },
          { name: "Subject", value: "Rechnung" },
          { name: "Date", value: "Wed, 30 Dec 2026 09:15:00 +0100" },
        ],
        parts: [{ mimeType: "application/pdf", filename: "Rechnung.pdf", body: { attachmentId: "a1" } }],
      },
      attachments: { a1: "%PDF-attachment" },
    });
    gmail.labels.set("Demo", ["m1"]);
    const result = await pullEmail(
      {
        gmail,
        drive,
        print: fakes.printHtml,
        makeDir: disk.makeDir,
        writeFile: disk.writeFileSync,
        log: () => {},
      },
      {
        dryRun: false,
        label: "Demo",
        query: null,
        inboxPaths: YEARS.map(inboxPath),
        localDir: "/demo/inbox",
        manifest: { entries: [] },
      },
    );
    expect(result.problems).toEqual([]);
    return result.manifest;
  }

  it("lists a document an earlier pull left in last year's inbox, rather than uploading it again", async () => {
    const w = world();
    const left = w.fakes.drive.addFile(w.last, "Left.pdf", { gmailMessageId: "m1", part: "1" });

    const { entries } = await pulled(w);

    expect(w.fakes.drive.uploads).toEqual([]);
    expect(entries).toMatchObject([
      { fileId: left.id, driveName: "Left.pdf", source: { gmailMessageId: "m1", part: 1 } },
    ]);
  });

  it("uploads to the newest, and gives a new document no name that last year's inbox has", async () => {
    const w = world();
    w.fakes.drive.addFile(w.last, "Email 2026-12-30 Netzmuster - Rechnung.pdf");

    await pulled(w);

    expect(w.fakes.drive.uploads.map((u) => [u.folderId, u.name])).toEqual([
      [w.current, "Email 2026-12-30 Netzmuster - Rechnung (2).pdf"],
    ]);
  });
});

describe("file", () => {
  const scan = (fileId: string, amount: string, date: string, parts?: string[]) => ({
    fileId,
    driveName: `${fileId}.pdf`,
    md5: `md5-${fileId}`,
    localPath: `/demo/${fileId}.pdf`,
    status: "new",
    read: { vendor: "Kaufmuster", amount, date, kind: "receipt", paidBy: "card" },
    ...(parts ? { parts } : {}),
  });
  const row = (date: string, amount: string) =>
    [date, "KAUFMUSTER MUSTERSTADT EG", amount, "Groceries", "", "", ""].map((text) => cell(text));

  async function filed({ fakes }: World, years: number[], entries: object[]) {
    const result = await runFile(
      { sheets: fakes.sheet(FINANCE.id), drive: fakes.drive, mergePdfs: fakes.mergePdfs, log: () => {} },
      {
        dryRun: false,
        manifest: validateManifest({ entries }),
        aliases: parseAliasTable({ vendors: [], credits: [], creditDefault: "PAYMENT" }),
        program: DEMO_PROGRAM,
        years,
        mergedDir: "/demo/merged",
        targets: { sheet: FINANCE, drive: DRIVE, production: false },
      },
    );
    expect(result.problems).toEqual([]);
    return result.manifest.entries;
  }
  const moves = ({ fakes }: World) => fakes.drive.moves.map((m) => [m.fileId, m.opts.from]);

  it("files a scan from each inbox to its own month, moved out of its own inbox", async () => {
    const w = world();
    const sheet = w.fakes.sheet(FINANCE.id);
    await sheet.addMonth(DECEMBER, [row("29.12.2026", "€38.27")]);
    await sheet.addMonth(JANUARY, [row("03.01.2027", "€8.10")]);
    w.fakes.drive.addScan(w.last, "dec", "dec.pdf", "md5-dec");
    w.fakes.drive.addScan(w.current, "jan", "jan.pdf", "md5-jan");

    const entries = await filed(w, YEARS, [scan("dec", "€38.27", "28.12.2026"), scan("jan", "€8.10", "02.01.2027")]);

    expect(entries.map((e) => [e.status, e.filed?.tab])).toEqual([
      ["filed", DECEMBER],
      ["filed", JANUARY],
    ]);
    const folderOf = (id: string) => w.fakes.drive.files.find((f) => f.id === id)!.folderId;
    expect([folderOf("dec"), folderOf("jan")]).toEqual([monthFolder(w, 2026, 12), monthFolder(w, 2027, 1)]);
    expect(moves(w)).toEqual([
      ["dec", w.last],
      ["jan", w.current],
    ]);
  });

  it("combines one payment's scans from both inboxes, each moved out of its own", async () => {
    const w = world();
    await w.fakes.sheet(FINANCE.id).addMonth(DECEMBER, [row("29.12.2026", "€38.27")]);
    w.fakes.drive.addScan(w.last, "page1", "page1.pdf", "md5-page1");
    w.fakes.drive.addScan(w.current, "page2", "page2.pdf", "md5-page2");
    for (const id of ["page1", "page2"]) await w.fakes.disk.writeFile(`/demo/${id}.pdf`, pdf(id));

    const entries = await filed(w, YEARS, [
      scan("page1", "€38.27", "28.12.2026", ["page2.pdf"]),
      scan("page2", "€38.27", "28.12.2026"),
    ]);

    expect(entries.map((e) => e.status)).toEqual(["filed", "filed"]);
    expect(moves(w)).toEqual([
      ["page1", w.last],
      ["page2", w.current],
    ]);
  });

  it("leaves a scan in an inbox of a year it isn't given where it is", async () => {
    const w = world();
    await w.fakes.sheet(FINANCE.id).addMonth(DECEMBER, [row("29.12.2026", "€38.27")]);
    w.fakes.drive.addScan(w.last, "dec", "dec.pdf", "md5-dec");

    const entries = await filed(w, [2027], [scan("dec", "€38.27", "28.12.2026")]);

    expect(entries.map((e) => e.status)).toEqual(["new"]);
    expect(moves(w)).toEqual([]);
  });
});

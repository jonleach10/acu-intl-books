// The reports of receipts-inbox `pull` and `pull-email`, built from real runs over the in-memory fakes and
// read back row by row: every row of the Summary is a count. Synthetic data only.

import { describe, expect, it } from "vitest";
import { countsOnly, parseSummary } from "./helpers/report-summary";
import { MemoryDisk } from "../src/sandbox/fakes/disk";
import { FakeInboxDrive } from "../src/sandbox/fakes/drive";
import { FakeGmail } from "../src/sandbox/fakes/gmail";
import type { GmailPart } from "../src/tools/receipts-inbox/email";
import type { Manifest } from "../src/tools/receipts-inbox/manifest";
import { runPull } from "../src/tools/receipts-inbox/pull";
import { pullEmail } from "../src/tools/receipts-inbox/pull-email";
import { buildPullEmailReport, buildPullReport } from "../src/tools/receipts-inbox/report";

const INBOX = ["2026 Test Finances", "TEST", "Receipts inbox"];
const pdf = (text: string) => new TextEncoder().encode(`%PDF-${text}`);
const b64 = (s: string) => Buffer.from(s, "utf8").toString("base64url");

function message(subject: string, parts: GmailPart[]): GmailPart {
  return {
    mimeType: "multipart/mixed",
    headers: [
      { name: "From", value: "Netzmuster <rechnung@netzmuster.example>" },
      { name: "Subject", value: subject },
      { name: "Date", value: "Wed, 26 Aug 2026 09:15:00 +0200" },
    ],
    parts,
  };
}
const withPdf = message("Ihre Rechnung", [
  { mimeType: "application/pdf", filename: "Rechnung.pdf", body: { attachmentId: "a1" } },
  { mimeType: "application/pdf", filename: "Lieferschein.pdf", body: { attachmentId: "a1" } },
]);
const bodyOnly = message("Ihre Quittung", [{ mimeType: "text/html", body: { data: b64("<p>Betrag 12,00</p>") } }]);

function emailWorld(messages: Record<string, GmailPart>) {
  const gmail = new FakeGmail();
  for (const [id, payload] of Object.entries(messages))
    gmail.messages.set(id, { payload, attachments: { a1: "%PDF-attachment" } });
  gmail.labels.set("To process", Object.keys(messages));
  const disk = new MemoryDisk();
  const drive = new FakeInboxDrive(disk);
  drive.addPath(INBOX);
  const run = (dryRun: boolean, manifest: Manifest = { entries: [] }) =>
    pullEmail(
      {
        gmail,
        drive,
        print: async () => Buffer.from("%PDF-printed"),
        makeDir: disk.makeDir,
        writeFile: disk.writeFileSync,
        log: () => {},
      },
      { dryRun, label: "To process", query: null, inboxPaths: [INBOX], localDir: "/local/receipts-inbox", manifest },
    );
  return { gmail, run };
}

describe("buildPullEmailReport", () => {
  it("counts the PDFs and emails pulled, attachments and printed emails, emails already in the manifest and problems", async () => {
    const w = emailWorld({ m0: bodyOnly });
    const first = await w.run(false);
    w.gmail.messages.set("m1", { payload: withPdf, attachments: { a1: "%PDF-attachment" } });
    w.gmail.messages.set("m2", { payload: bodyOnly, attachments: {} });
    w.gmail.messages.set("m3", { payload: bodyOnly, attachments: {} });
    w.gmail.labels.set("To process", ["m0", "m1", "m2", "m3"]);
    w.gmail.failMessage = "m3";
    const result = await w.run(false, first.manifest);

    const text = buildPullEmailReport(result, {
      date: "2026-11-13",
      driveLabel: "test folder TEST",
      label: "To process",
      query: null,
    }).toString();

    expect(summaryOf(text)).toEqual({
      "PDFs pulled": "3",
      "Emails pulled": "2",
      "PDF attachments": "2",
      "Emails printed, no PDF attached": "1",
      "Emails already in the manifest": "1",
      Problems: "1",
    });
    expect(text).toContain("# ACU Int'l Books: Receipts inbox pull-email");
    expect(text).toContain('Gmail: label "To process". Drive: test folder TEST.');
    expect(text).toContain(
      "| Netzmuster <rechnung@netzmuster.example> | Ihre Quittung | printed | Email 2026-08-26 Netzmuster - Ihre Quittung (2).pdf |",
    );
    expect(text).toContain("- m3: Gmail is down");
  });

  it("in a dry run says what it would pull and that nothing was fetched, and names a Gmail search", async () => {
    const w = emailWorld({ m1: withPdf });
    const result = await w.run(true);

    const text = buildPullEmailReport(result, {
      date: "2026-11-13",
      driveLabel: "test folder TEST",
      label: null,
      query: "from:netzmuster",
    }).toString();

    expect(text).toContain("# ACU Int'l Books: Receipts inbox pull-email — DRY RUN");
    expect(text).toContain('Gmail: search "from:netzmuster".');
    expect(text).toContain("Dry run: nothing uploaded");
    expect(summaryOf(text)).toMatchObject({ "PDFs it would pull": "2", "Emails it would pull": "1" });
  });

  it("gives every Summary row, at 0, for an empty label", async () => {
    const result = await emailWorld({}).run(true);
    const text = buildPullEmailReport(result, {
      date: "2026-11-13",
      driveLabel: "test folder TEST",
      label: "To process",
      query: null,
    }).toString();
    expect(summaryOf(text)).toEqual({
      "PDFs it would pull": "0",
      "Emails it would pull": "0",
      "PDF attachments": "0",
      "Emails printed, no PDF attached": "0",
      "Emails already in the manifest": "0",
      Problems: "0",
    });
    expect(text.match(/^None\.$/gm)).toHaveLength(2);
  });
});

/** The Summary, label to its one value. Every row must be a count. */
function summaryOf(text: string): Record<string, string> {
  const table = parseSummary(text);
  if (table === null) throw new Error("no Summary table");
  const counts = countsOnly(table);
  expect(counts.leftOut).toBe(0);
  return Object.fromEntries(counts.rows.map((r) => [r.label, r.values.join(" ")]));
}

function pullWorld() {
  const disk = new MemoryDisk();
  const drive = new FakeInboxDrive(disk);
  const inboxId = drive.addPath(INBOX);
  const run = (dryRun: boolean, manifest: Manifest = { entries: [] }) =>
    runPull(
      { drive, makeDir: disk.makeDir, log: () => {} },
      { dryRun, inboxPaths: [INBOX], localDir: "/local/receipts-inbox", manifest },
    );
  return { drive, inboxId, run };
}

describe("buildPullReport", () => {
  it("counts the PDFs pulled, the manifest's entries before the run and the files that are not PDFs", async () => {
    const w = pullWorld();
    w.drive.putFile(w.inboxId, "Scan 0001.pdf", pdf("one"));
    const first = await w.run(false);
    w.drive.putFile(w.inboxId, "Scan 0002.pdf", pdf("two"));
    w.drive.putFile(w.inboxId, "Scan 0003.pdf", pdf("three"));
    w.drive.putFile(w.inboxId, "Till photo.jpg", pdf("photo"), "image/jpeg");
    const result = await w.run(false, first.manifest);

    const text = buildPullReport(result, {
      date: "2026-11-13",
      driveLabel: "test folder TEST",
      dryRun: false,
    }).toString();

    expect(summaryOf(text)).toEqual({
      Pulled: "2",
      "Entries in the manifest before the run": "1",
      "Not a PDF, scan it again": "1",
    });
    expect(text).toContain("# ACU Int'l Books: Receipts inbox pull");
    expect(text).toContain("Drive: test folder TEST");
    expect(text).toContain("| Scan 0002.pdf |");
    expect(text).toContain("| Scan 0003.pdf |");
    expect(text).toContain("| Till photo.jpg | image/jpeg |");
  });

  it("in a dry run says Would pull and that nothing was downloaded", async () => {
    const w = pullWorld();
    w.drive.putFile(w.inboxId, "Scan 0001.pdf", pdf("one"));
    const result = await w.run(true);

    const text = buildPullReport(result, {
      date: "2026-11-13",
      driveLabel: "test folder TEST",
      dryRun: true,
    }).toString();

    expect(text).toContain("# ACU Int'l Books: Receipts inbox pull — DRY RUN");
    expect(text).toContain("Dry run: nothing downloaded");
    expect(summaryOf(text)).toEqual({
      "Would pull": "1",
      "Entries in the manifest before the run": "0",
      "Not a PDF, scan it again": "0",
    });
  });

  it("gives every Summary row, at 0, for an empty inbox", async () => {
    const result = await pullWorld().run(true);
    const text = buildPullReport(result, {
      date: "2026-11-13",
      driveLabel: "test folder TEST",
      dryRun: true,
    }).toString();
    expect(summaryOf(text)).toEqual({
      "Would pull": "0",
      "Entries in the manifest before the run": "0",
      "Not a PDF, scan it again": "0",
    });
    expect(text.match(/^None\.$/gm)).toHaveLength(2);
  });
});

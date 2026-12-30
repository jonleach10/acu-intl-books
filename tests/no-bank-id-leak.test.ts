// No output leaks a bank identifier (#187, ADR 0002). Synthetic identifiers are planted in every kind of free text the
// demo data has, the monthly cycle runs on the fakes, then the app's run fails on an error that carries them, and
// everything written out is searched: reports, the log, progress lines, the run lock's record, the problem report, the
// gap export, the app's needs-attention items, the manifest, and Drive and Gmail names and properties. Only the stored bank exports, the finance
// sheet and a receipt's text on this Mac may hold one. Synthetic data only: every IBAN starts with DE00.

import { createHash } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll, describe, expect, it, vi } from "vitest";
import type { ClosedItemsView, MonthsView, ReportPreview, RunEvent, StuckView, SupportView } from "../src/app/api";
import { resolveSpreadsheet } from "../src/shared/config";
import { keyTextOf } from "../src/shared/items/key";
import { ITEM_COLUMNS, type ItemColumn, ITEMS_TAB } from "../src/shared/items/line";
import { LOG_TAB } from "../src/shared/log/format";
import { RUN_LOCK_TAB } from "../src/shared/run-lock/record";
import { HOST, readEvents, sandboxApp, TOKEN } from "../src/sandbox/app-steps/app";
import { generateDemoData, type DemoData } from "../src/sandbox/demo-data/generate";
import { TILL, demoPdf } from "../src/sandbox/demo-data/pdf";
import { DEMO_IBAN } from "../src/sandbox/demo-data/sandbox-profile";
import { FakeReportFiles } from "../src/sandbox/fakes/report-files";
import { cell } from "../src/sandbox/fakes/sheets";
import { type SandboxRun, runSandbox } from "../src/sandbox/run";
import { parseMonthTab } from "../src/shared/tabs";
import { WHOLE_CYCLE } from "./helpers/whole-cycle";

// The report writer's scrub, which the last test takes out to prove the search can fail.
const reportScrub = vi.hoisted(() => ({ off: false }));
vi.mock("../src/shared/bank-ids", async (importOriginal) => {
  const real = await importOriginal<typeof import("../src/shared/bank-ids")>();
  return { ...real, scrubReportText: (text: string) => (reportScrub.off ? text : real.scrubReportText(text)) };
});

const IBAN = "DE00123456781234567890";
const CREDITOR_ID = "DE00ZZZ00000123456";
const MANDATE = "MREF-0000-4711";
const DIGITS = "987654321098";

/** Every value searched for. The demo account's IBAN is in the demo data already: the bank export and its name. */
const PLANTED: Readonly<Record<string, string>> = {
  "an IBAN": IBAN,
  "a creditor ID": CREDITOR_ID,
  "a mandate reference": MANDATE,
  "a long digit run": DIGITS,
  "the account's IBAN": DEMO_IBAN,
};

/** The four, as a bank's text prints them: each mandate reference after its label, as the patterns find it. */
const PHRASE = `IBAN ${IBAN} Gläubiger-ID ${CREDITOR_ID} Kd-Nr ${DIGITS} Mandatsreferenz: ${MANDATE}`;

/** The text of a receipt, on this Mac, beside its PDF (known-receipts.ts). */
const RECEIPT_TEXT = "a receipt's text on this Mac";

/** The only places a bank identifier may sit (ADR 0002). A fourth fails the test below that names them. */
const MAY_HOLD = ["the stored bank exports", "the finance sheet", RECEIPT_TEXT];

/**
 * Leaks only a one-way door can fix, so they wait for support's go rather than fixing them (#187, One-way doors).
 * Each is "<place>: <what>". The test fails on any other leak, and on one of these once it's gone, so the list only
 * shrinks.
 * - Drive: pull-email names an email's document in the inbox after its attachment's file name, or for a printed email
 *   after its subject (`inboxName`). A name without the identifier changes what's written to Drive: door 1.
 * - The manifest: it keeps each document's Drive name (`driveName`), and other entries name it by that name (`parts`,
 *   `duplicateOf`). A scan's own name, as its scanner or the admin gave it, and the email document's name above both
 *   reach it. Keeping the name out changes the manifest: door 5.
 */
const PARKED_AT_A_DOOR = [
  "the manifest: an IBAN",
  "the manifest: a long digit run",
  "Drive: a long digit run",
  "Drive: an IBAN",
];

interface Output {
  place: string;
  where: string;
  text: string;
}

const SEED = 5;
const roots: string[] = [];
afterAll(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe("no output leaks a bank identifier", WHOLE_CYCLE, () => {
  it("names the stored bank exports, the finance sheet and a receipt's text on this Mac as the only places one may sit", () => {
    expect(MAY_HOLD).toEqual(["the stored bank exports", "the finance sheet", "a receipt's text on this Mac"]);
  });

  it("takes a file for a receipt's text only beside the PDF it was read from", () => {
    const pdf = new TextEncoder().encode("%PDF-1.7 made up");
    const name = `${md5(pdf)}.text.json`;
    const none = new Uint8Array();
    const found = diskOutputs(
      new Map([
        ["/demo/a/scan.pdf", pdf],
        [`/demo/a/${name}`, none],
        [`/demo/b/${name}`, none],
        [`/demo/a/${"0".repeat(32)}.text.json`, none],
      ]),
    );
    expect(found.map((o) => o.place)).toEqual([RECEIPT_TEXT, "a local file", "a local file"]);
  });

  it("plants every identifier in every kind of free text the demo data has", async () => {
    const plain = await generateDemoData({ seed: SEED });
    const planted = await plantedData(SEED);
    expect(plain.bank.text).not.toContain(PHRASE);
    expect(planted.bank.text).toContain(PHRASE);
    expect(planted.bank.fileName).toContain(DEMO_IBAN);
    expect(
      planted.sheet.tabs
        .find((t) => t.title === "Cash")!
        .grid.flat()
        .some((c) => c.text.includes(PHRASE)),
    ).toBe(true);
    const subjects = planted.gmail.messages.flatMap((m) =>
      (m.payload.headers ?? []).filter((h) => h.name === "Subject").map((h) => h.value ?? ""),
    );
    expect(subjects.every((s) => s.includes(PHRASE))).toBe(true);
    expect(planted.gmail.messages.flatMap((m) => m.payload.parts ?? []).some((p) => p.filename?.includes(DIGITS))).toBe(
      true,
    );
    expect(planted.scans.some((s) => s.name.includes(DIGITS))).toBe(true);
    expect(planted.documents.some((d) => "unreadable" in d.reading && d.reading.unreadable.includes(PHRASE))).toBe(
      true,
    );
  });

  it("finds none outside those places after the monthly cycle and a failed run, but the leaks parked at a door", async () => {
    const outputs = await cycleOutputs();
    // The planting reached the sheet, so the search below looks for values the run had in hand.
    const sheet = outputs.filter((o) => o.place === "the finance sheet").map((o) => o.text);
    for (const value of [IBAN, CREDITOR_ID, MANDATE, DIGITS]) expect(sheet.some((t) => t.includes(value))).toBe(true);
    // And a receipt's text, as the app keeps it.
    const texts = outputs.filter((o) => o.place === RECEIPT_TEXT).map((o) => o.text);
    expect(texts).not.toEqual([]);
    expect([IBAN, CREDITOR_ID, MANDATE, DIGITS].filter((value) => !texts.some((t) => t.includes(value)))).toEqual([]);
    // Every output the ticket names was searched.
    const places = new Set(outputs.map((o) => o.place));
    for (const place of [
      "a report",
      "a progress line",
      "the problem report",
      "the gap export",
      "the app's needs-attention items",
      "the manifest",
      "Drive",
      "Gmail",
    ])
      expect(places).toContain(place);
    const wheres = outputs.filter((o) => o.place === "another spreadsheet").map((o) => o.where);
    for (const tab of [RUN_LOCK_TAB, LOG_TAB]) expect(wheres.some((w) => w.endsWith(`tab ${tab}`))).toBe(true);
    const kinds = [...new Set(leaks(outputs).map((l) => l.replace(/ \(.*\):/, ":")))];
    expect(kinds).toEqual(PARKED_AT_A_DOOR);
  }, 60_000);

  it("goes red with the scrub taken out of the report writer", async () => {
    const scrubbed = new Set(leaks(await cycleOutputs()));
    reportScrub.off = true;
    try {
      const added = leaks(await cycleOutputs()).filter((l) => !scrubbed.has(l));
      expect(added.length).toBeGreaterThan(0);
      expect(added.filter((l) => !l.startsWith("a report ("))).toEqual([]);
    } finally {
      reportScrub.off = false;
    }
  }, 60_000);
});

/** Each output outside MAY_HOLD that holds a planted value, as "<place> (<where>): <what>". */
function leaks(outputs: readonly Output[]): string[] {
  return outputs
    .filter((o) => !MAY_HOLD.includes(o.place))
    .flatMap((o) =>
      Object.entries(PLANTED)
        .filter(([, value]) => o.text.includes(value))
        .map(([what]) => `${o.place} (${o.where}): ${what}`),
    );
}

/** The seed's demo data with the identifiers planted. */
async function plantedData(seed: number): Promise<DemoData> {
  const data = await generateDemoData({ seed });

  // Bank booking text: a direct debit's purpose, in its booking text and its purpose column. The file's name holds
  // the account's IBAN already, as the bank names an export.
  const purpose = "Abschlag Strom 10/2026";
  expect(data.bank.text).toContain(purpose);
  data.bank.text = data.bank.text.replaceAll(purpose, `${purpose} ${PHRASE}`);

  // Sheet cells: a cash payment's Details and receipt note on the Cash tab.
  const cash = data.sheet.tabs.find((t) => t.title === "Cash")!;
  const payment = cash.grid.find((row) => row[4]?.text.startsWith("CASH PAYMENT"))!;
  payment[4] = { ...payment[4]!, text: `${payment[4]!.text} ${PHRASE}` };
  payment[6] = { ...payment[6]!, text: `${payment[6]!.text} ${PHRASE}` };

  // Email subjects, and an attachment's file name.
  for (const message of data.gmail.messages) {
    for (const header of message.payload.headers ?? [])
      if (header.name === "Subject") header.value = `${header.value} ${PHRASE}`;
    for (const part of message.payload.parts ?? [])
      if (part.filename) part.filename = part.filename.replace(/\.pdf$/, ` Kd-Nr ${DIGITS}.pdf`);
  }

  // Scan text and a scan's file name: the receipt a payment waits for prints the identifiers, and is named with one.
  const waiting = data.planted.find((p) => p.id === "waiting-receipt")!;
  const oldName = waiting.documents[0]!;
  const newName = oldName.replace(/\.pdf$/, ` Kd-Nr ${DIGITS}.pdf`);
  const scan = data.scans.find((s) => s.name === oldName)!;
  scan.name = newName;
  scan.bytes = await demoPdf(`Receipt ${PHRASE}`, [{ size: TILL, lines: [{ text: "Quittung" }, { text: PHRASE }] }]);
  for (const doc of data.documents) if (doc.name === oldName) doc.name = newName;
  waiting.documents[0] = newName;

  // An error message: why a faint scan can't be read.
  const faint = data.documents.find((d) => "unreadable" in d.reading)!;
  faint.reading = { unreadable: `The print is too faint to read. ${PHRASE}` };
  return data;
}

/**
 * The monthly cycle on the planted data, then a run in the app whose sheet read fails with an error carrying the
 * identifiers, and the problem report for it; then every output, each with its place.
 */
async function cycleOutputs(): Promise<Output[]> {
  const root = mkdtempSync(join(tmpdir(), "no-leak-root-"));
  roots.push(root);
  const data = await plantedData(SEED);
  const run = await runSandbox({ seed: SEED, root, data });
  const problem = await failedRun(run);
  // Before the items are planted: the tab they are typed in is an input, so its cells aren't searched.
  const sheets = sheetOutputs(run);
  const items = await itemAnswers(run);
  return [
    ...Object.entries(run.files).map(([name, text]) => ({ place: placeOfFile(name), where: name, text })),
    ...run.appRunLines.map((text) => ({ place: "a progress line", where: "step 12", text })),
    ...items,
    ...problem,
    ...sheets,
    ...driveOutputs(run, data),
    ...gmailOutputs(run),
    ...diskOutputs(run.fakes.disk.files),
  ];
}

function placeOfFile(name: string): string {
  if (name === "manifest.json") return "the manifest";
  if (name.startsWith("10c-gap-export/")) return "the gap export";
  if (name === "run-log.txt") return "a console line";
  return "a report";
}

/**
 * What the app answers about needs-attention items, with the identifiers in every column a person can type in, in an
 * open item and a dismissed one, and in the finance sheet's vendors. Each ID is given read back into its key too.
 */
async function itemAnswers(run: SandboxRun): Promise<Output[]> {
  const typed = (key: string, kind: string, over: Partial<Record<ItemColumn, string>>) =>
    ITEM_COLUMNS.map((c) =>
      cell({ Key: key, Kind: kind, Month: "2026-10", Added: "2026-10-22T08:00:00+02:00", ...over }[c] ?? PHRASE),
    );
  // Under the header that set-up gave the tab.
  run.ports
    .sheet(run.toolSpreadsheetId)
    .tab(ITEMS_TAB)
    .grid.push(
      typed("3/file:scan-1", "3", { Resolved: "", "Dismissed because": "" }),
      typed("11/file:scan-2#abcdefg", "11", { Resolved: "2026-11-01T08:00:00+01:00" }),
      typed("99/file:scan-3", "99", { Resolved: "" }),
    );
  for (const { title, grid } of run.fakes.sheets.tabs)
    if (parseMonthTab(title)) {
      for (const row of grid.slice(1)) row[1] = cell(`${row[1]!.text} ${PHRASE}`);
      // A line with one in every column a person can type in, and in the Receipt cell's link.
      const receipt = cell(PHRASE, { links: [`https://drive.google.com/file/d/${IBAN}/view`] });
      grid.push(grid[0]!.map((header) => (header.text === "Receipt" ? receipt : cell(PHRASE))));
    }

  const lines: string[] = [];
  const withTool = { ...run.program, testToolSpreadsheetId: run.toolSpreadsheetId };
  const app = sandboxApp(withTool, run.ports, (line) => void lines.push(line));
  const launch = await app.request(`/?token=${TOKEN}`, { headers: { host: HOST } });
  const cookie = (launch.headers.get("set-cookie") ?? "").split(";")[0]!;
  const get = async (path: string): Promise<string> => {
    const res = await app.request(path, { headers: { host: HOST, cookie } });
    expect([path, res.status]).toEqual([path, 200]);
    return res.text();
  };
  const months = await get("/api/months");
  const { open } = (JSON.parse(months) as MonthsView).items;
  const closed = await get("/api/items/closed?month=2026-10");
  const ids = [...open, ...(JSON.parse(closed) as ClosedItemsView).closed].flatMap((i) => i.id ?? []);
  expect([open.some((i) => i.about === "file"), open.some((i) => i.about === "row"), ids.length > 3]).toEqual([
    true,
    true,
    true,
  ]);
  const place = "the app's needs-attention items";
  const lined = (JSON.parse(months) as MonthsView).months.map((m) => JSON.stringify(m.lines));
  // The identifiers typed in the cells were there to leak: a vendor's shows scrubbed, and one in a link names no file.
  expect(lined.every((text) => text.includes("…") && text.includes('"kind":"other"'))).toBe(true);
  return [
    { place, where: "GET /api/months", text: months },
    { place, where: "GET /api/items/closed", text: closed },
    ...(await Promise.all(
      ids.map(async (id) => ({ place, where: "GET /api/items/:id", text: await get(`/api/items/${id}`) })),
    )),
    { place, where: "the items' IDs", text: ids.map((id) => keyTextOf(id)).join("\n") },
    ...lines.map((line) => ({ place: "a console line", where: "the app's", text: line })),
  ];
}

/** "Mark rows that need no receipt" in the app, failing on its sheet read; its lines, stuck view and problem report. */
async function failedRun(run: SandboxRun): Promise<Output[]> {
  const serverLines: string[] = [];
  const withTool = { ...run.program, testToolSpreadsheetId: run.toolSpreadsheetId };
  const reportFiles = new FakeReportFiles();
  const app = sandboxApp(withTool, run.ports, (line) => void serverLines.push(line), { reportFiles });
  const launch = await app.request(`/?token=${TOKEN}`, { headers: { host: HOST } });
  const cookie = (launch.headers.get("set-cookie") ?? "").split(";")[0]!;
  const headers = { host: HOST, cookie, origin: `http://${HOST}`, "content-type": "application/json" };

  run.fakes.sheets.onRead = () => {
    throw new Error(`Sheets refused the read: ${PHRASE}`);
  };
  let events: RunEvent[];
  try {
    const started = await app.request("/api/runs", {
      method: "POST",
      headers,
      body: JSON.stringify({ kind: "mark-no-receipt" }),
    });
    expect(started.status).toBe(202);
    const { runId } = (await started.json()) as { runId: string };
    events = readEvents(await (await app.request(`/api/runs/${runId}/events`, { headers })).text());
  } finally {
    run.fakes.sheets.onRead = null;
  }
  const done = events.find((e) => e.type === "done");
  expect(done?.type === "done" && done.outcome).toBe("failed");

  const { problemId } = (await (await app.request("/api/support", { headers })).json()) as SupportView;
  expect(problemId).not.toBeNull();
  const stuck = (await (await app.request(`/api/problems/${problemId}`, { headers })).json()) as StuckView;
  const preview = await app.request("/api/problems/report/preview", {
    method: "POST",
    headers,
    body: JSON.stringify({ problemId, words: "" }),
  });
  expect(preview.status).toBe(200);
  const { text, previewId } = (await preview.json()) as ReportPreview;
  // Send to Support keeps the report and the error's own words on this Mac and in Google Drive: the words are there, the
  // identifiers not.
  const sent = await app.request("/api/problems/report/send", {
    method: "POST",
    headers,
    body: JSON.stringify({ previewId }),
  });
  expect(sent.status).toBe(200);
  const { drive } = run.fakes;
  const inDrive = drive.files
    .filter((f) => reportFiles.files.has(f.name))
    .map((f): [string, string] => [f.name, new TextDecoder().decode(drive.bytes.get(f.id))]);
  // The other two on this Mac say which tool spreadsheet the report is from, and that it is in Drive too.
  const notes = [...reportFiles.files].filter(([name]) => /-(tool|sent)\.txt$/.test(name));
  const kept = [...reportFiles.files].filter(([name]) => !/-(tool|sent)\.txt$/.test(name));
  expect([notes.length, inDrive]).toEqual([2, kept]);
  expect(kept.map(([name, words]) => [name.endsWith("-error.txt"), words.includes("Sheets refused")])).toEqual([
    [true, true],
    [false, false],
  ]);
  return [
    { place: "the problem report", where: "its answer and email draft", text: decodeURIComponent(await sent.text()) },
    ...[...notes, ...kept].map(([name, words]) => ({
      place: "the problem report",
      where: `on this Mac, ${name}`,
      text: words,
    })),
    ...inDrive.map(([name, words]) => ({ place: "the problem report", where: `in Drive, ${name}`, text: words })),
    ...events.map((e) => ({ place: "a progress line", where: "the failed run", text: JSON.stringify(e) })),
    { place: "the problem report", where: "its preview", text },
    { place: "the problem report", where: "its stuck view", text: JSON.stringify(stuck) },
    ...serverLines.map((line) => ({ place: "a console line", where: "the app's", text: line })),
  ];
}

/** Every spreadsheet's tabs and cells: the finance sheet, and the rest (the tool spreadsheet, the run lock, the log). */
function sheetOutputs(run: SandboxRun): Output[] {
  const financeSheet = resolveSpreadsheet(run.program, {}).id;
  return run.ports.spreadsheets.ids().flatMap((id) =>
    run.ports.sheet(id).tabs.map((tab) => ({
      place: id === financeSheet ? "the finance sheet" : "another spreadsheet",
      where: `${id === financeSheet ? "" : `${id} `}tab ${tab.title}`,
      text: [tab.title, ...tab.grid.flat().flatMap((c) => [c.text, ...c.links, ...c.chipUris])].join("\n"),
    })),
  );
}

/**
 * Drive's folder names, the names the run gave files (an upload, a move or a spreadsheet it made; a scan keeps the
 * name its scanner or the admin gave it), and every file's properties and app properties. A file under the Bank
 * statements folder is a stored bank export. A document's own bytes (a scan, a printed email, a merged PDF) are the
 * receipt itself and aren't searched.
 */
function driveOutputs(run: SandboxRun, data: DemoData): Output[] {
  const { drive } = run.fakes;
  const inputNames = new Set([...data.scans, ...data.records].map((f) => f.name));
  const moved = new Set(drive.moves.map((m) => m.fileId));
  const bankFolders = new Set(
    drive.folders.filter((f) => f.name === run.program.bankStatementsFolder).map((f) => f.id),
  );
  const placeOf = (folderId: string): string => {
    for (let at: string | undefined = folderId; at !== undefined && at !== drive.driveId;) {
      if (bankFolders.has(at)) return "the stored bank exports";
      at = drive.folders.find((f) => f.id === at)?.parentId;
    }
    return "Drive";
  };
  return [
    ...drive.folders.map((f) => ({ place: "Drive", where: `folder ${f.id}`, text: f.name })),
    ...drive.files.map((f) => ({
      place: placeOf(f.folderId),
      where: `file ${f.id}`,
      text: [
        ...(inputNames.has(f.name) && !moved.has(f.id) ? [] : [f.name]),
        ...Object.entries({ ...f.appProperties, ...f.properties }).flat(),
      ].join("\n"),
    })),
    ...drive.uploads.map((u, i) => ({
      place: placeOf(u.folderId),
      where: `upload ${i + 1}`,
      text: [u.name, ...Object.entries({ ...u.appProperties, ...u.properties }).flat()].join("\n"),
    })),
  ];
}

/** Gmail's labels: the names the run made, and the labels it put on messages. */
function gmailOutputs(run: SandboxRun): Output[] {
  const { gmail } = run.fakes;
  return [
    ...[...gmail.labels.keys()].map((name) => ({ place: "Gmail", where: "label", text: name })),
    ...gmail.modified.map((m) => ({
      place: "Gmail",
      where: `labels on ${m.messageId}`,
      text: [...m.add, ...m.remove].join("\n"),
    })),
  ];
}

/** Every local file the run wrote that isn't a document: a document's bytes are the receipt itself. */
function diskOutputs(files: ReadonlyMap<string, Uint8Array>): Output[] {
  // Where a PDF's text is kept: beside it, under its checksum. Under that name anywhere else it is a file like any other.
  const texts = new Set(
    [...files].flatMap(([path, bytes]) => (isPdf(bytes) ? [join(dirname(path), `${md5(bytes)}.text.json`)] : [])),
  );
  return [...files]
    .filter(([path, bytes]) => !path.startsWith("/sandbox/amazon-recording/") && !isPdf(bytes))
    .map(([path, bytes]) => ({
      place: texts.has(path) ? RECEIPT_TEXT : "a local file",
      where: path,
      text: new TextDecoder().decode(bytes),
    }));
}

const md5 = (bytes: Uint8Array): string => createHash("md5").update(bytes).digest("hex");

function isPdf(bytes: Uint8Array): boolean {
  return new TextDecoder().decode(bytes.subarray(0, 5)) === "%PDF-";
}

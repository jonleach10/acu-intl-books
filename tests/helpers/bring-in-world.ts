// A program with emails, scans and one or two open years, for the run that brings in receipts: real folders or the test
// folder, on the fakes, each run through the write path. What the Mac's reader finds goes by a file's content, since an
// emailed PDF gets its ID only as it goes up. Synthetic data only.

import { type FakePorts, fakePorts } from "../../src/sandbox/fakes/ports";
import { memoryScanDisk } from "../../src/sandbox/fakes/scan-disk";
import { headerRow, sheetRow } from "../../src/sandbox/fakes/sheets";
import { type DriveTarget, monthFolderPath, receiptsInboxPath, type SpreadsheetTarget } from "../../src/shared/config";
import type { GmailPart } from "../../src/shared/gmail-part";
import { formatKey } from "../../src/shared/items/key";
import { KINDS } from "../../src/shared/items/kinds";
import { ITEM_COLUMNS, ITEMS_TAB, stateOf, type StoredLine } from "../../src/shared/items/line";
import { ItemReader } from "../../src/shared/items/store";
import type { Program } from "../../src/shared/program";
import type { MacTextResult } from "../../src/shared/reading/mac-text";
import { type RunEvent, type RunResult, startSteps } from "../../src/shared/run-steps";
import { withLog } from "../../src/shared/write-path/run";
import { bringInSteps, type BringInWork } from "../../src/tools/receipts-inbox/bring-in";
import { changesTo, NOTHING_STORED, type StoredDecisions } from "../../src/tools/receipts-inbox/stored-scan";
import { filledCell } from "../amazon-receipts-fakes";
import type { Mail, MailFile } from "./email-shapes";
import { FakePictures, shownOn } from "./fake-pictures";
import { DEMO_PROGRAM, demoContext, logRows, toolSpreadsheetIn } from "./log-rows";

export const OCTOBER = "(10) October 2026";
export const DECEMBER = "(12) December 2026";
export const JANUARY = "(1) January 2027";
const LOCAL = "/mac/receipts";

export const REAL: DriveTarget = { testFolder: null, isProduction: true, label: "the real folders" };
export const TEST: DriveTarget = { testFolder: "Demo test", isProduction: false, label: "the test folder" };

/** What a receipt of this vendor, day and total reads as. */
export const receiptText = (vendor: string, day: string, total: string): string =>
  [vendor, day, `Summe ${total} EUR`, "Kartenzahlung"].join("\n");

/** Three of October's bank lines, as their receipts read, and one that no line has. */
export const BAKERY = receiptText("Example Bakery", "05.10.2026", "14,00");
export const BOOKS = receiptText("Example Books", "06.10.2026", "20,00");
export const GARAGE = receiptText("Example Garage", "07.10.2026", "30,00");
export const FLORIST = receiptText("Example Florist", "12.11.2026", "47,11");

export interface BringInWorld {
  fakes: FakePorts;
  tool: SpreadsheetTarget;
  toolFolder: string;
  target: DriveTarget;
  program: Program;
  financeSheets: { year: number | null; target: SpreadsheetTarget }[];
  /** What the Mac's reader finds, by the file's content. */
  says: Map<string, MacTextResult>;
  /** The contents it was asked to read, in order. */
  asked: string[];
  pictures: FakePictures;
  runs: number;
}

const sheetOf = (year: number): SpreadsheetTarget => ({
  id: `demo-finance-${year}`,
  isProduction: false,
  label: `the sheet of ${year}`,
});
const line = (date: string, vendor: string, amount: string) => sheetRow({ date, vendor, amount });

export async function bringInWorld(
  over: { years?: number[]; target?: DriveTarget; program?: Partial<Program>; now?: string } = {},
): Promise<BringInWorld> {
  const { years = [2026], target = REAL, now = "2026-11-14T14:20:05.000Z" } = over;
  const program: Program = { ...DEMO_PROGRAM, ...over.program };
  const fakes = fakePorts(program, { now: new Date(now) });
  const { tool, toolFolder } = await toolSpreadsheetIn(fakes);
  await fakes.sheet(tool.id).addTab(ITEMS_TAB, [headerRow([...ITEM_COLUMNS])]);
  await fakes
    .sheet(sheetOf(2026).id)
    .addMonth(OCTOBER, [
      line("05.10.2026", "Example Bakery", "€14.00"),
      line("06.10.2026", "Example Books", "€20.00"),
      line("07.10.2026", "Example Garage", "€30.00"),
    ]);
  if (years.includes(2027)) {
    await fakes.sheet(sheetOf(2026).id).addMonth(DECEMBER, [line("30.12.2026", "Example Trams", "€3.00")]);
    await fakes.sheet(sheetOf(2027).id).addMonth(JANUARY, [line("04.01.2027", "Example Florist", "€47.11")]);
  }
  const w: BringInWorld = {
    fakes,
    tool,
    toolFolder,
    target,
    program,
    financeSheets: years.map((year) => ({ year, target: sheetOf(year) })),
    says: new Map(),
    asked: [],
    pictures: new FakePictures(),
    runs: 0,
  };
  // What is printed reads as the photo on the page, or as the email's words.
  fakes.printHtml = async (html) => {
    fakes.print.calls.push(html);
    const jpeg = /base64,([^"]+)"/.exec(html)?.[1];
    const shows =
      jpeg === undefined
        ? html.replace(/<img [^>]*>/g, "").replace(/<[^>]*>/g, "\n")
        : shownOn(Buffer.from(jpeg, "base64"));
    const content = contentOf(shows, "printed");
    w.says.set(content, read(shows));
    return Buffer.from(content);
  };
  for (const year of years) fakes.drive.addPath(inboxPath(w, year));
  fakes.gmail.labels.set(program.emailLabel, []);
  return w;
}

export const inboxPath = (w: BringInWorld, year = 2026): string[] => receiptsInboxPath(w.program, w.target, year);
const contentOf = (says: string | MacTextResult, name: string): string => `scan ${name} ${JSON.stringify(says)}`;
const read = (says: string | MacTextResult): MacTextResult =>
  typeof says === "string" ? { ok: true, pages: [says] } : says;

/**
 * A PDF in a year's inbox, or in another folder, with what the Mac's reader finds on it; its file ID. Two are equal files
 * when they say the same and have one `content`.
 */
export function scan(
  w: BringInWorld,
  name: string,
  says: string | MacTextResult,
  at: {
    year?: number;
    path?: string[];
    decisions?: StoredDecisions;
    tags?: Record<string, string>;
    content?: string;
  } = {},
): string {
  const { drive } = w.fakes;
  const content = contentOf(says, at.content ?? `${name} ${drive.files.length}`);
  w.says.set(content, read(says));
  const file = drive.putFile(drive.addPath(at.path ?? inboxPath(w, at.year)), name, new TextEncoder().encode(content));
  Object.assign(file.appProperties, at.tags);
  if (at.decisions) decide(w, file.id, at.decisions);
  return file.id;
}

/** What a click stores on a file. */
export function decide(w: BringInWorld, fileId: string, decisions: StoredDecisions): void {
  const file = w.fakes.drive.files.find((f) => f.id === fileId)!;
  file.properties = { ...file.properties, ...changesTo({ ...NOTHING_STORED, is: "scan", decisions }, {}) };
}

/** What a click does that files a scan on October's line `row`, counted from 1: the row has it, and it lies in the month folder. */
export function fileOn(w: BringInWorld, fileId: string, row: number): void {
  const { drive } = w.fakes;
  w.fakes.sheet(sheetOf(2026).id).tab(OCTOBER).grid[row]![5] = filledCell(fileId);
  const file = drive.files.find((f) => f.id === fileId)!;
  const folder = drive.addPath(monthFolderPath(w.program, w.target, 2026, 10));
  Object.assign(file, { folderId: folder, parents: [folder] });
  decide(w, fileId, {});
}

/** An email under the waiting label, with a PDF for each of the texts. */
export function email(w: BringInWorld, id: string, ...texts: string[]): void {
  const attachments: Record<string, string> = {};
  const parts = texts.map((text, i): GmailPart => {
    const content = contentOf(text, `${id}-${i + 1}`);
    w.says.set(content, read(text));
    attachments[`a${i + 1}`] = content;
    return { mimeType: "application/pdf", filename: `Bill ${i + 1}.pdf`, body: { attachmentId: `a${i + 1}` } };
  });
  receive(w, id, { payload: { mimeType: "multipart/mixed", parts }, attachments });
}

/** Any email under the waiting label. */
export function receive(w: BringInWorld, id: string, { payload, attachments }: Mail): void {
  const { gmail } = w.fakes;
  const headers = [
    { name: "From", value: "Example Sender <bills@sender.example>" },
    { name: "Subject", value: "Your bill" },
    { name: "Date", value: "Fri, 13 Nov 2026 09:15:00 +0100" },
  ];
  gmail.messages.set(id, { payload: { ...payload, headers }, attachments });
  gmail.labels.get(w.program.emailLabel)!.push(id);
  gmail.inbox.add(id);
}

/** A PDF to attach to an email, with what the Mac's reader finds on it. */
export function pdfOf(w: BringInWorld, name: string, text: string): MailFile {
  const content = contentOf(text, name);
  w.says.set(content, read(text));
  return { name, type: "application/pdf", content };
}

/** The file that came from this document of an email. */
export const fromEmail = (w: BringInWorld, id: string, part = 1): string =>
  w.fakes.drive.files.find((f) => f.appProperties.gmailMessageId === id && f.appProperties.part === String(part))!.id;

export interface Ran extends RunResult {
  runId: string;
  events: RunEvent[];
  /** The run's lines, in order. */
  said: string[];
}

export interface RunOver extends Partial<Pick<BringInWork, "lockLost" | "rules" | "photosComeIn">> {
  /** Stops the run while it is in this step, from 1. */
  stopIn?: number;
  /** Stops the run while it reads this receipt, from 1. */
  stopAt?: number;
  ports?: Partial<FakePorts>;
}

/** One run, as the app starts it. */
export async function bringIn(w: BringInWorld, over: RunOver = {}): Promise<Ran> {
  const runId = `20261114-1520${String(w.runs++).padStart(2, "0")}-a1b2c3`;
  const { fakes, tool, target, program, financeSheets } = w;
  const steps = await bringInSteps({
    ports: withLog({ ...fakes, ...over.ports }, demoContext(tool, { run: runId, via: "app" })),
    runId,
    lockLost: over.lockLost ?? (() => false),
    program,
    financeSheets,
    tool,
    target,
    rules: over.rules ?? (async () => []),
    onMac: {
      mac: {
        read: async (path) => {
          const content = Buffer.from(fakes.disk.files.get(path)!).toString();
          w.asked.push(content);
          return w.says.get(content)!;
        },
        draw: async () => null,
      },
      disk: memoryScanDisk(fakes.disk),
      pictures: w.pictures,
    },
    localDir: LOCAL,
    photosComeIn: over.photosComeIn,
  });
  const events: RunEvent[] = [];
  const started = startSteps(steps, {
    lock: { step: async () => "held" },
    emit: (e) => {
      events.push(e);
      if (e.type === "step" && e.n === over.stopIn) started.stop();
      if (e.type === "progress" && e.n === over.stopAt) started.stop();
    },
  });
  const result = await started.done;
  return { ...result, runId, events, said: events.flatMap((e) => (e.type === "line" ? [e.text] : [])) };
}

/** The open items as "<file ID>: <kind>", with the bank line each names. */
export async function onList(w: BringInWorld): Promise<Record<string, string>> {
  const lines = await new ItemReader(w.fakes.sheet(w.tool.id)).read();
  const open = lines.filter((l): l is StoredLine => l.known && stateOf(l) === "open");
  const told: Record<string, string> = {};
  for (const l of open) {
    const fileId = l.key.subject.type === "file" ? l.key.subject.fileId : formatKey(l.key);
    if (told[fileId] !== undefined) throw new Error(`${fileId} is on the list twice`);
    const held = (l.holds.state === "read" ? l.holds.data : {}) as { lines?: { tab: string; date: string }[] };
    told[fileId] = [KINDS.get(l.key.kind)!.name, ...(held.lines ?? []).map((s) => `${s.tab} ${s.date}`)].join(", ");
  }
  return told;
}

/** Everything a run may write, counted: uploads, writes to the tool spreadsheet, and label changes. */
export const writesOf = ({ fakes, tool }: BringInWorld) => ({
  uploads: fakes.drive.uploads.length,
  items: fakes.sheet(tool.id).batches.length,
  labels: fakes.gmail.modified.length,
});

/** The finance sheets, where each file lies and what is stored on it: what a run never changes. */
export const untouched = ({ fakes, financeSheets }: BringInWorld, but: readonly string[] = []): string =>
  JSON.stringify([
    financeSheets.map(({ target }) => fakes.sheet(target.id).tabs.map((t) => [t.title, t.grid])),
    fakes.drive.files.flatMap((f) => (but.includes(f.id) ? [] : [[f.id, f.name, f.folderId, f.properties]])),
  ]);

export const rowsOf = async (w: BringInWorld, runId: string) =>
  (await logRows(w.fakes, w.toolFolder)).filter((r) => r.Run === runId && r.Kind !== "log made");

// What the app stores on a receipt's Drive file (door 5): its keys and forms word for word, since files keep them for good;
// that undo, an older app and a second Mac leave nothing false on a file; and what writes them. Synthetic data: the IBAN is
// DE00 and the card number is made up.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { fakePorts } from "../src/sandbox/fakes/ports";
import { scrubBankIds } from "../src/shared/bank-ids";
import { holdMessage } from "../src/shared/blackout";
import type { RowSubject } from "../src/shared/items/key";
import { LOG_TAB } from "../src/shared/log/format";
import { groupLog, parseLog } from "../src/shared/log/read";
import { CLAUDE_TEXT } from "../src/shared/reading/claude-status";
import { readNow } from "../src/shared/undo/now";
import { planUndo, undoReads } from "../src/shared/undo/plan";
import { withLog } from "../src/shared/write-path/run";
import { newBatches } from "../src/tools/receipts-inbox/batches";
import { readingOf, type ManifestEntry, validateManifest } from "../src/tools/receipts-inbox/manifest";
import {
  changesTo,
  contentMark,
  LATER_VERSION,
  lineMark,
  NOTHING_STORED,
  readStored,
  splitMarks,
  type StoredDecisions,
  type StoredReading,
  type StoredScan,
} from "../src/tools/receipts-inbox/stored-scan";
import { DEMO_PROGRAM, demoContext, toolSpreadsheetIn } from "./helpers/log-rows";
import { forAll, type Gen } from "./helpers/property";
import { fileEdges, REPO_ROOT, sourceFiles } from "./helpers/source-imports";

const LINE: RowSubject = {
  type: "row",
  tab: "(10) October 2026",
  date: { year: 2026, month: 10, day: 5 },
  cents: 123456,
  place: 2,
};
/** With a run of digits, as one in five has: the log would mask it. */
const MD5 = "0123456789abcdef0123456789abcdef";
const LETTERED = "abcdefghijklmnopabcdefghijklmnop";
const CONTENT = "abcdefg";
const PAID = {
  vendor: "Example Bakery",
  amount: "€1,234.56",
  date: "05.10.2026",
  kind: "receipt",
  paidBy: "card",
} as const;
const read = (over: object = {}, by = "text"): StoredReading => ({ read: { ...PAID, ...over }, by, content: CONTENT });
const couldnt = (unreadable: string, by = "ai"): StoredReading => ({ read: { unreadable }, by, content: CONTENT });
const scan = (over: Partial<StoredScan> = {}): StoredScan => ({ ...NOTHING_STORED, is: "scan", ...over });
const decided = (decisions: StoredDecisions): StoredScan => scan({ decisions });
const bytes = (text: string) => new TextEncoder().encode(text).length;
/** Made-up digits, put together here: the real-data guard refuses a file that holds a card's number whole. */
const cardNumber = (mark: string) => ["4000", "0000", "0000", "1234"].join(mark);
const iban = (mark: string) => ["DE00", "1234", "5678", "1234", "5678", "90"].join(mark);

describe("the keys and their forms, which are for good", () => {
  const SCAN = { "scan.v": "1", "scan.is": "scan" };
  const READ = { ...SCAN, "reading.v": "1" };
  it.each<[string, StoredScan, Record<string, string>]>([
    ["a scan the app has seen", scan(), SCAN],
    [
      "a batch's page",
      scan({ page: { batchId: "batch-1", md5: MD5, page: 3 } }),
      { ...SCAN, "scan.page": `3|batch-1|${LETTERED}` },
    ],
    [
      "a batch that was split",
      { ...NOTHING_STORED, is: "batch", split: { md5: MD5, pages: 20 } },
      { "scan.v": "1", "scan.is": "batch", "scan.split": `20|${LETTERED}` },
    ],
    ["a receipt's first page", decided({ pages: 2 }), { ...SCAN, "scan.pages": "2" }],
    [
      "the page after it",
      decided({ partOf: { fileId: "first-1", place: 2 } }),
      { ...SCAN, "scan.partOf": "2|first-1" },
    ],
    ["a page of a combined file", scan({ mergedInto: "whole-1" }), { ...SCAN, "scan.mergedInto": "whole-1" }],
    [
      "that file",
      { ...NOTHING_STORED, is: "combined", mergedFrom: "first-1" },
      { "scan.v": "1", "scan.is": "combined", "scan.mergedFrom": "first-1" },
    ],
    [
      "an email's second document",
      scan({ email: { gmailMessageId: "0123456789abcdef", part: 2 } }),
      { ...SCAN, "scan.email": "2|abcdefghijklmnop" },
    ],
    ["a copy of another scan", decided({ duplicateOf: "kept-1" }), { ...SCAN, "scan.duplicateOf": "kept-1" }],
    ["one that isn't for the sheet", decided({ discarded: "Private" }), { ...SCAN, "scan.discarded": "Private" }],
    [
      "a copy of a bank line's receipt",
      decided({ onSheet: LINE }),
      { ...SCAN, "scan.onSheet": "05.10.2026|1234.56|2|(10) October 2026" },
    ],
    [
      "one with a bank line somebody named",
      decided({ target: { ...LINE, tab: "Cash", cents: 7 } }),
      { ...SCAN, "scan.target": "05.10.2026|0.07|2|Cash" },
    ],
    [
      "one on a tab with a space at the end of its name, which finds the line again",
      decided({ onSheet: { ...LINE, tab: "(9) September 2026 " } }),
      { ...SCAN, "scan.onSheet": "05.10.2026|1234.56|2|(9) September 2026 " },
    ],
    ["one paid with a personal card", decided({ personalCard: "0007" }), { ...SCAN, "scan.personalCard": "0007" }],
    [
      "one that is a program expense all the same",
      decided({ programExpense: true }),
      { ...SCAN, "scan.programExpense": "yes" },
    ],
    ["one with a tip", decided({ difference: { kind: "tip" } }), { ...SCAN, "scan.difference": "tip" }],
    [
      "one with another difference, which may be the word tip",
      decided({ difference: { kind: "other", text: "tip" } }),
      { ...SCAN, "scan.difference": "other|tip" },
    ],
    [
      "one a person said isn't on two bank lines",
      decided({ notLines: [lineMark(LINE), lineMark({ ...LINE, place: 1 })] }),
      { ...SCAN, "scan.notLines": "grvbpzy|mcssnqv" },
    ],
    [
      "a Missing Receipt Form",
      decided({ record: "missing-receipt-form" }),
      { ...SCAN, "scan.record": "missing-receipt-form" },
    ],
    [
      "one that was read",
      scan({ reading: read({ card: "0042" }) }),
      { ...READ, "reading.is": "abcdefg|text|receipt|1234.56|05.10.2026|card|0042|Example Bakery" },
    ],
    [
      "one that shows no card, from a vendor with a bar in its name",
      scan({ reading: read({ vendor: "A|B", kind: "invoice", paidBy: "transfer" }, "admin") }),
      { ...READ, "reading.is": "abcdefg|admin|invoice|1234.56|05.10.2026|transfer|-|A|B" },
    ],
    [
      "one that Claude couldn't read, for the second time",
      scan({ reading: couldnt("The total | is torn off"), tries: { runs: 2, content: CONTENT } }),
      { ...READ, "reading.is": "abcdefg|ai|unreadable|said|The total | is torn off", "reading.tries": "2|abcdefg" },
    ],
  ])("%s", (_what, stored, properties) => {
    expect(changesTo(stored, {})).toEqual(properties);
    expect(readStored(properties)).toEqual({ stored, later: false });
  });

  it("the app's own reasons, as a word: the sentence comes back whole", () => {
    for (const [word, sentence] of [
      ["no-text", holdMessage("no-text")],
      ["uncleaned", holdMessage("uncleaned")],
      ["claude-failed", CLAUDE_TEXT.couldntRead],
    ] as const) {
      const held = changesTo(scan({ reading: couldnt(sentence) }), {});
      expect(held["reading.is"]).toBe(`abcdefg|ai|unreadable|app|${word}`);
      expect(readStored(held).stored.reading!.read).toEqual({ unreadable: sentence });
    }
  });

  it("the content a reading and its failed tries are of, so another file's under the same ID has neither", () => {
    expect(contentMark(MD5)).toBe(CONTENT);
    expect(contentMark("f".repeat(32))).not.toBe(CONTENT);
  });

  it("the marks a split leaves, which it reads back", () => {
    const marks = splitMarks([]);
    const page = { batchId: "batch-1", md5: MD5, page: 12 };
    expect(marks.pageOf(marks.ofPage(page))).toEqual(page);
    const batch = marks.ofBatch({ md5: MD5, pages: 20 });
    expect([marks.splitAt(batch), marks.splitAt({}), marks.pageOf(batch), marks.pageOf({})]).toEqual([
      MD5,
      null,
      null,
      null,
    ]);
    const file = { id: "batch-1", name: "Batch.pdf", mimeType: "application/pdf", md5Checksum: MD5 } as never;
    const batches = (properties: object) => newBatches([{ ...(file as object), properties } as never], marks).length;
    expect([batches({}), batches(batch), batches({ ...batch, "scan.split": "none" })]).toEqual([1, 0, 1]);
    // A later version's batch may be split: the app says so rather than split it again.
    for (const properties of [batch, marks.ofPage(page)])
      expect(() => batches({ ...properties, "scan.v": "2" })).toThrow(LATER_VERSION);
  });
});

describe("a change to what a file holds", () => {
  it("writes only what is new, and none for what is over", () => {
    let held: Record<string, string> = {};
    const store = (stored: StoredScan) => {
      const changes = changesTo(stored, held);
      held = { ...held, ...changes };
      expect(readStored(held)).toEqual({ stored, later: false });
      return changes;
    };
    store(scan({ reading: couldnt("Too faint"), tries: { runs: 1, content: CONTENT } }));
    expect(store(scan({ reading: couldnt("Too faint"), tries: { runs: 1, content: CONTENT } }))).toEqual({});
    expect(store(scan({ reading: read({}, "admin"), decisions: { discarded: "Private" } }))).toEqual({
      "scan.discarded": "Private",
      "reading.is": "abcdefg|admin|receipt|1234.56|05.10.2026|card|-|Example Bakery",
      "reading.tries": "none",
    });
    expect(store(scan())).toEqual({ "scan.discarded": "none", "reading.is": "none" });
    expect(held).not.toHaveProperty("scan.personalCard");
  });

  it("keeps a later version's word where the list of words is open", () => {
    const [record, by] = ["gift-voucher", "a-later-reader"];
    const held = changesTo(scan({ reading: read({}, by), decisions: { record } }), {});
    const { stored } = readStored(held);
    expect(stored).toMatchObject({ decisions: { record }, reading: { by } });
    expect(changesTo(stored, held)).toEqual({});
  });

  it("keeps the newest of the bank lines a scan isn't on, as many as Drive takes", () => {
    const lines = Array.from({ length: 20 }, (_, i) => lineMark({ ...LINE, place: i + 1 }));
    const held = changesTo(decided({ notLines: lines }), {});
    expect(bytes(`scan.notLines${held["scan.notLines"]!}`)).toBeLessThanOrEqual(124);
    expect(readStored(held).stored.decisions.notLines).toEqual(lines.slice(6));
  });

  it("refuses what no version could read back, and a card that isn't four digits", () => {
    for (const wrong of [
      decided({ pages: 1 }),
      decided({ partOf: { fileId: "first-1", place: 1 } }),
      decided({ duplicateOf: "has a space" }),
      decided({ record: "Gift voucher" }),
      decided({ discarded: "  " }),
      decided({ personalCard: "12345" }),
      decided({ onSheet: { ...LINE, tab: "T".repeat(120) } }),
      scan({ reading: read({ vendor: "A/B" }) }),
      scan({ reading: read({ card: "12345" }) }),
      scan({ reading: { ...read(), content: MD5 } }),
      scan({ page: { batchId: "batch-1", md5: "not a checksum", page: 1 } }),
    ])
      expect(() => changesTo(wrong, {})).toThrow();
  });
});

describe("a text", () => {
  const kept = (discarded: string) => changesTo(decided({ discarded }), {})["scan.discarded"]!;

  it("holds no bank identifier and no run of more than four digits as it's written, however the page broke the line", () => {
    for (const mark of [" ", "\n", "\r\n", "   ", "\n\n", " \n", "\u00a0\n"]) {
      for (const number of [cardNumber(mark), iban(mark)]) {
        const vendor = changesTo(scan({ reading: read({ vendor: `Shop ${number}` }) }), {})["reading.is"]!;
        for (const value of [kept(`Paid with ${number}`), vendor.slice(vendor.lastIndexOf("|"))]) {
          expect(value).not.toMatch(/DE00|0000|5678/);
          expect(scrubBankIds(value)).toBe(value);
        }
      }
    }
    expect(kept("No. 98765 of 2026")).toBe("No. … of 2026");
  });

  it("is scrubbed as it's read too: any app can write a property", () => {
    const { stored } = readStored({
      "scan.discarded": `Card ${cardNumber(" ")}`,
      "reading.is": `abcdefg|text|receipt|1.00|05.10.2026|card|-|Shop ${iban(" ")}`,
    });
    expect(JSON.stringify(stored)).not.toMatch(/DE00|0000|5678/);
  });

  it("that is too long is cut between two words", () => {
    for (const spaces of ["", " ", "  "]) {
      const words = kept(`${spaces}${"Beispiel ".repeat(30)}`)
        .replace("…", "")
        .split(" ");
      expect(words.length).toBeGreaterThan(10);
      expect(new Set(words)).toEqual(new Set(["Beispiel"]));
    }
    // The word that just fits stays.
    const fits = `${"x".repeat(50)} ${"y".repeat(56)}`;
    expect(kept(`${fits} z`.repeat(2))).toBe(`${fits}…`);
  });

  it("fits Drive's 124 bytes with its key, one long word cut between two letters", () => {
    for (const letter of ["a", "ü", "€", "👩‍👩‍👧"]) {
      const discarded = kept(letter.repeat(200));
      expect(discarded.replaceAll(letter, "")).toBe("…");
      const size = bytes(`scan.discarded${discarded}`);
      expect(size).toBeLessThanOrEqual(124);
      expect(size + bytes(letter)).toBeGreaterThan(124);
    }
    expect(kept("x".repeat(110))).toBe("x".repeat(110));
    // The longest total and reader still leave a vendor's name its room.
    const long = read({ vendor: "V".repeat(200), amount: "€999,999.99", paidBy: "transfer", card: "0042" }, "ai");
    const vendor = changesTo(scan({ reading: long }), {})
      ["reading.is"]!.split("|")
      .at(-1)!;
    expect(vendor.length).toBeGreaterThan(48);
  });

  it("that is the word for nothing is told apart", () => {
    expect(kept("none")).toBe("None");
    expect(kept("  two\n lines ")).toBe("two lines");
  });
});

describe("a file with anything this version doesn't know is held back, and nothing on it is read or written over", () => {
  const HELD = changesTo(scan({ reading: read(), decisions: { discarded: "Private" } }), {});

  it.each<[string, Record<string, string>]>([
    ["a later version of its marks", { "scan.v": "2" }],
    ["a later version of its reading", { "reading.v": "2" }],
    ["an unknown key", { "scan.notOnLine": "05.10.2026|1.00|1|Cash" }],
    ["an unknown key of its reading", { "reading.currency": "usd" }],
    ["another sort of file", { "scan.is": "folder" }],
    ["another sort of difference", { "scan.difference": "rounding|3" }],
    ["a card of five digits", { "scan.personalCard": "12345" }],
    ["a first page with a wrong place", { "scan.partOf": "1|first-1" }],
    ["half a page's mark", { "scan.page": "2|batch-1" }],
    ["a bank line with a date that isn't one", { "scan.onSheet": "31.02.2026|1.00|1|X" }],
    ["one with no tab", { "scan.target": "05.10.2026|1.00|1|" }],
    ["another word for yes", { "scan.programExpense": "true" }],
    ["another sort of document", { "reading.is": "abcdefg|text|voucher|1.00|05.10.2026|card|-|A" }],
    ["a wrong total", { "reading.is": "abcdefg|text|receipt|12.5|05.10.2026|card|-|A" }],
    ["a total of nothing", { "reading.is": "abcdefg|text|receipt|0.00|05.10.2026|card|-|A" }],
    ["a wrong date", { "reading.is": "abcdefg|text|receipt|1.00|5.10.2026|card|-|A" }],
    ["a vendor no file's name takes", { "reading.is": "abcdefg|text|receipt|1.00|05.10.2026|card|-|A/B" }],
    ["a reading that doesn't say of what", { "reading.is": "|text|unreadable|said|Faint" }],
    ["another word for why it can't be read", { "reading.is": "abcdefg|ai|unreadable|app|too-dark" }],
    ["tries that don't say of what", { "reading.tries": "2" }],
  ])("%s", (_what, properties) => {
    const held = { ...HELD, ...properties };
    expect(readStored(held)).toEqual({ stored: NOTHING_STORED, later: true });
    expect(() => changesTo(scan(), held)).toThrow(LATER_VERSION);
  });

  it("but not for a key with another prefix, or an unknown one that was taken back", () => {
    const { stored, later } = readStored({ ...HELD, "app.seen": "x", "scan.notOnLine": "none", "scan.v": "none" });
    expect(later).toBe(false);
    expect(stored).toEqual(readStored(HELD).stored);
  });
});

/** A scan's file in the fake Drive, changed and undone by the real write path, log and planner. */
async function onDrive() {
  const fakes = fakePorts(DEMO_PROGRAM, { now: new Date("2026-11-14T14:20:05.000Z") });
  const { tool, toolFolder } = await toolSpreadsheetIn(fakes);
  const { id } = fakes.drive.putFile(fakes.drive.addPath(["Demo", "Inbox"]), "Scan.pdf", Buffer.from("x"));
  let runs = 0;
  const held = async () => (await fakes.drive.getFile(id)).properties ?? {};
  const write = async (changes: Record<string, string>): Promise<string> => {
    const run = `20261114-15200${runs}-a1b2c${runs++}`;
    const ports = withLog(fakes, demoContext(tool, { run }));
    await ports.under("one", "A change", async () => (await ports.openDrive()).setProperties(id, changes));
    return run;
  };
  const change = async (stored: StoredScan): Promise<string> => write(changesTo(stored, await held()));
  const undo = async (run: string): Promise<number> => {
    const log = (await fakes.drive.findSpreadsheet(toolFolder, "Log 2026"))!;
    const rows = (await fakes.sheet(log).readCells(LOG_TAB)).slice(1).map((r) => r.map((c) => c.text));
    const groups = groupLog(parseLog(rows, 2026));
    const change = [...groups.changes.values()].find((c) => c.run === run)!;
    const now = await readNow(
      undoReads([change], groups),
      { sheets: {} as never, drive: () => fakes.openDrive(), gmail: () => fakes.openGmail() },
      { testCopy: false, inboxes: [], duplicatesFolder: DEMO_PROGRAM.duplicatesFolder, monthFolder: () => true },
    );
    const { steps } = planUndo([change], groups, now);
    for (const s of steps)
      if (s.kind === "file properties") await fakes.drive.setProperties(s.fileId, { [s.key]: s.value });
    return steps.length;
  };
  return { change, write, undo, stored: async () => readStored(await held()), held };
}

describe("undo", () => {
  it("of the first mark on a file leaves a later decision standing", async () => {
    const w = await onDrive();
    const first = await w.change(scan());
    await w.change(decided({ duplicateOf: "kept-1" }));
    expect(await w.undo(first)).toBeGreaterThan(0);
    expect(await w.held()).toMatchObject({ "scan.v": "none" });
    expect((await w.stored()).stored).toEqual({ ...NOTHING_STORED, decisions: { duplicateOf: "kept-1" } });
    // And the next change to it says the version again.
    await w.change(decided({ duplicateOf: "kept-1", pages: 2 }));
    expect(await w.held()).toMatchObject({ "scan.v": "1", "scan.is": "scan", "scan.pages": "2" });
  });

  it("of a later version's first change never uncovers its second one to this version", async () => {
    for (const marked of [true, false]) {
      const w = await onDrive();
      if (marked) await w.change(scan());
      const raised = await w.write({ "scan.v": "2", "scan.is": "scan", "scan.discarded": "Private" });
      const decision = await w.write({ "scan.notOnLine": "05.10.2026|1.00|1|Cash" });
      await w.undo(raised);
      expect((await w.held())["scan.v"]).toBe(marked ? "1" : "none");
      expect(await w.stored()).toEqual({ stored: NOTHING_STORED, later: true });
      await w.undo(decision);
      expect((await w.stored()).later).toBe(false);
    }
  });

  it("of an older correction of a reading leaves the newer one whole", async () => {
    const w = await onDrive();
    await w.change(scan({ reading: read() }));
    const older = await w.change(scan({ reading: read({ vendor: "Example Café" }, "admin") }));
    const newest = read({ vendor: "Example Café", amount: "€99.00" }, "admin");
    await w.change(scan({ reading: newest }));
    expect(await w.undo(older)).toBe(0);
    expect((await w.stored()).stored.reading).toEqual(newest);
  });

  it("puts back a value with a checksum, a Gmail ID or a large amount: the log masks none of them", async () => {
    const large = scan({
      page: { batchId: "batch-1", md5: MD5, page: 1 },
      email: { gmailMessageId: "0123456789012345", part: 1 },
      reading: read({ amount: "€123,456.78" }),
      decisions: { onSheet: { ...LINE, cents: 12345678 } },
    });
    const w = await onDrive();
    await w.change(large);
    const over = await w.change(scan());
    expect(await w.undo(over)).toBeGreaterThan(0);
    expect((await w.stored()).stored).toEqual(large);
  });
});

/** Any scan's state, its texts of letters and bits of numbers. */
const drawStored = (rng: Gen): StoredScan => {
  const bits = [
    "DE00",
    "1234",
    "5678",
    "12",
    "0",
    " ",
    "\n",
    "-",
    ".",
    "|",
    "Konto",
    "Nr",
    ":",
    "a",
    "ß",
    "€",
    "👍",
    "none",
  ];
  const text = () => `x${Array.from({ length: rng.int(0, 40) }, () => rng.pick(bits)).join("")}`;
  const some = <T>(value: () => T): T | undefined => (rng.bool() ? value() : undefined);
  const hex = (length: number) => Array.from({ length }, () => "0123456789abcdef"[rng.int(0, 15)]).join("");
  const card = () => String(rng.int(0, 9999)).padStart(4, "0");
  const line = (): RowSubject => ({ ...LINE, cents: rng.int(0, 99_999_999), place: rng.int(1, 9) });
  const decisions: Record<keyof StoredDecisions, unknown> = {
    partOf: some(() => ({ fileId: "first-1", place: rng.int(2, 30) })),
    pages: some(() => rng.int(2, 30)),
    duplicateOf: some(() => "kept-1"),
    discarded: some(text),
    onSheet: some(line),
    target: some(line),
    personalCard: some(card),
    programExpense: some(() => true),
    difference: some(() => (rng.bool() ? { kind: "tip" } : { kind: "other", text: text() })),
    notLines: some(() => Array.from({ length: rng.int(1, 14) }, () => lineMark(line()))),
    record: some(() => "cash-payment"),
  };
  const own = some(card);
  const amount = `€${rng.int(1, 9_999)}.${rng.int(10, 99)}`;
  const reading = rng.bool() ? couldnt(text()) : read({ vendor: text(), amount, ...(own ? { card: own } : {}) });
  return {
    is: rng.pick(["scan", "combined"] as const),
    page: some(() => ({ batchId: "batch-1", md5: hex(32), page: rng.int(1, 40) })) ?? null,
    split: some(() => ({ md5: hex(32), pages: rng.int(1, 40) })) ?? null,
    mergedInto: some(() => "whole-1") ?? null,
    mergedFrom: some(() => "first-1") ?? null,
    email: some(() => ({ gmailMessageId: hex(16), part: rng.int(1, 9) })) ?? null,
    decisions: Object.fromEntries(Object.entries(decisions).filter(([, v]) => v !== undefined)) as StoredDecisions,
    reading: some(() => ({ ...reading, by: rng.pick(["text", "ocr", "ai", "admin", "before"]) })) ?? null,
    tries: some(() => ({ runs: rng.int(1, 2), content: CONTENT })) ?? null,
  };
};

describe("whatever a file has been through", () => {
  it("it says what was stored last, within Drive's limits, and nothing in it is masked by the log", () => {
    let most = 0;
    forAll(
      { seed: 571, runs: 500 },
      (rng) => [drawStored(rng), drawStored(rng), drawStored(rng)],
      (states) => {
        let held: Record<string, string> = {};
        for (const state of states) {
          held = { ...held, ...changesTo(state, held) };
          const { stored, later } = readStored(held);
          expect(later).toBe(false);
          // Its texts may have been cut and scrubbed; what they became is stored as it is from then on.
          expect(changesTo(stored, held)).toEqual({});
          const plain = ({ decisions, reading, ...rest }: StoredScan) => ({
            ...rest,
            decided: { ...decisions, discarded: "discarded" in decisions, difference: decisions.difference?.kind },
            read: reading && [reading.by, reading.content, "unreadable" in reading.read],
          });
          expect(plain(stored)).toEqual(plain(state));
          const entry = { fileId: "f", driveName: "Scan.pdf", md5: "m", localPath: "/x", status: "new" };
          const taken = validateManifest({ entries: [{ ...entry, read: stored.reading?.read ?? null }] }).entries[0]!;
          const before = readingOf({ read: state.reading?.read ?? null } as ManifestEntry);
          expect(readingOf(taken)).toEqual(before && { ...before, vendor: expect.any(String) });
        }
        for (const [key, value] of Object.entries(held)) {
          expect(bytes(key + value)).toBeLessThanOrEqual(124);
          expect(scrubBankIds(value)).toBe(value);
        }
        most = Math.max(most, Object.keys(held).length);
      },
    );
    // Every key there is, and Drive's own limit is 30 for all apps together.
    expect(most).toBe(21);
  });

  it("the table at the top names every key", () => {
    const text = readFileSync(join(REPO_ROOT, "src/tools/receipts-inbox/stored-scan.ts"), "utf8");
    const table = text.slice(0, text.indexOf("import "));
    const keys = new Set(text.match(/\b(scan|reading)\.[a-zA-Z]+(?=")/g));
    expect(keys.size).toBe(21);
    expect([...keys].filter((key) => !table.includes(`// ${key} `))).toEqual([]);
  });
});

it("only the admin's click that files a receipt writes them: no other route, and no run, tool or script", () => {
  const inbox = "src/tools/receipts-inbox";
  /** That click, whose own test says what reaches it. */
  const door = "src/app/server/file-receipt.ts";
  /** What a receipt's page is worked out from: the app's one way to them, which only reads. */
  const reads = `${inbox}/receipt-look.ts`;
  /** The run that brings in receipts, which only reads them too. */
  const brings = `${inbox}/bring-in.ts`;
  /**
   * The modules that read or write them, the steps that read receipts and file them, the admin's own filings, the Cash tab's
   * writer that nothing reaches yet (receipts-inbox-cash.test.ts), the form a
   * click files (receipts-inbox-records.test.ts), the fake, and the sandbox's run of the reading step: they name each
   * other, and nothing else may name one.
   */
  const closed = [
    door,
    reads,
    brings,
    `${inbox}/by-hand.ts`,
    `${inbox}/by-hand-look.ts`,
    `${inbox}/cash.ts`,
    `${inbox}/copies.ts`,
    `${inbox}/file-step.ts`,
    `${inbox}/merged-from.ts`,
    `${inbox}/stored-scan.ts`,
    `${inbox}/scans.ts`,
    `${inbox}/drive-scan-store.ts`,
    `${inbox}/drive-scans.ts`,
    `${inbox}/known-receipts.ts`,
    `${inbox}/reading-step.ts`,
    `${inbox}/records.ts`,
    "src/sandbox/fakes/scan-store.ts",
    "src/sandbox/reading-check.ts",
  ];
  const files = [...sourceFiles("src"), ...sourceFiles("scripts")];
  for (const f of closed) expect(files).toContain(f);
  // By its text, so an import made at run time or in a comment's example is seen too.
  const names =
    /(?:stored-scan|receipts-inbox\/scans|["'/]\.\/scans|scan-store|drive-scans|file-step|merged-from|receipts-inbox\/by-hand|\.\/by-hand-look)(?:\.[cm]?[jt]s)?["']/;
  const naming = files.filter((f) => !closed.includes(f) && names.test(readFileSync(join(REPO_ROOT, f), "utf8")));
  expect(naming).toEqual([]);
  // The pattern finds the imports there are.
  expect(closed.filter((f) => names.test(readFileSync(join(REPO_ROOT, f), "utf8"))).sort()).toEqual([...closed].sort());
  // The door names the admin's filings alone, never what saves or reads the properties.
  const doors = fileEdges("src").edges.filter((e) => e.from === door && e.to.startsWith("src/tools/"));
  expect(doors.map((e) => e.to)).toEqual([`${inbox}/by-hand.ts`]);
  // Of a load, what a move carries is never named there, and neither are the marks a write is made of.
  for (const file of [reads, brings])
    expect(readFileSync(join(REPO_ROOT, file), "utf8")).not.toMatch(/setProperties|propertiesOf|changesTo|splitMarks/);
});

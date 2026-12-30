// An undo's words (#55 v3 §5.1, §5.3's reasons, §5.11): a change named by its row in words, never a row number
// (#8 Q9); dates and amounts in the program's own formats; a reason a kept change gives, ASCII-only since it reaches
// the log as a kept row's Why. Synthetic data only: any IBAN is DE00.

import { describe, expect, it } from "vitest";
import { ITEMS_TAB } from "../src/shared/items/line";
import { buildLogRow, type Exact, type LogEntry } from "../src/shared/log/format";
import { groupLog, type LogChange, type LogRow, parseLog } from "../src/shared/log/read";
import { parseMoneyFormat } from "../src/shared/program-format";
import type { KeptReason, LeftInMonth, UndoStep } from "../src/shared/undo/plan";
import { changeWords, describeChange, effectWords, keptWords, leftWords } from "../src/shared/undo/words";
import { DEMO_PERSON, DEMO_PROGRAM } from "./helpers/log-rows";

const RUN = "20261114-152005-a1b2c3";
const OCT = "(10) October 2026";
const SHOP = "01.10.2026 · Example Shop · €12.50";
const IBAN = "DE00 1234 5678 9012 3456 78";
const US = { ...DEMO_PROGRAM, dateFormat: "MM/DD/YYYY" as const, moneyFormat: parseMoneyFormat("1.234,56 €")! };

function entry(over: Partial<LogEntry> = {}): LogEntry {
  return {
    time: new Date("2026-11-14T14:20:05.000Z"),
    offsetMinutes: 60,
    run: RUN,
    person: DEMO_PERSON,
    why: "Filed: exact amount, one open row",
    change: `${RUN}-1`,
    kind: "cell",
    where: "Finance sheet",
    via: "CLI receipts-inbox file",
    version: "0.1.0",
    ...over,
  };
}
const cellEntry = (column: string, old: Exact, now: Exact, over: Partial<LogEntry> = {}) =>
  entry({ tab: OCT, row: 17, column, rowIs: SHOP, oldExact: old, newExact: now, ...over });
const text = (t: string): Exact => ({ kind: "text", text: t });
const EMPTY: Exact = { kind: "empty" };

function changeOf(...entries: LogEntry[]): LogChange {
  return groupLog(parseLog(entries.map(buildLogRow), 2026)).changes.get(`${RUN}-1`)!;
}

const filing = () =>
  changeOf(
    cellEntry("Receipt", EMPTY, { kind: "chip", fileId: "scan-1" }),
    entry({
      kind: "file moved",
      where: "Drive",
      what: { name: "Example Shop.pdf", id: "scan-1" },
      from: { path: "2026 Demo Finances / Demo scans", id: "folder-inbox" },
      to: { path: "2026 Demo Finances / (10) October 2026 Receipts", id: "folder-month" },
    }),
  );

describe("what an undone filing leaves in the month's folder", () => {
  const RUN_OF = { kind: "run", when: "14.11.2026, 15:20 to 15:21" } as const;
  const moved = () =>
    changeOf(
      entry({
        ...{ kind: "file moved", where: "Drive", what: { name: "Page 1.pdf", id: "scan-1" } },
        from: { path: "Demo / Demo scans", id: "folder-inbox" },
        to: { path: "Demo / October Receipts", id: "folder-month" },
      }),
    );
  const left = (over: Partial<LeftInMonth> = {}): LeftInMonth => ({
    ...{ change: "filing", names: ["Page 1.pdf", "Page 2.pdf"], movedBy: moved(), canMoveBack: true },
    ...{ folder: "Demo / October Receipts [folder-month]", from: "Demo / Demo scans [folder-inbox]", ...over },
  });

  it("names several pages in one sentence", () => {
    expect(leftWords(left(), RUN_OF, false, DEMO_PROGRAM)).toEqual({
      what: "Page 1.pdf and Page 2.pdf, in October Receipts",
      how:
        "To move them back to Demo scans, go to Run History on the Runs page and undo this change from the run of " +
        "14.11.2026, 15:20 to 15:21: Moved Page 1.pdf to October Receipts.",
    });
  });

  it("names no click that wouldn't work, and no bank identifier", () => {
    const { what, how } = leftWords(
      left({ names: [`Scan ${IBAN}.pdf`], canMoveBack: false }),
      RUN_OF,
      true,
      DEMO_PROGRAM,
    );
    expect(how).toBe("The app can't move it back. Call support.");
    expect(what).not.toContain("1234 5678");
  });
});

describe("a change in words", () => {
  it.each<[string, () => LogChange, string]>([
    ["a filing", filing, "Filed the receipt for Example Shop, 01.10.2026, €12.50, October"],
    [
      "a row marked as needing no receipt",
      () => changeOf(cellEntry("Receipt", EMPTY, text("N/A")), cellEntry("Details", EMPTY, text("Bank fee"))),
      "Marked Example Shop, 01.10.2026, €12.50, October as needing no receipt",
    ],
    [
      "a Category filled",
      () => changeOf(cellEntry("Category", EMPTY, text("Groceries"))),
      "Changed Category for Example Shop, 01.10.2026, €12.50, October",
    ],
    [
      "a Settings value",
      () =>
        changeOf(
          entry({
            where: "Tool spreadsheet",
            tab: "Settings",
            row: 3,
            column: "Value",
            oldExact: text("a"),
            newExact: text("b"),
          }),
        ),
      "Changed Value in Settings",
    ],
    [
      "a rule turned off, whose other cells are logged as they are",
      () => {
        const rule = (column: string, old: Exact, now: Exact) =>
          entry({ where: "Tool spreadsheet", tab: "Vendors", row: 3, column, oldExact: old, newExact: now });
        return changeOf(
          rule("Turned off on", EMPTY, text("14.11.2026")),
          rule("Bank text starts with", text("EXAMPLE"), text("EXAMPLE")),
          rule("Category", EMPTY, EMPTY),
        );
      },
      "Changed Turned off on in Vendors",
    ],
    [
      "a rule whose Vendor holds a bank reference, which the log masks, and another whose own was changed",
      () => {
        const at = { where: "Tool spreadsheet" as const, tab: "Vendors" };
        const masked = (row: number, was: string, is: string) =>
          entry({
            ...at,
            ...{ row, column: "Vendor", oldValue: was, newValue: is },
            ...{ oldExact: text(was), newExact: text(is) },
          });
        const category = entry({ ...at, row: 3, column: "Category", oldExact: EMPTY, newExact: text("Books") });
        const asItIs = changeOf(category, masked(3, `Shop ${IBAN}`, `Shop ${IBAN}`));
        expect(changeWords(changeOf(masked(3, `Shop ${IBAN}`, "Shop")), DEMO_PROGRAM)).toBe(
          "Changed Vendor in Vendors",
        );
        return asItIs;
      },
      "Changed Category in Vendors",
    ],
    [
      "a copy moved to Duplicates",
      () =>
        changeOf(
          entry({
            kind: "file moved",
            where: "Drive",
            what: { name: "Example Shop (2).pdf", id: "scan-2" },
            from: { path: "2026 Demo Finances / Demo scans", id: "folder-inbox" },
            to: { path: "2026 Demo Finances / Duplicates", id: "folder-dup" },
          }),
        ),
      "Moved Example Shop (2).pdf to Duplicates",
    ],
    [
      "an upload into the inbox",
      () =>
        changeOf(
          entry({
            kind: "file uploaded",
            where: "Drive",
            what: { name: "Invoice.pdf", id: "pulled-1" },
            to: { path: "2026 Demo Finances / Demo scans", id: "folder-inbox" },
          }),
        ),
      "Added Invoice.pdf to Demo scans",
    ],
    [
      "an email labelled",
      () => changeOf(entry({ kind: "label", where: "Gmail", what: { id: "msg-1" }, to: "Receipts/Filed" })),
      "Labelled an email",
    ],
    [
      "a tab made",
      () => changeOf(entry({ kind: "tab added", where: "Tool spreadsheet", tab: "Run lock" })),
      "Made the Run lock tab",
    ],
    [
      "bank lines imported",
      () => changeOf(entry({ kind: "row added", tab: OCT, newValue: "12 lines" })),
      "Imported bank lines into October 2026",
    ],
    [
      "bank lines imported into tabs the import made, with its ledger lines",
      () =>
        changeOf(
          entry({ kind: "tab added", tab: "(9) September 2026" }),
          entry({ kind: "tab added", tab: OCT }),
          entry({ kind: "row added", tab: "(9) September 2026", row: 2, column: "Date" }),
          entry({ kind: "row added", tab: OCT, row: 2, column: "Date" }),
          entry({ kind: "row added", tab: "Import ledger", newValue: "12 lines" }),
        ),
      "Imported bank lines into September 2026 and October 2026",
    ],
    [
      "three columns filled",
      () => changeOf(...["Receipt", "Category", "Details"].map((c) => cellEntry(c, EMPTY, text("x")))),
      "Changed Receipt, Category and Details for Example Shop, 01.10.2026, €12.50, October",
    ],
  ])("names %s", (_, change, words) => {
    expect(changeWords(change(), DEMO_PROGRAM)).toBe(words);
  });

  const drive = (kind: LogEntry["kind"]) => () =>
    changeOf(
      entry({
        kind,
        where: "Drive",
        what: { name: "Scan.pdf", id: "scan-1" },
        to: { path: "2026 / Duplicates", id: "d" },
      }),
    );
  it.each<[string, () => LogChange, string]>([
    ["filings", filing, "Filed 13 more receipts"],
    [
      "rows marked",
      () => changeOf(cellEntry("Receipt", EMPTY, text("N/A"))),
      "Marked 13 more rows as needing no receipt",
    ],
    [
      "Categories filled",
      () => changeOf(cellEntry("Category", EMPTY, text("Groceries"))),
      "Changed Category for 13 more rows",
    ],
    [
      "Settings values",
      () =>
        changeOf(entry({ where: "Tool spreadsheet", tab: "Settings", row: 3, column: "Value", newExact: text("b") })),
      "Changed Value in Settings 13 more times",
    ],
    ["imports", () => changeOf(entry({ kind: "row added", tab: OCT })), "Imported bank lines 13 more times"],
    ["tabs made", () => changeOf(entry({ kind: "tab added", tab: OCT })), "Made 13 more tabs"],
    [
      "emails labelled",
      () => changeOf(entry({ kind: "label", where: "Gmail", what: { id: "msg-1" } })),
      "Labelled 13 more emails",
    ],
    ["files moved", drive("file moved"), "Moved 13 more files to Duplicates"],
    ["files added", drive("file uploaded"), "Added 13 more files to Duplicates"],
    ["folders made", drive("folder made"), "Made 13 more folders"],
    ["file details", drive("file properties"), "Changed the details of 13 more files"],
    ["changes it has no words for", drive("spreadsheet made"), "Made 13 more changes"],
  ])("counts more %s", (_, change, words) => {
    expect(describeChange(change(), DEMO_PROGRAM).more(13)).toBe(words);
  });

  // A change to an item's line logs its Key and Added too, though nothing in them changes.
  const itemCell = (row: number, column: string, was: string, now: string, kind: LogEntry["kind"] = "cell") =>
    entry({ kind, where: "Tool spreadsheet", tab: "Needs attention", row, column, oldValue: was, newValue: now });
  const item = (key: string, ...cells: [string, string, string][]) => [
    ...["Key", "Added"].map((c) => itemCell(4, c, c === "Key" ? key : "then", c === "Key" ? key : "then")),
    ...cells.map((c) => itemCell(4, ...c)),
  ];
  const ROW_KEY = `1/row:${OCT}|01.10.2026|1250|1`;
  it.each<[string, LogEntry[], string, string]>([
    [
      "a label",
      item(ROW_KEY, ["Label", "", "Ask Someone"]),
      "Labelled the Missing Receipt item for 01.10.2026, €12.50, October: Ask Someone",
      "Labelled 13 more items",
    ],
    [
      "a label with the item's first line",
      [itemCell(4, "Key", "", ROW_KEY, "row added"), itemCell(4, "Label", "", "Ask Someone", "row added")],
      "Labelled the Missing Receipt item for 01.10.2026, €12.50, October: Ask Someone",
      "Labelled 13 more items",
    ],
    [
      "a label taken off",
      item("10/month:2026-10", ["Label", "Ask Someone", ""]),
      "Took the label off the Cash Unaccounted item for October",
      "Took 13 more labels off",
    ],
    [
      "a dismissal",
      item("3/file:scan-1", ["Resolved", "", "now"], ["Dismissed because", "", "A copy"]),
      "Dismissed the Unsure Match item",
      "Dismissed 13 more items",
    ],
    [
      "a reopening",
      item("3/file:scan-1", ["Resolved", "now", ""], ["Dismissed because", "A copy", ""]),
      "Reopened the Unsure Match item",
      "Reopened 13 more items",
    ],
    [
      "two items closed at once",
      [
        ...item("3/file:scan-1", ["Resolved", "", "now"]),
        itemCell(5, "Key", "4/file:scan-2", "4/file:scan-2"),
        itemCell(5, "Resolved", "", "now"),
      ],
      "Closed the Unsure Match item, and 1 more",
      "Closed 13 more items",
    ],
    [
      "one item added and another closed, naming neither for what was done to the other",
      [itemCell(9, "Key", "", "4/file:scan-2", "row added"), ...item("3/file:scan-1", ["Resolved", "", "now"])],
      "Changed 2 needs-attention items",
      "Changed needs-attention items 13 more times",
    ],
    [
      "three lines added",
      [7, 8, 9].map((row) => itemCell(row, "Key", "", `3/file:scan-${row}`, "row added")),
      "Added 3 needs-attention items",
      "Added 13 more needs-attention items",
    ],
    [
      "an item's wait",
      item("3/file:scan-1", ["Wait from", "", "01.10.2026"]),
      "Changed the Unsure Match item",
      "Changed 13 more items",
    ],
    [
      "a line whose Key a later version wrote",
      item("99/file:scan-1", ["Label", "", "Ask Someone"]),
      "Labelled a needs-attention item: Ask Someone",
      "Labelled 13 more items",
    ],
    [
      "a line added",
      [itemCell(4, "Key", "", "3/file:scan-1", "row added")],
      "Added a needs-attention item",
      "Added 13 more needs-attention items",
    ],
    [
      "a Category with the item it closes: only the Category",
      [cellEntry("Category", EMPTY, text("Groceries")), ...item(ROW_KEY, ["Resolved", "", "now"])],
      "Changed Category for Example Shop, 01.10.2026, €12.50, October",
      "Changed Category for 13 more rows",
    ],
  ])("names what a change did to an item: %s", (_, entries, words, more) => {
    const described = describeChange(changeOf(...entries), DEMO_PROGRAM);
    expect([described.words, described.more(13)]).toEqual([words, more]);
  });

  it("names no row by its number", () => {
    const words = [filing(), changeOf(cellEntry("Category", EMPTY, text("Groceries")))].map((c) =>
      changeWords(c, DEMO_PROGRAM),
    );

    for (const w of words) {
      expect(w).not.toMatch(/\brow\s*\d/i);
      expect(w).not.toMatch(/\b17\b/);
    }
  });

  it("shows the date and the amount in the program's own formats", () => {
    const change = changeOf(
      cellEntry("Receipt", EMPTY, { kind: "chip", fileId: "scan-1" }, { rowIs: "01.10.2026 · Example Shop · 12,50 €" }),
    );

    expect(changeWords(change, US)).toBe("Changed Receipt for Example Shop, 10/01/2026, 12,50 €, October");
  });

  it("never lets a DE00 IBAN in Details, or in the row's words, reach the words", () => {
    const change = changeOf(cellEntry("Details", EMPTY, text("Refund")));
    const row: LogRow = { ...change.rows[0]!, newValue: `Refund to ${IBAN}`, newExact: `text:Refund to ${IBAN}` };
    const leaky: LogChange = {
      ...change,
      why: `Paid to ${IBAN}`,
      rows: [{ ...row, rowIs: `01.10.2026 · Transfer ${IBAN} · €12.50` }],
    };

    expect(changeWords(leaky, DEMO_PROGRAM)).not.toMatch(/DE00|\d{4} \d{4}/);
  });

  it("falls back to the change's Why for a change it has no words for", () => {
    const change = changeOf(
      entry({
        kind: "spreadsheet made",
        where: "Drive",
        what: { name: "Log 2026", id: "log-1" },
        why: "Made the year's log",
      }),
    );

    expect(changeWords(change, DEMO_PROGRAM)).toBe("Made the year's log");
  });
});

describe("why a change is kept", () => {
  const later = changeOf(
    entry({ time: new Date("2026-11-15T07:40:00.000Z"), why: "Vendor rule: Example Shop is Office" }),
  ).rows[0]!;
  const reasons: [KeptReason, string][] = [
    [{ kind: "already undone", by: later }, "Already undone on 15.11.2026 at 08:40"],
    [{ kind: "an undo" }, "An undo can't be undone"],
    [
      { kind: "changed by a later change", row: later, by: "run" },
      "Changed by a later run on 15.11.2026 at 08:40: Vendor rule: Example Shop is Office",
    ],
    [
      { kind: "changed by a later change", row: later, by: "single action" },
      "Changed by the admin on 15.11.2026 at 08:40: Vendor rule: Example Shop is Office",
    ],
    [{ kind: "changed by hand", target: "cell" }, "Changed by hand in the sheet since the run"],
    [{ kind: "changed by hand", target: "file" }, "Moved or renamed in Drive since the run"],
    [{ kind: "changed by hand", target: "message" }, "Its email labels changed in Gmail since the run"],
    [{ kind: "changed by hand", target: "property" }, "Its file details changed in Drive since the run"],
    [{ kind: "masked" }, "The log keeps this value masked, so it can't be put back"],
    [{ kind: "not recorded" }, "The cell held a link the log can't record, so it can't be put back"],
    [{ kind: "label unknown", name: "Receipts/New" }, "Can't tell which email label this was: Receipts/New"],
    [{ kind: "row not found" }, "Can't find the row: It moved or was removed"],
    [
      { kind: "column not found", column: "Category" },
      "Can't find the Category column: It was renamed, moved or removed",
    ],
    [
      { kind: "column not found", column: "Balance", moved: "G7 is an amount, but column G is for Receipt" },
      "Can't find the Balance column: G7 is an amount, but column G is for Receipt",
    ],
    [{ kind: "row not certain" }, "Can't tell which row this was: Its date, vendor and amount don't name just one"],
    [{ kind: "row unclear" }, "Can't tell which row this was: Two differ only in a number the log leaves out"],
    [
      { kind: "rows alike" },
      "Can't tell which row this was, since another has or had the same date, vendor and amount: Ask support to correct it",
    ],
    [{ kind: "labels on the test copy" }, "Email labels are kept on the test copy: Gmail has no test copy"],
    [{ kind: "tab made" }, "Made a tab and set it up: Undo leaves tabs as they are"],
    [{ kind: "imported rows" }, "Imported rows: Undo the import on its own"],
    [{ kind: "inbox upload" }, "A document in the inbox stays there: Set it aside in the inbox"],
    [
      { kind: "file in use", line: { rowIs: "", tab: "(10) October 2026" } },
      "This file is the receipt on another line: Call support",
    ],
    [{ kind: "file maybe in use" }, "Another row's receipt may still point at this file: Can't find that row to check"],
    [{ kind: "unreadable" }, "The log can't be read back for this change, so it can't be undone"],
    [{ kind: "no handler", rowKind: "file copied" }, "This kind of change can't be undone yet"],
  ];

  it.each(reasons)("words %j", (reason, words) => {
    expect(keptWords(reason, DEMO_PROGRAM)).toBe(words);
  });

  it("names the line that has a file in use, in the program's formats and with no bank identifier", () => {
    const rowIs = "05.10.2026 · Example Books DE00123456781234567890 · 22,22 €";
    const reason: KeptReason = { kind: "file in use", line: { rowIs, tab: "(10) October 2026" } };
    expect(keptWords(reason, US)).toMatch(
      /^This file is the receipt on Example Books …, 10\/05\/2026, 22,22 €, October: Call support$/,
    );
  });

  it("uses only ASCII, since a kept row's Why reaches the log", () => {
    for (const [reason] of reasons) expect(keptWords(reason, DEMO_PROGRAM)).toMatch(/^[\x20-\x7e]*$/);
  });

  it("shows when in the program's date format", () => {
    expect(keptWords({ kind: "already undone", by: later }, US)).toBe("Already undone on 11/15/2026 at 08:40");
  });
});

describe("what an undo does, in words", () => {
  const closing = (column: string, value: Extract<UndoStep, { kind: "cell" }>["value"], tab = "Needs attention") => ({
    ...{ change: `${RUN}-1`, kind: "cell" as const, where: "Tool spreadsheet" as const, tab, row: 1, col: 1, column },
    ...{ seen: { text: "x", exact: "text:x" }, value, showed: "" },
  });
  const CLOSING = ["Resolved", "Resolved by", "How", "Change", "Dismissed because"];

  it("says once what becomes of an item, and never its tab's columns", () => {
    const receipt = { ...closing("Receipt", { kind: "clear" }, OCT), where: "Finance sheet" as const };
    const label = closing("Label", { kind: "clear" });

    expect(effectWords([receipt, ...CLOSING.map((c) => closing(c, { kind: "clear" })), label])).toBe(
      "Clears Receipt, reopens what it closed, clears Label",
    );
    expect(effectWords(CLOSING.map((c) => closing(c, { kind: "text", text: "x" })))).toBe("Closes it again");
    // A column of that name on another tab is only a column.
    expect(effectWords([closing("How", { kind: "clear" }, OCT)])).toBe("Clears How");
  });

  it("names each step's effect once, in order", () => {
    const base = {
      change: `${RUN}-1`,
      where: "Finance sheet" as const,
      tab: OCT,
      row: 1,
      seen: { text: "x", exact: "text:x" },
    };
    const steps: UndoStep[] = [
      { ...base, kind: "cell", col: 5, column: "Receipt", value: { kind: "clear" }, showed: "" },
      { ...base, kind: "cell", col: 4, column: "Details", value: { kind: "text", text: "Lunch" }, showed: "Lunch" },
      { change: `${RUN}-1`, kind: "move file", fileId: "scan-1", from: "m", to: "i", name: "Example Shop.pdf" },
      {
        change: `${RUN}-1`,
        kind: "file to duplicates",
        fileId: "c-1",
        from: "m",
        yearFolder: "y",
        name: "Combined.pdf",
      },
      { change: `${RUN}-1`, kind: "file stays", fileId: "p-2", folder: "Demo / Demo scans [i]", name: "Scan 2.pdf" },
      { change: `${RUN}-1`, kind: "labels", messageId: "msg-1", add: ["INBOX"], remove: [] },
      { change: `${RUN}-1`, kind: "file properties", fileId: "scan-1", key: "scan.target", value: "none", was: "1" },
      { change: `${RUN}-1`, kind: "file properties", fileId: "scan-1", key: "scan.v", value: "none", was: "1" },
      ...[2, 3].map((row): UndoStep => ({
        ...{ change: `${RUN}-1`, kind: "item stays open", where: "Tool spreadsheet", tab: ITEMS_TAB, row, cells: [] },
      })),
    ];

    expect(effectWords(steps)).toBe(
      "Clears Receipt, puts back Details, moves Example Shop.pdf back, moves Combined.pdf to Duplicates, leaves Scan 2.pdf in Demo scans, where it is already, puts back the email's labels, puts back the file's details, leaves its needs-attention item open",
    );
  });
});

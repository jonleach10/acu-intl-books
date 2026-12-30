import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { buildChecklist, buildGapExport, itemSlug, writeGapExport, type PlannerGaps, type Plan, type Tick } from "../src/tools/gap-export/export";
import { readTicks, runGapExport } from "../src/tools/gap-export/run";
import { EMPTY_CELL, type CellInfo } from "../src/shared/google/sheets";
import { moneyInTeller } from "../src/shared/payment-side";

const cell = (text: string, chipUris: string[] = []): CellInfo => ({ ...EMPTY_CELL, text, chipUris });
const HEADER = ["Date", "Vendor", "Amount", "Category", "Details", "Receipt"];
const row = (date: string, vendor: string, amount: string, category: string, details: string, receipt: string, chip = false): CellInfo[] => [
  cell(date),
  cell(vendor),
  cell(amount),
  cell(category),
  cell(details),
  cell(receipt, chip ? ["https://drive.google.com/file/d/abc"] : []),
];
const grid = (...rows: CellInfo[][]): CellInfo[][] => [HEADER.map((h) => cell(h)), ...rows];

const planner: PlannerGaps = {
  kinds: { sub: { name: "Subscription" }, misc: { name: "Miscellaneous" } },
  groups: [
    { id: "g1", kind: "sub", title: "Software", rows: [[7, 7, "x", 0, "x"], [7, 8, "x", 0, "x"], [7, 9, "x", 0, "x"], [7, 10, "x", 0, "x"]] },
    { id: "g2", kind: "misc", title: "Odd ones", rows: [[7, 11, "x", 0, "x"]] },
  ],
};
const plans = new Map<string, Plan>([
  ["g1", { plan: " Ask the vendor ", rowNotes: { "7-8": "On hold: waiting", "7-9": "Pending", "7-10": "Decided: no receipt" } }],
  ["g2", { status: "none", plan: "" }],
]);

const july = grid(
  row("01.07.2026", "Chip Ltd", "€10.00", "Software", "has chip", "", true), // row 2
  row("02.07.2026", "Text Ltd", "€13.00", "Software", "has text", "see mail"), // row 3
  row("03.07.2026", "Free Ltd", "€14.00", "Software", "n/a", "N/A"), // row 4
  row("04.07.2026", "Empty row", "", "", "", "N/A"), // row 5
  [], // row 6: blank
  row("05.07.2026", "Plan Ltd", "€20.00", "Software", "DE89 3704 0044 0532 0130 00 and 123456789", ""), // row 7
  row("06.07.2026", "Hold Ltd", "€30.00", "Software", "hold", ""), // row 8
  row("07.07.2026", "Pend Ltd", "€40.00", "Software", "pend", ""), // row 9
  row("08.07.2026", "Dec Ltd", "€50.00", "Software", "dec", ""), // row 10
  row("09.07.2026", "None Ltd", "€60.00", "Misc", "none", ""), // row 11
  row("10.07.2026", "Credit Ltd", "plus €5.00", "Misc", "refund", ""), // row 12, ungrouped credit
  row("11.07.2026", "Bank Ltd", "-€6.40", "Misc", "negative", ""), // row 13, ungrouped
);

describe("buildGapExport", () => {
  const out = buildGapExport([{ title: "(7) July 2026", cells: july }, { title: "Cash", cells: [] }], planner, plans);

  it("skips tabs that are not month tabs", () => {
    expect(out.months).toHaveLength(1);
  });

  it("tallies the month", () => {
    expect(out.months[0]).toEqual({
      month: 7,
      monthName: "July",
      rows: 11,
      withReceipt: 2,
      noReceiptNeeded: 2,
      missing: 7,
      missingAmount: 200,
      ticked: 0,
      state: "needs you",
    });
    expect(Object.keys(out.months[0]!)).toEqual(["month", "monthName", "rows", "withReceipt", "noReceiptNeeded", "missing", "missingAmount", "ticked", "state"]);
  });

  it("does not count chip, text or N/A rows as gaps", () => {
    expect(out.gaps.map((g) => g.row)).toEqual([7, 8, 9, 10, 11, 12, 13]);
  });

  it("joins a grouped row to its plan, scrubbed", () => {
    expect(out.gaps[0]).toEqual({
      key: "7-7",
      month: 7,
      monthName: "July",
      row: 7,
      date: "05.07.2026",
      vendor: "Plan Ltd",
      amount: 20,
      category: "Software",
      details: "… and …",
      group: "Software",
      kind: "Subscription",
      status: "Planned",
      note: "",
      plan: "Ask the vendor",
      itemId: "r-2026-07-05-plan-ltd-2000",
      ticked: false,
      tickedBy: "",
      tickedAt: "",
      tickNote: "",
      declaration: false,
    });
    // The dashboard reads by key order: the old keys first, in their old order, then the new ones.
    expect(Object.keys(out.gaps[0]!)).toEqual([
      ...["key", "month", "monthName", "row", "date", "vendor", "amount", "category", "details", "group", "kind", "status", "note", "plan"],
      ...["itemId", "ticked", "tickedBy", "tickedAt", "tickNote", "declaration"],
    ]);
  });

  it("lets a row note decide the status", () => {
    expect(out.gaps.slice(1, 4).map((g) => [g.status, g.note])).toEqual([
      ["On hold", "On hold: waiting"],
      ["Pending", "Pending"],
      ["Decided", "Decided: no receipt"],
    ]);
  });

  // The dashboard looks for the exact text, so a change to it would quietly count those rows as none.
  it.each([
    ["Review with ABC", "Review with ABC"],
    ["review with ABC: which trip?", "Review with ABC"],
    ["Review with abc", "Review with ABC"],
    ["Review with Ann", "Review with Ann"],
    ["Review with the admin later", "Review with the admin"],
    ["Review with", "No receipt needed?"],
  ])("keeps whoever the note %j names in the status", (note, status) => {
    const p = new Map<string, Plan>([["g2", { status: "none", rowNotes: { "7-11": note } }]]);
    expect(buildGapExport([{ title: "(7) July 2026", cells: july }], planner, p).gaps[4]!.status).toBe(status);
  });

  it("marks a plan with status none as No receipt needed?", () => {
    expect(out.gaps[4]).toMatchObject({ vendor: "None Ltd", status: "No receipt needed?", group: "Odd ones", kind: "Miscellaneous" });
  });

  it("marks a group without a plan file To plan", () => {
    const o = buildGapExport([{ title: "(7) July 2026", cells: july }], planner, new Map());
    expect(o.gaps[0]!.status).toBe("To plan");
    expect(o.gaps[0]!.plan).toBe("");
  });

  it("marks an ungrouped row Not grouped", () => {
    expect(out.gaps[5]).toMatchObject({ group: "Not grouped yet", kind: "Not grouped yet", status: "Not grouped", note: "", plan: "" });
  });

  it("gives a credit a negative amount and leaves it out of the missing amount", () => {
    expect(out.gaps[5]!.amount).toBe(-5);
    expect(out.gaps[6]!.amount).toBe(-6.4);
    // 20 + 30 + 40 + 50 + 60 = 200; the two credits add nothing.
    expect(out.months[0]!.missingAmount).toBe(200);
  });

  it('leaves a payment in out of the missing amount: by its "+", its Category or the import record', () => {
    const cells = grid(
      row("05.07.2026", "Plus Ltd", "+€5.00", "", "", ""),
      row("06.07.2026", "Out Ltd", "€7.00", "", "", ""),
      row("07.07.2026", "In Ltd", "€9.00", "", "", ""),
      row("08.07.2026", "Back Ltd", "€3.00", "refund", "", ""),
    );
    const tabs = [{ title: JULY, cells }];
    expect(buildGapExport(tabs, planner, plans).months[0]).toMatchObject({ missing: 4, missingAmount: 16 });
    const recorded = { tab: JULY, bookingDate: { year: 2026, month: 7, day: 7 }, amountCents: 900, vendor: "In Ltd" };
    const known = buildGapExport(tabs, planner, plans, new Map(), moneyInTeller([recorded]));
    expect(known.months[0]).toMatchObject({ missing: 4, missingAmount: 7 });
    // A tick finds its row by this ID, so the look doesn't change it.
    expect(known.gaps[0]!.itemId).toBe("r-2026-07-05-plus-ltd-500");
  });

  it("counts a run's N/A as missing once the Category isn't one that needs no receipt, and never a person's", () => {
    const cells = grid(
      row("05.07.2026", "Still Ltd", "€5.00", "Bank Fees", "No receipt needed: bank fee", "N/A"),
      row("06.07.2026", "Changed Ltd", "€7.00", "Supplies", "No receipt needed: bank fee", "N/A"),
      row("07.07.2026", "Typed Ltd", "€9.00", "Supplies", "No receipt needed: agreed", "N/A"),
      row("08.07.2026", "Other Fee Ltd", "€9.00", "refund", "No receipt needed: bank fee", "N/A"),
    );
    const out = buildGapExport([{ title: JULY, cells }], planner, new Map());
    expect(out.gaps.map((g) => g.vendor)).toEqual(["Changed Ltd"]);
    expect(out.months[0]).toMatchObject({ missing: 1, noReceiptNeeded: 3, missingAmount: 7 });
  });

  it("finds the header below the first row", () => {
    const shifted = [[cell("Title")], ...july];
    const o = buildGapExport([{ title: "(7) July 2026", cells: shifted }], planner, plans);
    expect(o.gaps[0]).toMatchObject({ key: "7-8", row: 8 });
  });

  it("throws when a month tab lacks a column", () => {
    expect(() => buildGapExport([{ title: "(7) July 2026", cells: [[cell("Date"), cell("Vendor")]] }], planner, plans)).toThrow(/July 2026/);
  });
});

describe("writeGapExport", () => {
  it("creates the out dir and writes both files", () => {
    const base = mkdtempSync(join(tmpdir(), "gap-export-"));
    const out = buildGapExport([{ title: "(7) July 2026", cells: july }], planner, plans);
    const outDir = join(base, "new", "dir");
    writeGapExport(outDir, join(base, "planner", "gaps.json"), out);
    expect(JSON.parse(readFileSync(join(outDir, "gaps.json"), "utf8"))).toHaveLength(7);
    expect(readFileSync(join(outDir, "months.json"), "utf8")).toBe(JSON.stringify(out.months, null, 1));
  });

  it("refuses the folder that holds the planner gaps.json", () => {
    const base = mkdtempSync(join(tmpdir(), "gap-export-"));
    const out = buildGapExport([], planner, plans);
    expect(() => writeGapExport(base, join(base, "gaps.json"), out)).toThrow(/planner/);
    expect(existsSync(join(base, "months.json"))).toBe(false);
  });
});

const JULY = "(7) July 2026";
const julyOut = (ticks?: ReadonlyMap<string, Tick>) => buildGapExport([{ title: JULY, cells: july }], planner, plans, ticks);

describe("itemSlug", () => {
  it("is lowercase letters and digits with single hyphens, at most 30 characters", () => {
    expect(itemSlug("Plan Ltd")).toBe("plan-ltd");
    expect(itemSlug("  Café & Bar -- GmbH!! ")).toBe("cafe-bar-gmbh");
    expect(itemSlug("Cafés")).toBe("cafes");
    expect(itemSlug("A very long vendor name that goes on and on")).toBe("a-very-long-vendor-name-that-g");
    expect(itemSlug("Twentyeight chars long name -- x").length).toBeLessThanOrEqual(30);
    expect(itemSlug("Twentyeight chars long name -- x")).not.toMatch(/-$/);
    expect(itemSlug("***")).toBe("unknown");
  });
});

describe("item ids", () => {
  it("uses the date, the vendor slug and the cents", () => {
    expect(julyOut().gaps.map((g) => g.itemId)).toEqual([
      "r-2026-07-05-plan-ltd-2000",
      "r-2026-07-06-hold-ltd-3000",
      "r-2026-07-07-pend-ltd-4000",
      "r-2026-07-08-dec-ltd-5000",
      "r-2026-07-09-none-ltd-6000",
      "r-2026-07-10-credit-ltd-cr500",
      "r-2026-07-11-bank-ltd-cr640",
    ]);
  });

  it("falls back to the month when the date does not parse", () => {
    const cells = grid(row("sometime in July", "Odd Ltd", "€11.40", "", "", ""));
    const o = buildGapExport([{ title: JULY, cells }], planner, plans);
    expect(o.gaps[0]!.itemId).toBe("r-m7-odd-ltd-1140");
  });

  it("numbers identical rows -2, -3 in sheet order", () => {
    const cells = grid(row("05.07.2026", "Twin", "€1.00", "", "", ""), row("05.07.2026", "Twin", "€1.00", "", "", ""), row("05.07.2026", "Twin", "€1.00", "", "", ""));
    const ids = buildGapExport([{ title: JULY, cells }], planner, plans).gaps.map((g) => g.itemId);
    expect(ids).toEqual(["r-2026-07-05-twin-100", "r-2026-07-05-twin-100-2", "r-2026-07-05-twin-100-3"]);
  });

  it("keeps the second twin's id when the first one gets a receipt", () => {
    const cells = grid(row("05.07.2026", "Twin", "€1.00", "", "", "", true), row("05.07.2026", "Twin", "€1.00", "", "", ""));
    expect(buildGapExport([{ title: JULY, cells }], planner, plans).gaps[0]!.itemId).toBe("r-2026-07-05-twin-100-2");
  });

  it("gives the same id after a row is inserted above", () => {
    const before = julyOut().gaps[0]!;
    const inserted = [july[0]!, row("01.07.2026", "New Ltd", "€1.00", "", "", "", true), ...july.slice(1)];
    const after = buildGapExport([{ title: JULY, cells: inserted }], planner, plans).gaps.find((g) => g.vendor === "Plan Ltd")!;
    expect(after.row).toBe(before.row + 1);
    expect(after.itemId).toBe(before.itemId);
  });
});

describe("ticks", () => {
  const ticks = new Map<string, Tick>([
    ["r-2026-07-05-plan-ltd-2000", { done: true, by: "Admin", at: "2026-10-27T09:00:00.000Z", note: "asked" }],
    ["r-2026-07-06-hold-ltd-3000", { done: false, by: "Admin", at: "2026-10-27T09:05:00.000Z" }],
    ["r-2026-06-01-gone-ltd-100", { done: true, by: "Admin", at: "2026-10-27T09:10:00.000Z" }],
  ]);

  it("joins ticks to rows", () => {
    const o = julyOut(ticks);
    expect(o.gaps[0]).toMatchObject({ ticked: true, tickedBy: "Admin", tickedAt: "2026-10-27T09:00:00.000Z", tickNote: "asked" });
    expect(o.gaps[1]).toMatchObject({ ticked: false, tickedBy: "", tickedAt: "", tickNote: "" });
    expect(o.gaps[2]).toMatchObject({ ticked: false, tickedBy: "", tickedAt: "", tickNote: "" });
  });

  it("counts a tick that matches no gap row as closed on the sheet", () => {
    expect(julyOut(ticks).closedTicks).toEqual(["r-2026-06-01-gone-ltd-100"]);
    expect(julyOut().closedTicks).toEqual([]);
  });

  it("never counts a tick on an item added on the checklist page as closed", () => {
    const withAdded = new Map(ticks);
    withAdded.set("x-cash-withdrawals", { done: true, by: "Admin", at: "2026-10-27T09:00:00.000Z" });
    expect(julyOut(withAdded).closedTicks).toEqual(["r-2026-06-01-gone-ltd-100"]);
  });

  it("carries a Missing Receipt Declaration mark, which is separate from the tick", () => {
    const marked = new Map<string, Tick>([
      ["r-2026-07-05-plan-ltd-2000", { done: false, by: "", at: "", declaration: true }],
      ["r-2026-07-06-hold-ltd-3000", { done: true, by: "Admin", at: "2026-10-27T09:05:00.000Z" }],
    ]);
    const o = julyOut(marked);
    expect(o.gaps[0]).toMatchObject({ ticked: false, declaration: true });
    expect(o.gaps[1]).toMatchObject({ ticked: true, declaration: false });
    expect(o.gaps[2]).toMatchObject({ ticked: false, declaration: false });
    expect(o.months[0]!.ticked).toBe(1);
  });

  it("leaves the old fields as they are with or without ticks", () => {
    const OLD = ["key", "month", "monthName", "row", "date", "vendor", "amount", "category", "details", "group", "kind", "status", "note", "plan"] as const;
    const old = (o: ReturnType<typeof julyOut>) => o.gaps.map((g) => OLD.map((k) => g[k]));
    expect(old(julyOut(ticks))).toEqual(old(julyOut()));
  });
});

describe("month state", () => {
  const stateOf = (cells: CellInfo[][], ticks?: ReadonlyMap<string, Tick>, p = planner, pl = plans) =>
    buildGapExport([{ title: JULY, cells }], p, pl, ticks).months[0]!;

  it("is done when nothing is missing", () => {
    const m = stateOf(grid(row("01.07.2026", "Chip Ltd", "€10.00", "", "", "", true), row("02.07.2026", "Free", "€1.00", "", "", "N/A")));
    expect(m).toMatchObject({ missing: 0, ticked: 0, state: "done" });
  });

  it("needs you when a missing row is neither ticked nor pending", () => {
    expect(stateOf(july).state).toBe("needs you");
  });

  it("is waiting when every missing row is ticked", () => {
    const cells = grid(row("05.07.2026", "A", "€1.00", "", "", ""), row("06.07.2026", "B", "€2.00", "", "", ""));
    const t = new Map<string, Tick>([
      ["r-2026-07-05-a-100", { done: true, by: "x", at: "y" }],
      ["r-2026-07-06-b-200", { done: true, by: "x", at: "y" }],
    ]);
    expect(stateOf(cells, t)).toMatchObject({ missing: 2, ticked: 2, state: "waiting" });
  });

  it("is waiting when the rest are Pending or On hold", () => {
    const cells = grid(row("05.07.2026", "A", "€1.00", "", "", ""), row("06.07.2026", "B", "€2.00", "", "", ""), row("07.07.2026", "C", "€3.00", "", "", ""));
    const p: PlannerGaps = { kinds: planner.kinds, groups: [{ id: "g", kind: "sub", title: "T", rows: [[7, 2], [7, 3]] }] };
    const pl = new Map<string, Plan>([["g", { rowNotes: { "7-2": "Pending", "7-3": "On hold: x" } }]]);
    const t = new Map<string, Tick>([["r-2026-07-07-c-300", { done: true, by: "x", at: "y" }]]);
    expect(stateOf(cells, t, p, pl)).toMatchObject({ missing: 3, ticked: 1, state: "waiting" });
    expect(stateOf(cells, undefined, p, pl).state).toBe("needs you");
  });

  it("does not count an unticked tick document", () => {
    const t = new Map<string, Tick>([["r-2026-07-05-plan-ltd-2000", { done: false, by: "x", at: "y" }]]);
    expect(julyOut(t).months[0]!.ticked).toBe(0);
  });
});

describe("the same month in two years (#403)", () => {
  const JANUARIES = [
    // Both missing rows ticked: waiting.
    { title: "(1) January 2026", cells: grid(row("05.01.2026", "A", "€1.00", "", "", ""), row("06.01.2026", "B", "€2.00", "", "", "")) },
    // One missing row ticked and one not: needs you.
    { title: "(1) January 2027", cells: grid(row("05.01.2027", "C", "€4.00", "", "", ""), row("06.01.2027", "D", "€8.00", "", "", "")) },
  ];
  const ticks = new Map<string, Tick>(
    ["r-2026-01-05-a-100", "r-2026-01-06-b-200", "r-2027-01-05-c-400"].map((id) => [id, { done: true, by: "x", at: "y" }]),
  );
  const NO_PLAN: PlannerGaps = { kinds: {}, groups: [] };
  const counts = (tabs: typeof JANUARIES, t = ticks) =>
    buildGapExport(tabs, NO_PLAN, new Map(), t).months.map((m) => [m.missing, m.missingAmount, m.ticked, m.state]);
  const [Y2026, Y2027] = [[2, 3, 2, "waiting"], [2, 12, 1, "needs you"]];

  it("counts each January's ticks and state from its own tab, in either tab order", () => {
    expect(counts(JANUARIES)).toEqual([Y2026, Y2027]);
    expect(counts([...JANUARIES].reverse())).toEqual([Y2027, Y2026]);
  });

  it("doesn't let an open row in one January hold back the other", () => {
    const only2027 = new Map(["r-2027-01-05-c-400", "r-2027-01-06-d-800"].map((id) => [id, { done: true, by: "x", at: "y" }]));
    expect(counts(JANUARIES, only2027)).toEqual([[2, 3, 0, "needs you"], [2, 12, 2, "waiting"]]);
  });
});

describe("checklist", () => {
  it("has one receipt item per gap row with the page's fields", () => {
    const c = buildChecklist(julyOut().gaps, "2026-10-27T10:00:00.000Z");
    expect(Object.keys(c)).toEqual(["generatedAt", "items"]);
    expect(c.generatedAt).toBe("2026-10-27T10:00:00.000Z");
    expect(c.items).toHaveLength(7);
    expect(c.items[0]).toEqual({
      id: "r-2026-07-05-plan-ltd-2000",
      kind: "receipt",
      month: 7,
      monthName: "July",
      row: 7,
      date: "05.07.2026",
      vendor: "Plan Ltd",
      amount: 20,
      category: "Software",
      status: "Planned",
      note: "",
    });
  });
});

describe("readTicks and runGapExport", () => {
  let logged: string[] = [];
  const files = () => ({
    readText: (p: string) => readFileSync(p, "utf8"),
    listDir: (d: string) => readdirSync(d),
    write: writeGapExport,
    log: (l: string) => void logged.push(l),
    now: () => new Date("2026-10-27T10:00:00.000Z"),
    sheets: {
      listTabs: async () => [{ title: JULY }, { title: "Cash" }] as never,
      readCells: async () => july,
    },
  });

  function setup() {
    logged = [];
    const base = mkdtempSync(join(tmpdir(), "gap-export-run-"));
    mkdirSync(join(base, "planner"));
    mkdirSync(join(base, "plans"));
    mkdirSync(join(base, "ticks"));
    writeFileSync(join(base, "planner", "gaps.json"), JSON.stringify(planner));
    writeFileSync(join(base, "plans", "g1.json"), JSON.stringify(plans.get("g1")));
    writeFileSync(join(base, "plans", "g2.json"), JSON.stringify(plans.get("g2")));
    writeFileSync(join(base, "ticks", "r-2026-07-05-plan-ltd-2000.json"), JSON.stringify({ done: true, by: "Admin", at: "2026-10-27T09:00:00.000Z", note: "asked" }));
    writeFileSync(join(base, "ticks", "r-2026-01-01-gone-100.json"), JSON.stringify({ done: true, by: "Admin", at: "2026-10-27T09:00:00.000Z" }));
    writeFileSync(join(base, "ticks", "readme.txt"), "not a tick");
    return base;
  }

  it("reads the tick documents by file name", () => {
    const base = setup();
    const t = readTicks(files(), join(base, "ticks"));
    expect([...t.keys()].sort()).toEqual(["r-2026-01-01-gone-100", "r-2026-07-05-plan-ltd-2000"]);
    expect(t.get("r-2026-07-05-plan-ltd-2000")).toEqual({ done: true, by: "Admin", at: "2026-10-27T09:00:00.000Z", note: "asked" });
  });

  it("keeps a Missing Receipt Declaration mark from a tick document", () => {
    const base = setup();
    writeFileSync(join(base, "ticks", "r-2026-07-06-hold-ltd-3000.json"), JSON.stringify({ done: false, by: "", at: "", declaration: true }));
    const t = readTicks(files(), join(base, "ticks"));
    expect(t.get("r-2026-07-06-hold-ltd-3000")).toEqual({ done: false, by: "", at: "", declaration: true });
  });

  it("writes gaps.json, months.json and checklist.json and prints the closed ticks", async () => {
    const base = setup();
    const outDir = join(base, "out", "new");
    const res = await runGapExport(files(), {
      gapsPath: join(base, "planner", "gaps.json"),
      plansDir: join(base, "plans"),
      outDir,
      ticksDir: join(base, "ticks"),
    });
    expect(res).toMatchObject({ gaps: 7, months: 1, closedTicks: 1 });
    const gaps = JSON.parse(readFileSync(join(outDir, "gaps.json"), "utf8"));
    expect(gaps[0]).toMatchObject({ itemId: "r-2026-07-05-plan-ltd-2000", ticked: true, tickedBy: "Admin", tickNote: "asked" });
    expect(Object.keys(gaps[0]).slice(0, 14)).toEqual(["key", "month", "monthName", "row", "date", "vendor", "amount", "category", "details", "group", "kind", "status", "note", "plan"]);
    const months = JSON.parse(readFileSync(join(outDir, "months.json"), "utf8"));
    expect(Object.keys(months[0]).slice(0, 7)).toEqual(["month", "monthName", "rows", "withReceipt", "noReceiptNeeded", "missing", "missingAmount"]);
    expect(months[0]).toMatchObject({ ticked: 1, state: "needs you" });
    const checklist = JSON.parse(readFileSync(join(outDir, "checklist.json"), "utf8"));
    expect(checklist.generatedAt).toBe("2026-10-27T10:00:00.000Z");
    expect(checklist.items).toHaveLength(7);
    expect(logged.join("\n")).toMatch(/1 tick.*closed on the sheet/);
  });

  it("works without --ticks: tick fields empty, nothing about closed ticks", async () => {
    const base = setup();
    const outDir = join(base, "out");
    await runGapExport(files(), { gapsPath: join(base, "planner", "gaps.json"), plansDir: join(base, "plans"), outDir });
    const gaps = JSON.parse(readFileSync(join(outDir, "gaps.json"), "utf8"));
    expect(gaps.every((g: { ticked: boolean }) => !g.ticked)).toBe(true);
    expect(logged.join("\n")).not.toMatch(/closed on the sheet/);
  });

  it.each([
    ["there is none", [], /^No import record, so a payment in/m],
    ["it can't be read", [{ title: "Import ledger" }], /^The import record can't be read, so a payment in/m],
  ])("says so when %s to tell the payments in by", async (_what, more, says) => {
    const base = setup();
    const p = files();
    p.sheets.listTabs = async () => [{ title: JULY }, ...more] as never;
    await runGapExport(p, { gapsPath: join(base, "planner", "gaps.json"), plansDir: join(base, "plans"), outDir: join(base, "out") });
    expect(logged.join("\n")).toMatch(says);
  });

  it("refuses the planner's folder before reading the sheet", async () => {
    const base = setup();
    const p = files();
    let read = false;
    p.sheets.listTabs = async () => {
      read = true;
      return [] as never;
    };
    await expect(runGapExport(p, { gapsPath: join(base, "planner", "gaps.json"), plansDir: join(base, "plans"), outDir: join(base, "planner") })).rejects.toThrow(/planner/);
    expect(read).toBe(false);
  });
});

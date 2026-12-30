// Properties of the needs-attention list (#466): whatever the month tabs, the Cash tab and the stored lines hold, the
// list and the months screen's counts agree, line by line and month by month. What each bank line should be is worked
// out here apart from the planner, from the drawn case. Made-up vendors, amounts and file IDs.

import { describe, expect, it } from "vitest";
import type { ItemView } from "../src/app/api";
import { type ItemReads, itemsView, readClosed, readItem } from "../src/app/server/item-answers";
import { inMonth, type Item, planItems } from "../src/app/server/items";
import { monthLines } from "../src/app/server/month-lines";
import { planMonthStatus } from "../src/app/server/month-status";
import type { SheetReads } from "../src/app/server/month-tabs";
import { cashNextStep, gapSentences } from "../src/app/server/month-words";
import { cell, headerRow } from "../src/sandbox/fakes/sheets";
import { addDays, type CalendarDate, compareDates, formatDate } from "../src/shared/dates";
import { bankLineSubjects } from "../src/shared/items/bank-lines";
import { formatKey, keyTextOf, type Subject } from "../src/shared/items/key";
import { KINDS } from "../src/shared/items/kinds";
import {
  ITEM_COLUMNS,
  type ItemColumn,
  type ItemLine,
  lineTexts,
  newLine,
  readLines,
  rowOf,
} from "../src/shared/items/line";
import { EURO_MONEY, formatMoney } from "../src/shared/money";
import type { CellInfo } from "../src/shared/sheet-cells";
import { monthTabTitle, parseMonthTab } from "../src/shared/tabs";
import { TEST_PROGRAM } from "./helpers/program";
import { forAll, type Gen } from "./helpers/property";

const RUNS = 250;
const CHIP = cell("Receipt", { chipUris: ["https://drive.google.com/file/d/demo-file-1/view"] });
/** Blank rows above every tab's lines, for the check on row numbers: each is then 7 and two digits, as no other text has. */
const BLANK_ROWS = 700;
const ROW_NUMBER = /(?<!\d)7\d\d(?!\d)/;

interface World {
  monthTabs: { title: string; cells: CellInfo[][] }[];
  cashTab: { title: string; cells: CellInfo[][] } | null;
  lines: ItemLine[];
  today: CalendarDate;
}

const date = (g: Gen, month: number): CalendarDate => ({ year: 2026, month, day: g.int(1, 28) });
/** Few dates and amounts, so equal lines are common. No amount or its cents looks like a row number. */
const dateText = (g: Gen, month: number): string =>
  g.bool(0.9) ? formatDate({ year: 2026, month, day: g.pick([3, 4, 25]) }) : g.pick(["soon", ""]);
const amountText = (g: Gen): string =>
  g.bool(0.9) ? `${g.bool(0.15) ? "plus " : ""}${formatMoney(g.pick([1250, 2490, 6135]))}` : g.pick(["", "about"]);

function drawBankLine(g: Gen, month: number): CellInfo[] {
  const category = g.pick(["Books", "Books", "", "Bank Fees", "CASH WITHDRAW"]);
  const receipt = g.pick([CHIP, CHIP, cell("N/A"), cell(""), cell("")]);
  const [when, amount] = [dateText(g, month), amountText(g)];
  return [cell(when), cell(`Vendor ${g.pick(["A", "B"])}`), cell(amount), cell(category), cell(""), receipt, cell("")];
}

function drawWorld(g: Gen): World {
  const months = [8, 9, 10, 11].filter(() => g.bool(0.6));
  const monthTabs = months.map((month) => ({
    title: monthTabTitle(2026, month),
    cells: [headerRow(), ...g.array(0, 6, (h) => drawBankLine(h, month))],
  }));
  const payments = g.array(0, 3, (h) =>
    [
      dateText(h, h.int(8, 12)),
      "Market",
      formatMoney(h.pick([500, 1250, 9900])),
      "",
      "CASH PAYMENT",
      "",
      h.pick(["", "Paper"]),
    ].map((t) => cell(t)),
  );
  const cashTab = g.bool(0.7) ? { title: "Cash 2026", cells: payments } : null;
  return { monthTabs, cashTab, lines: drawLines(g, monthTabs), today: date(g, g.int(9, 12)) };
}

function drawLines(g: Gen, monthTabs: World["monthTabs"]): ItemLine[] {
  const onSheet = monthTabs.flatMap((t) =>
    bankLineSubjects(t.title, t.cells, EURO_MONEY).flatMap((l) => l.subject ?? []),
  );
  const subject = (h: Gen, kind: number): Subject => {
    const types = KINDS.get(kind)!.subjects;
    switch (h.pick(types)) {
      case "row":
        // Most are on the sheet; one that isn't there stands for a line somebody changed.
        return onSheet.length > 0 && h.bool(0.85)
          ? h.pick(onSheet)
          : { type: "row", tab: monthTabTitle(2026, h.int(8, 12)), date: date(h, 9), cents: 4200, place: 1 };
      case "file":
        return { type: "file", fileId: `scan-${h.pick(["a", "b", "c", "d", "e"])}` };
      case "month":
        return { type: "month", year: 2026, month: h.int(8, 12) };
      case "permission":
        return { type: "permission", fileId: "folder-a", permissionId: h.pick(["anyoneWithLink", "person"]) };
    }
  };
  const texts = g.array(0, 10, (h): Partial<Record<ItemColumn, string>> => {
    const over = h.bool(0.3);
    const resolved = over ? { Resolved: `2026-11-0${h.int(1, 9)}T09:00:00+01:00` } : {};
    if (h.bool(0.1))
      return {
        Key: `13/file:${h.pick(["a", "b"])}`,
        Kind: "13",
        Month: h.pick(["2026-09", "2026-12", ""]),
        ...resolved,
      };
    const kind = h.pick([...KINDS.keys()]);
    const found = {
      key: {
        kind,
        subject: subject(h, kind),
        fingerprint: KINDS.get(kind)!.fingerprint ? h.pick(["abcdefg", "bcdefgh"]) : null,
      },
      month: h.bool(0.8) ? { year: 2026, month: h.int(7, 12) } : null,
      what: h.pick(["", "A receipt"]),
      where: "",
      waitFrom: h.bool() ? date(h, h.int(9, 11)) : null,
      holds: null,
    };
    const line = newLine(found, h.pick(["2026-10-05T09:00:00+02:00", "2026-11-02T09:00:00+01:00", "once"]));
    return { ...lineTexts({ ...line, label: h.pick(["", "Ask Someone"]) }), ...resolved };
  });
  const cells = [[...ITEM_COLUMNS], ...texts.map((t) => rowOf(t, ITEM_COLUMNS))];
  return readLines(cells.map((r) => r.map((t) => cell(t))));
}

/** Checks drawn cases, with blank rows put above the lines when asked: a failure's text leaves them out. */
function forWorlds(seed: number, check: (w: World) => void, { blankRows = 0, runs = RUNS } = {}): void {
  const blank = Array.from({ length: blankRows }, () => [] as CellInfo[]);
  forAll({ seed, runs }, drawWorld, ({ monthTabs, cashTab, ...rest }) =>
    check({
      ...rest,
      monthTabs: monthTabs.map(({ title, cells: [header, ...rows] }) => ({
        title,
        cells: [header!, ...blank, ...rows],
      })),
      cashTab: cashTab && { ...cashTab, cells: [...blank, ...cashTab.cells] },
    }),
  );
}

const listOf = (w: World, over: { month?: { year: number; month: number }; lines?: ItemLine[] } = {}) =>
  planItems({ ...w, cashTabs: cashTabsOf(w), program: TEST_PROGRAM, ...over });
const cashTabsOf = ({ cashTab }: World) => (cashTab === null ? [] : [cashTab]);
const statusOf = (w: World) =>
  planMonthStatus({
    monthTabs: w.monthTabs,
    cashTabs: cashTabsOf(w),
    waitForReceiptDays: TEST_PROGRAM.waitForReceiptDays,
    cashWithdrawalCategory: TEST_PROGRAM.cashWithdrawalCategory,
    today: w.today,
  });
const monthKeyOf = (m: { year: number; month: number }) => `${m.year}-${String(m.month).padStart(2, "0")}`;
const worst = (states: readonly string[]) =>
  states.includes("needs-you") ? "needs-you" : states.includes("waiting") ? "waiting" : "done";

/** Each key's newest known line, when that one is open: read off the tab here, not with the planner's reader. */
function openStored(w: World) {
  const newest = new Map<string, Extract<ItemLine, { known: true }>>();
  // In the order they were added, the ones that don't say when first, so the last one of a key is its newest.
  const when = (l: { added: string }): number => (l.added.startsWith("20") ? new Date(l.added).getTime() : 0);
  const inTime = w.lines.filter((l) => l.known).sort((a, b) => when(a) - when(b) || a.row - b.row);
  for (const l of inTime) newest.set(formatKey(l.key), l);
  return [...newest.values()].filter((l) => l.resolved === "" && KINDS.get(l.key.kind)!.source === "stored");
}

/**
 * The keys of the open receipts that are too old to hold a month open (#672), worked out here by hand. No drawn receipt
 * names a bank line or is on one, so only its age counts: from its wait's day when that is in its month, else the month's end.
 */
function tooOld(w: World): Set<string> {
  const old = openStored(w).filter(({ key, month, waitFrom }) => {
    if (key.subject.type !== "file" || key.kind > 6 || month === null) return false;
    const isInMonth = waitFrom !== null && monthKeyOf(waitFrom) === monthKeyOf(month);
    const lastDay = addDays({ year: month.year, month: month.month + 1, day: 1 }, -1);
    return compareDates(w.today, addDays(isInMonth ? waitFrom : lastDay, 60)) > 0;
  });
  return new Set(old.map((line) => formatKey(line.key)));
}

/** Every text in a value, with each ID read back into its key. */
function texts(value: unknown): string[] {
  if (typeof value === "string") return [value, keyTextOf(value) ?? ""];
  return typeof value === "object" && value !== null ? Object.values(value).flatMap(texts) : [];
}

describe("the list and the months screen", () => {
  it("agree in every month: the items on bank lines number its counts, and the month is its worst item but old receipts", () => {
    const seen = { needsYou: 0, waiting: 0, reopened: 0, moved: 0, old: 0 };
    forWorlds(466, (w) => {
      const list = listOf(w);
      const { status, open } = list;
      const { months } = itemsView(list, { missing: null, unread: false });
      const bare = statusOf(w);
      const old = tooOld(w);
      const isOld = (item: Item) => item.id !== null && old.has(keyTextOf(item.id)!);
      for (const [i, month] of status.months.entries()) {
        const here = open.filter((item) => item.month?.key === monthKeyOf(month));
        const onLines = (state: Item["state"]) => here.filter((item) => item.line !== null && item.state === state);
        expect(onLines("needs-you")).toHaveLength(month.counts.needsYou);
        expect(onLines("waiting")).toHaveLength(month.counts.waiting);
        // Each unfinished bank line once, and no finished one.
        const positions = here.flatMap((item) => item.line?.position ?? []).sort((a, b) => a - b);
        expect(positions).toEqual(month.lines.flatMap((l, at) => (l.state === "done" ? [] : [at + 1])));
        expect(month.counts.done + month.counts.waiting + month.counts.needsYou).toBe(month.counts.bankLines);
        const holding = here.filter((item) => !isOld(item));
        expect(month.state).toBe(worst(holding.map((item) => item.state)));
        // What the month's page and the list of months go by says the same.
        const { needsYou, waiting, apart } = months[i]!;
        expect(needsYou > 0 ? "needs-you" : waiting > 0 ? "waiting" : "done").toBe(month.state);
        expect(apart).toEqual(here.filter(isOld).map((item) => item.id));
        seen.old += apart.length;

        seen.needsYou += month.counts.needsYou;
        seen.waiting += month.counts.waiting;
        seen.reopened += bare.months[i]!.counts.done - month.counts.done;
        if (month.state !== bare.months[i]!.state) seen.moved++;
      }
    });
    // The cases reach what they are for.
    expect(Object.entries(seen).filter(([, n]) => n < 40)).toEqual([]);
  });

  it("give each bank line the worse of its own state and its stored items', worked out here by hand", () => {
    forWorlds(467, (w) => {
      const { status } = listOf(w);
      const bare = statusOf(w);
      const stored = openStored(w);
      for (const [i, month] of status.months.entries()) {
        const subjects = bankLineSubjects(month.tab, w.monthTabs.find((t) => t.title === month.tab)!.cells, EURO_MONEY);
        for (const [at, line] of month.lines.entries()) {
          const { subject } = subjects[at]!;
          // Every stored kind that can be on a bank line needs the admin at once.
          const on = stored.some(
            ({ key: { subject: s } }) =>
              subject !== null &&
              s.type === "row" &&
              s.tab === subject.tab &&
              s.place === subject.place &&
              s.cents === subject.cents &&
              compareDates(s.date, subject.date) === 0,
          );
          expect(line.state).toBe(on ? "needs-you" : bare.months[i]!.lines[at]!.state);
        }
      }
    });
  });

  it("are today's months screen when nothing is stored, with its own sentences on the cash and what to do about it", () => {
    forWorlds(468, (w) => {
      const { status, open } = listOf(w, { lines: [] });
      expect(status).toEqual(statusOf(w));
      const notes = status.months.flatMap((m) =>
        m.gaps.flatMap((gap) => [...gapSentences(TEST_PROGRAM, m, gap), cashNextStep(gap, w.today) ?? []].flat()),
      );
      expect(
        open
          .filter((item) => item.cash !== null)
          .flatMap((item) => item.says)
          .sort(),
      ).toEqual(notes.sort());
    });
  });
});

describe("the list", () => {
  it("has every open stored item once, on its bank line or by itself, and times it by its kind's wait", () => {
    forWorlds(469, (w) => {
      const { open } = listOf(w);
      const ids = open
        .flatMap((item) => [item.id, ...item.also.map((a) => a.id)])
        .flatMap((id) => (id === null ? [] : [keyTextOf(id)!]));
      expect(new Set(ids).size).toBe(ids.length);
      for (const line of openStored(w)) {
        const key = formatKey(line.key);
        expect(ids).toContain(key);
        const alone = open.find((item) => item.line === null && item.id !== null && keyTextOf(item.id) === key);
        if (alone === undefined) continue;
        const { wait } = KINDS.get(line.key.kind)!;
        const added = /^2026-(\d\d)-(\d\d)T/.exec(line.added);
        const from = line.waitFrom ?? (added ? { year: 2026, month: Number(added[1]), day: Number(added[2]) } : null);
        const waits =
          wait !== null && from !== null && compareDates(w.today, addDays(from, TEST_PROGRAM[wait.days])) < 0;
        expect(alone.state).toBe(waits ? "waiting" : "needs-you");
      }
    });
  });

  it("puts every item of a month with a tab, or before one, on a month the screen has", () => {
    forWorlds(470, (w) => {
      const { open, closed, status } = listOf(w);
      const months = status.months.map(monthKeyOf);
      for (const item of [...open, ...closed]) {
        if (item.month !== null) expect(months).toContain(item.month.key);
        if (KINDS.get(item.kind ?? 0)?.subjects.includes("permission")) expect(item.month).toBeNull();
      }
    });
  });

  it("splits by month with nothing lost: each month's own list and count, and those in no month", () => {
    forWorlds(471, (w) => {
      const all = listOf(w);
      const months = all.status.months;
      const each = months.map((m) => listOf(w, { month: { year: m.year, month: m.month } }));
      const none = all.open.filter((item) => item.month === null);
      expect(each.reduce((n, p) => n + p.open.length, none.length)).toBe(all.open.length);
      const needing = none.filter((item) => item.state === "needs-you").length;
      expect(each.reduce((n, p) => n + p.needsYou, needing)).toBe(all.needsYou);
      expect(all.needsYou + all.waiting).toBe(all.open.length);
      for (const [i, p] of each.entries())
        expect(p.open).toEqual(all.open.filter((item) => item.month?.key === monthKeyOf(months[i]!)));
    });
  });

  it("needs the admin first and waits last, whatever the order of the lines on the tab", () => {
    forWorlds(472, (w) => {
      const { open } = listOf(w);
      const isLink = (item: Item) => item.id !== null && keyTextOf(item.id)!.includes("|anyoneWithLink");
      const rank = open.map((item) => (isLink(item) ? 0 : item.state === "needs-you" ? 1 : 2));
      expect(rank).toEqual([...rank].sort((a, b) => a - b));
      for (const group of [1, 2]) {
        const kinds = open.filter((_, i) => rank[i] === group).map((item) => item.kind ?? 99);
        expect(kinds).toEqual([...kinds].sort((a, b) => a - b));
      }
    });
  });

  it("never lists as closed what is open, nor one item twice", () => {
    forWorlds(473, (w) => {
      const { open, closed } = listOf(w);
      const ids = closed.flatMap((c) => c.id ?? []);
      expect(new Set(ids).size).toBe(ids.length);
      const openIds = open.flatMap((item) => [item.id, ...item.also.map((a) => a.id)]);
      expect(ids.filter((id) => openIds.includes(id))).toEqual([]);
    });
  });

  it("has no text with a row number, in an ID neither", () => {
    let checked = 0;
    const check = (w: World): void => {
      const { open, closed, status } = listOf(w);
      // The rows really are the ones looked for.
      for (const line of status.months.flatMap((m) => m.lines)) expect(String(line.row)).toMatch(ROW_NUMBER);
      const all = texts([open, closed]);
      checked += all.length;
      expect(all.filter((t) => ROW_NUMBER.test(t))).toEqual([]);
    };
    forWorlds(474, check, { blankRows: BLANK_ROWS, runs: 80 });
    expect(checked).toBeGreaterThan(2_000);
  });

  it("names a month tab's line by a tab the case has", () => {
    forWorlds(475, (w) => {
      for (const { line } of listOf(w).open) if (line !== null) expect(parseMonthTab(line.tab)).not.toBeNull();
    });
  });
});

describe("a month's bank lines", () => {
  it("are worded as the list has them, and add up to the month's counts", () => {
    const seen = { done: 0, waiting: 0, "needs-you": 0 };
    forWorlds(478, (w) => {
      const whole = listOf(w);
      for (const month of whole.status.months) {
        const lines = monthLines(whole, month, TEST_PROGRAM);

        expect(lines.map((l) => l.state)).toEqual(month.lines.map((l) => l.state));
        const inState = (state: string) => lines.filter((l) => l.state === state).length;
        const { bankLines, done, waiting, needsYou } = month.counts;
        expect([lines.length, inState("done"), inState("waiting"), inState("needs-you")]).toEqual([
          bankLines,
          done,
          waiting,
          needsYou,
        ]);
        for (const { state } of lines) seen[state]++;
        // An unfinished line is worded as its item on the list is.
        for (const { line, month: on } of whole.open) {
          if (line === null || on?.key !== monthKeyOf(month)) continue;
          const { tab, date: when, vendor, amount, key, category, position } = line;
          expect(lines[position - 1]).toMatchObject({ tab, date: when, vendor, amount, key, category });
        }
        // A key names one line.
        const keys = lines.flatMap((l) => l.key ?? []);
        expect(new Set(keys).size).toBe(keys.length);
      }
    });
    // The cases reach what they are for.
    expect(Object.entries(seen).filter(([, n]) => n < 40)).toEqual([]);
  });
});

// The reads that leave tabs out: what they answer must be what a read of everything says.
describe("a read of only the tabs an item needs", () => {
  /** The drawn cases as the reads meet them, with the Cash tab under the name they look for, and the tabs they read. */
  function readable(seed: number) {
    const worlds: World[] = [];
    forWorlds(seed, (w) => void worlds.push(w));
    return worlds.map((w) => {
      const cashTab = w.cashTab && { ...w.cashTab, title: "Cash" };
      const tabs = [...w.monthTabs, ...(cashTab ? [cashTab] : [])];
      const read: string[] = [];
      const sheets: SheetReads = {
        listTabs: async () =>
          tabs.map(({ title }, index) => ({ sheetId: index, title, index, rowCount: 0, columnCount: 0 })),
        readTabs: async (titles) => {
          read.push(...titles);
          return titles.map((title) => ({ title, cells: tabs.find((t) => t.title === title)!.cells }));
        },
      };
      const { year, month, day } = w.today;
      const reads: ItemReads = {
        sheets: async () => sheets,
        stored: async () => ({ lines: w.lines, missing: null, unread: false }),
        now: new Date(year, month - 1, day, 12),
        program: TEST_PROGRAM,
      };
      return { whole: listOf({ ...w, cashTab }), reads, read, tabs };
    });
  }

  it("gives each open or closed item as the whole list has it, whatever else is on the sheet", async () => {
    let [items, spared] = [0, 0];
    for (const { whole, reads, read, tabs } of readable(476)) {
      const { open } = itemsView(whole, { missing: null, unread: false });
      for (const item of [...open, ...whole.closed]) {
        if (item.id === null) continue;
        read.length = 0;
        expect((await readItem(reads, item.id, []))!.item).toEqual(item);
        items++;
        spared += tabs.length - read.length;
        for (const other of "also" in item ? item.also : []) {
          if (other.id === null) continue;
          const own = (await readItem(reads, other.id, []))!.item as ItemView;
          expect(own).toMatchObject({ id: other.id, kindName: other.kindName, state: "also" in item && item.state });
          expect([own.line, own.month, own.what]).toEqual(["line" in item && item.line, item.month, item.what]);
        }
      }
    }
    expect(items).toBeGreaterThan(1_000);
    expect(spared).toBeGreaterThan(1_000);
  });

  it("gives each month's closed items as the whole list has them", async () => {
    let closed = 0;
    for (const { whole, reads } of readable(477)) {
      for (const month of [8, 9, 10, 11, 12]) {
        const answer = await readClosed(reads, { year: 2026, month });
        expect(answer.closed).toEqual(inMonth(whole, { year: 2026, month }).closed);
        closed += answer.closed.length;
      }
    }
    expect(closed).toBeGreaterThan(100);
  });
});

// What a month's page decides: where each item goes, what is a gap, what waits, what a picked receipt marks, how much is
// left and what is folded. Pure, on Node. Made-up data only.

import { describe, expect, it } from "vitest";
import type { ItemView, MonthsView } from "../src/app/api";
import {
  monthPage,
  type MonthPageView,
  pageAtFirst,
  pageReducer,
  type PageState,
  type RowView,
  showLine,
} from "../src/app/web/month-view";
import { bankLine, cash, cashOf, item, octoberView, onLine } from "./helpers/month-items";
import { forAll } from "./helpers/property";

function page(view: MonthsView, state: Partial<PageState> = {}): MonthPageView {
  const shown = monthPage(view, "2026-10", { ...pageAtFirst, ...state });
  if ("noTab" in shown) throw new Error(shown.noTab);
  return shown;
}
const names = (rows: readonly { name: string }[]) => rows.map((r) => r.name);
const cells = (row: RowView) => [
  row.category?.kind,
  row.category?.text,
  ...row.receipt.flatMap((c) => [c.kind, c.text]),
];

const books = bankLine({ vendor: "Example Books", state: "needs-you", receipt: { kind: "none" } });
const kiosk = bankLine({ vendor: "Example Kiosk", state: "needs-you", category: "" });
const cafe = bankLine({ vendor: "Example Cafe", state: "waiting", receipt: { kind: "none" } });
const bakery = bankLine({ vendor: "Example Bakery" });
const LINES = [books, kiosk, cafe, bakery];
const WAITS = "Needs you from 17.11.2026";

const missing = onLine(1, books);
const noCategory = onLine(2, kiosk, { kind: 7, kindName: "No Category" }, { missingReceipt: false, noCategory: true });
const waiting = onLine(3, cafe, { state: "waiting", waits: WAITS }, { receiptWaits: WAITS });
const named = (as: "choice" | "copy", id: string, ...keys: string[]): ItemView =>
  item({ id, what: `Receipt ${id}`, names: { as, lines: keys.map((key) => ({ key, what: `what ${key}` })) } });
const naming = (id: string, ...keys: string[]) => named("choice", id, ...keys);

describe("where each item goes", () => {
  it("is its bank line, the month's cash, a loose receipt, or the last group", () => {
    const gone = item({ id: "gone", about: "row", what: "A line that is gone" });
    const sharing = item({ id: "sharing", about: "permission", what: "A shared folder" });
    const unknown = item({ id: null, kind: null, kindName: "", about: null, what: "This item can't be read." });
    const open = [missing, noCategory, waiting, cash(), naming("one"), gone, sharing, unknown];

    const shown = page(octoberView({ lines: LINES, open }));

    expect(names(shown.gaps)).toEqual(["Example Books", "Example Kiosk", "Cash, October 2026"]);
    expect(shown.folds.map((f) => [f.fold, names(f.rows)])).toEqual([
      ["waiting", ["Example Cafe"]],
      ["finished", ["Example Bakery"]],
    ]);
    expect(names(shown.loose)).toEqual(["Receipt one"]);
    expect(names(shown.others)).toEqual(["A line that is gone", "A shared folder", "This item can't be read."]);
  });

  it("is its own line when two tabs read as the month: the page has the lines of both", () => {
    const tab = "(010) October 2026";
    const [open, done] = [
      { ...books, tab, vendor: "Another tab", key: "row:other-1" },
      { ...bakery, tab, vendor: "Another bakery", key: "row:other-2" },
    ];
    const other = onLine(1, open, { id: "other" });
    const first = octoberView({
      lines: LINES,
      open: [missing, noCategory, waiting, other, naming("one", "row:other-1")],
    });
    const second = { ...first.months[0]!, tab, lines: [open, done], bankLines: 2, done: 1, waiting: 0, needsYou: 1 };

    const shown = page({ ...first, months: [...first.months, second] }, { picked: "one" });

    expect(names(shown.gaps)).toEqual(["Example Books", "Example Kiosk", "Another tab"]);
    expect(names(shown.folds.find((f) => f.fold === "finished")!.rows)).toEqual(["Example Bakery", "Another bakery"]);
    expect(shown.gaps.map((r) => r.marked)).toEqual([false, false, true]);
    expect(shown.others).toEqual([]);
    expect(shown.finish).toMatchObject({ lines: "2 of 6 bank lines are finished.", donePercent: 33 });
  });

  it("is one place each, whatever the month holds, and never another month's page", () => {
    let seen = 0;
    forAll(
      { seed: 544, runs: 200 },
      (g) => {
        const lines = g.array(0, 6, (h) => {
          const state = h.pick(["done", "waiting", "needs-you"] as const);
          return { state, vendor: `Vendor ${h.int(1, 99)}` };
        });
        const others = g.array(0, 6, (h) => ({
          sort: h.pick(["file", "cash", "permission", "unknown", "elsewhere"] as const),
          state: h.pick(["waiting", "needs-you"] as const),
        }));
        return { lines, others };
      },
      ({ lines, others }) => {
        const bank = lines.map((l, i) => bankLine({ ...l, key: `row:${i}` }));
        const open = [
          ...bank.flatMap((l, i) =>
            l.state === "done" ? [] : [onLine(i + 1, l, { id: `line-item-${i}`, state: l.state })],
          ),
          ...others.map(({ sort, state }, i) => {
            const id = `${sort}-${i}`;
            if (sort === "cash") return cash({ id, state });
            if (sort === "elsewhere") return item({ id, month: null });
            return item({ id, state, about: sort === "unknown" ? null : sort });
          }),
        ];
        const shown = page(octoberView({ lines: bank, open }));

        const rows = [...shown.gaps, ...shown.folds.flatMap((f) => f.rows)];
        const ids = [...rows, ...shown.loose, ...shown.others].flatMap((x) => x.id ?? []).sort();
        const own = open.filter((i) => i.month !== null).map((i) => i.id);
        expect(ids).toEqual(own.sort());
        expect(rows.flatMap((r) => r.lineKey ?? []).sort()).toEqual(bank.map((l) => l.key!).sort());
        // Nothing that needs the admin is folded away.
        for (const fold of shown.folds)
          for (const row of fold.rows) expect(open.find((i) => i.id === row.id)?.state).not.toBe("needs-you");
        seen += ids.length;
      },
    );
    expect(seen).toBeGreaterThan(500);
  });
});

describe("a bank line", () => {
  it("has a gap in the column of what is missing, and says the rest as it is", () => {
    const { gaps } = page(octoberView({ lines: LINES, open: [missing, noCategory] }));

    expect(gaps.map(cells)).toEqual([
      ["words", "Books", "gap", "No receipt"],
      ["gap", "No Category", "words", "Filed"],
    ]);
  });

  it.each([
    [{ kind: "file", fileId: "f" }, "Filed"],
    [{ kind: "other" }, "Not a Drive file"],
    [{ kind: "not-needed" }, "Not needed"],
  ] as const)("that is finished says what its receipt is: %o", (receipt, words) => {
    const { folds } = page(octoberView({ lines: [bankLine({ vendor: "Example Bakery", receipt })] }));

    expect(folds[0]!.rows[0]).toMatchObject({ receipt: [{ kind: "words", text: words }], id: null, opened: null });
  });

  it("opens where it is, a finished one with no item too, and stays there until it is closed", () => {
    const at = (view: MonthsView, state: PageState) => {
      const { gaps, folds, finish } = page(view, state);
      const open = [{ fold: "gaps", rows: gaps }, ...folds].flatMap(({ fold, rows }) =>
        rows.flatMap((r) => (r.open ? [`${r.name} in ${fold}`] : [])),
      );
      return [open, finish.lines];
    };
    const view = octoberView({ lines: LINES, open: [missing, noCategory, waiting] });
    const kioskOpen = pageReducer(pageAtFirst, { type: "line", key: kiosk.key!, in: null });
    expect(at(view, kioskOpen)).toEqual([["Example Kiosk in gaps"], "1 of 4 bank lines is finished."]);

    // Its Category is set, so its item is gone and it is counted as finished.
    const saved = octoberView({
      lines: [books, { ...kiosk, state: "done", category: "Travel" }, cafe, bakery],
      open: [missing, waiting],
    });
    expect(at(saved, kioskOpen)).toEqual([["Example Kiosk in gaps"], "2 of 4 bank lines are finished."]);
    const next = pageReducer(kioskOpen, { type: "line", key: books.key!, in: null });
    expect(at(saved, next)[0]).toEqual(["Example Books in gaps"]);
    expect(names(page(saved, next).folds.at(-1)!.rows)).toEqual(["Example Kiosk", "Example Bakery"]);

    // The same the other way: a finished line whose Category is cleared.
    const finished = { ...pageAtFirst, folds: { waiting: false, finished: true } };
    const bakeryOpen = pageReducer(finished, { type: "line", key: bakery.key!, in: "finished" });
    const cleared = { ...bakery, state: "needs-you" as const, category: "" };
    const item = onLine(4, cleared, { kind: 7, kindName: "No Category" }, { missingReceipt: false, noCategory: true });
    const after = octoberView({ lines: [books, kiosk, cafe, cleared], open: [missing, noCategory, waiting, item] });
    expect(at(view, bakeryOpen)[0]).toEqual(["Example Bakery in finished"]);
    expect(at(after, bakeryOpen)[0]).toEqual(["Example Bakery in finished"]);
  });

  it("is found by its key, and opened with the fold it is in", () => {
    const shown = page(octoberView({ lines: LINES, open: [missing, noCategory, waiting] }));
    const open = (key: string) => {
      const action = showLine(shown, key);
      return action && pageReducer(pageAtFirst, action);
    };
    expect(open(bakery.key!)).toMatchObject({ line: bakery.key, lineIn: "finished", folds: { finished: true } });
    expect(open(books.key!)).toMatchObject({ line: books.key, lineIn: null, folds: pageAtFirst.folds });
    expect(open("row:gone")).toBeNull();
  });

  it("whose date or amount can't be read says why its Category can't be set", () => {
    const { rows } = page(octoberView({ lines: [bankLine({ vendor: "Example Bakery", key: null })] })).folds[0]!;
    expect(rows[0]).toMatchObject({
      lineKey: null,
      notSet: expect.stringMatching(/^Its date or its amount can't.* Ask support to correct it first\.$/),
    });
  });

  it("that waits has no gap, and says when it needs the admin", () => {
    const shown = page(octoberView({ lines: LINES, open: [waiting], month: { firstWait: "17.11.2026" } }));

    expect(shown.folds[0]).toMatchObject({
      label: "1 Line Waiting",
      note: "It needs you from 17.11.2026.",
      open: false,
    });
    expect(cells(shown.folds[0]!.rows[0]!)).toEqual(["words", "Books", "words", WAITS]);
  });

  it("that needs the admin for something else shows a receipt that may still come as waiting, not as a gap", () => {
    const line = { ...books, category: "" };
    const both = onLine(1, line, {}, { receiptWaits: WAITS, noCategory: true });

    const { gaps } = page(octoberView({ lines: [line], open: [both] }));

    expect(cells(gaps[0]!)).toEqual(["gap", "No Category", "words", WAITS]);
  });

  it("names what is open on it when no column shows it, and when that waits", () => {
    const line = { ...bakery, state: "needs-you" as const };
    const proposal = { kind: 9, kindName: "Recheck Proposal", also: [{ id: null, kind: 7, kindName: "No Category" }] };
    const on = { missingReceipt: false, noCategory: true };
    const later = { ...proposal, state: "waiting" as const, waits: WAITS };

    const now = page(octoberView({ lines: [line], open: [onLine(1, line, proposal, on)] }));
    const then = page(octoberView({ lines: [cafe], open: [onLine(1, cafe, later, on)] }));

    expect(now.gaps[0]!.notes).toEqual(["Recheck Proposal"]);
    expect(then.folds[0]!.rows[0]!.notes).toEqual(["Recheck Proposal", WAITS]);
  });

  it("opens to what is wrong, its label and what else is open on it, one line at a time", () => {
    const also = [{ id: null, kind: 7, kindName: "No Category" }];
    const labelled = onLine(1, books, {
      label: "Ask Someone",
      also,
      says: ["It has no receipt yet.", "It has no Category."],
    });
    const view = octoberView({ lines: LINES, open: [labelled, noCategory] });

    const [first, second] = page(view, { line: books.key }).gaps;

    expect(first!.opened).toEqual({
      says: ["It has no receipt yet.", "It has no Category."],
      facts: [
        { term: "Label", texts: ["Ask Someone"] },
        { term: "Also on This Bank Line", texts: ["No Category"] },
      ],
    });
    expect(second!.opened).toBeNull();
    expect(page(view, { line: kiosk.key }).gaps[1]!.opened!.facts).toEqual([{ term: "Label", texts: ["None"] }]);
  });

  it("can be ticked for a form while it has no receipt, but not while its Amazon invoices wait to be checked", () => {
    const check = { kind: 8, kindName: "Amazon Invoices to Check" };
    const amazon = (vendor: string) => bankLine({ vendor, state: "needs-you", receipt: { kind: "none" } });
    const [first, second, unnamed] = [amazon("First"), amazon("Second"), { ...amazon("Unnamed"), key: null }];
    const view = octoberView({
      lines: [...LINES, first, second, unnamed],
      open: [
        ...[missing, noCategory, waiting],
        onLine(5, first, check),
        onLine(6, second, { also: [{ id: "check", ...check }] }),
        onLine(7, unnamed, { id: null }),
      ],
    });
    const { gaps, folds } = page(view);
    const rows = [...gaps, ...folds.flatMap((f) => f.rows)];
    expect(names(rows.filter((r) => r.tick))).toEqual(["Example Books", "Example Cafe"]);
    // The question on the opened line is asked all the same.
    expect(names(rows.filter((r) => r.noReceipt))).toEqual(["Example Books", "First", "Second", "Example Cafe"]);
  });

  it("with no vendor can still be opened by a name", () => {
    const line = { ...books, vendor: "" };
    expect(page(octoberView({ lines: [line], open: [onLine(1, line)] })).gaps[0]!.name).toBe("No vendor");
  });
});

describe("the month's cash", () => {
  it("has what it is made of once it is open, and the receipts that wait for all months", () => {
    const parts = cashOf({ amount: "€37.60", together: { withdrawn: "€80.00", used: "€42.40", left: "€37.60" } });
    const receipts = [{ scan: "scan-kiosk", what: "Example Kiosk, 12.11.2026, €8.40" }];
    const view = octoberView({ lines: [books], open: [missing, cash({ cash: parts })], cash: { receipts } });
    const [line, row] = page(view, { line: "october-cash" }).gaps;
    expect(row!.cash).toEqual({ parts, receipts });
    expect(row!.opened).toEqual({ says: ["Cash unaccounted: €37.60."], facts: [{ term: "Label", texts: ["None"] }] });
    expect(line!.cash).toBeNull();
  });

  it("is a line of its own with a gap, and with none while it waits", () => {
    const now = page(octoberView({ open: [cash()] }));
    const later = page(octoberView({ open: [cash({ state: "waiting", waits: WAITS })] }));

    expect(now.gaps[0]).toMatchObject({
      amount: "€37.60",
      category: null,
      receipt: [{ kind: "gap", text: "Unaccounted" }],
    });
    expect(later.gaps).toEqual([]);
    expect(later.folds[0]!.rows[0]!.receipt).toEqual([{ kind: "words", text: WAITS }]);
  });
});

describe("a picked receipt", () => {
  const fits = { kind: "fits", text: "May be for this line" };
  const view = octoberView({
    lines: LINES,
    open: [
      missing,
      noCategory,
      waiting,
      naming("two", books.key!, bakery.key!),
      naming("far", "row:november"),
      naming("none"),
    ],
  });

  it("marks the lines it names in words, in the gap's place or under what the cell holds", () => {
    const shown = page(view, { picked: "two" });
    const [first, second] = shown.gaps;
    const finished = shown.folds.find((f) => f.fold === "finished")!.rows[0]!;

    expect([first!.marked, first!.receipt]).toEqual([true, [fits]]);
    // Filled since the receipt was read, so it isn't a place for it any more.
    const filled = { kind: "fits", text: "This line has a receipt already" };
    expect([finished.marked, finished.receipt]).toEqual([true, [{ kind: "words", text: "Filed" }, filled]]);
    expect(second!.marked).toBe(false);
    expect(shown.marks).toBe(
      "2 bank lines are marked. This receipt may be for one of them: Example Books, 03.10.2026, €24.90; Example Bakery, 03.10.2026, €24.90.",
    );
    expect(
      page(octoberView({ lines: LINES, open: [missing, naming("one", books.key!)] }), { picked: "one" }).marks,
    ).toBe("1 bank line is marked. This receipt may be for it: Example Books, 03.10.2026, €24.90.");
  });

  it("that may be a copy is never said to be for the line: its receipt is there", () => {
    const copies = octoberView({
      lines: [bakery, { ...kiosk, state: "done" }],
      open: [named("copy", "copy", bakery.key!), named("copy", "copies", bakery.key!, kiosk.key!)],
    });

    const shown = page(copies, { picked: "copy" });

    expect(shown.folds[0]!.rows[0]!.receipt).toEqual([
      { kind: "words", text: "Filed" },
      { kind: "fits", text: "May be a copy of this receipt" },
    ]);
    expect(shown.loose[0]!.facts[0]).toEqual({
      term: "Receipt Filed On",
      texts: ["Example Bakery, 03.10.2026, €24.90"],
    });
    expect(shown.marks).toBe(
      "1 bank line is marked. This may be a copy of its receipt: Example Bakery, 03.10.2026, €24.90.",
    );
    expect(page(copies, { picked: "copies" }).marks).toMatch(
      /^2 bank lines are marked\. This may be a copy of the receipt on one of them: /,
    );
    expect(JSON.stringify([shown, page(copies)])).not.toMatch(/may be for/i);
  });

  it("alone is announced: an item of another sort marks no line and says nothing of one", () => {
    const sharing = item({ id: "sharing", about: "permission" });
    expect(page(octoberView({ lines: LINES, open: [missing, sharing] }), { picked: "sharing" }).marks).toBe("");
  });

  it("names its lines in words itself, one that is on no line of the page too", () => {
    const factsOf = (picked: string) => page(view, { picked }).loose.find((s) => s.open)!.facts[0];

    expect(factsOf("two")).toEqual({
      term: "May Be For",
      texts: ["Example Books, 03.10.2026, €24.90", "Example Bakery, 03.10.2026, €24.90"],
    });
    expect(factsOf("far")).toEqual({ term: "May Be For", texts: ["what row:november"] });
  });

  it("marks none when it names none, or is no longer open", () => {
    for (const picked of ["none", "far", "gone-since"]) {
      const shown = page(view, { picked });
      expect([...shown.gaps, ...shown.folds.flatMap((f) => f.rows)].filter((r) => r.marked)).toEqual([]);
    }
    expect(page(view, { picked: "none" }).marks).toBe("No bank line on this page is marked.");
    expect([page(view).marks, page(view, { picked: "gone-since" }).marks]).toEqual(["", ""]);
  });

  it("says which folds hold its lines, so that picking it opens them", () => {
    expect(page(view).loose.map((s) => s.folds)).toEqual([["finished"], [], []]);
  });
});

describe("how much is left", () => {
  const finish = (view: MonthsView) => {
    const { big, rest, lines, done } = page(view).finish;
    return [big, rest, lines, done];
  };

  it("counts what needs the admin, and what waits beside it", () => {
    expect(finish(octoberView({ lines: LINES, open: [missing, noCategory, waiting, naming("one")] }))).toEqual([
      "3 items left",
      "before October 2026 is done, and 1 that waits.",
      "1 of 4 bank lines is finished.",
      false,
    ]);
    expect(finish(octoberView({ lines: [bakery], open: [naming("one")] }))).toEqual([
      "1 item left",
      "before October 2026 is done.",
      "The one bank line is finished.",
      false,
    ]);
  });

  it("says in words that no bank line is finished", () => {
    expect(finish(octoberView({ lines: [books, kiosk], open: [missing, noCategory] }))[2]).toBe(
      "None of the 2 bank lines is finished yet.",
    );
  });

  it("isn't done while something waits", () => {
    expect(finish(octoberView({ lines: [cafe], open: [onLine(1, cafe, { state: "waiting", waits: WAITS })] }))).toEqual(
      ["1 item waiting", "Nothing in October 2026 needs you yet.", "The one bank line isn't finished yet.", false],
    );
  });

  it("is nothing once the month is done, one with no bank lines too", () => {
    const done = ["Done", "Nothing is left in October 2026."];
    expect(finish(octoberView({ lines: [bakery, bakery] }))).toEqual([...done, "All 2 bank lines are finished.", true]);
    expect(finish(octoberView())).toEqual([...done, null, true]);
  });

  it("is done with old receipts that don't count, and says so once nothing else is left", () => {
    const old = [naming("one"), { ...naming("two"), id: "two" }];
    const month = (n: number, needsYou = 0) => ({
      months: [{ month: "2026-10", needsYou, waiting: 0, apart: old.slice(0, n).map((i) => i.id!) }],
    });
    expect(finish(octoberView({ lines: [bakery], open: old, items: month(2) }))).toEqual([
      "Done",
      "2 older receipts have no bank line. They stay in Receipts, and don't hold October 2026 open.",
      "The one bank line is finished.",
      true,
    ]);
    expect(finish(octoberView({ open: old, items: month(1, 1) }))[0]).toBe("1 item left");
  });

  it("isn't known, and the month not done, when the items that runs added couldn't be read", () => {
    const items = { missing: "The Needs attention tab can't be read.", unread: true };
    const unread = "October 2026 may have items that couldn't be read.";
    const view = octoberView({ lines: [bakery], items });

    expect(finish(view)).toEqual(["Not known", unread, "The one bank line is finished.", false]);
    expect(page(view).missing).toBe(items.missing);
    const open = [onLine(1, cafe, { state: "waiting", waits: WAITS })];
    expect(finish(octoberView({ lines: [cafe], open, items })).slice(0, 2)).toEqual(["1 item waiting", unread]);
  });

  it("is still done when there is no tab for runs to add items to", () => {
    const items = { missing: "The tool spreadsheet isn't set up.", unread: false };
    expect(page(octoberView({ lines: [bakery], items }))).toMatchObject({
      finish: { done: true },
      missing: items.missing,
    });
  });
});

describe("the folds", () => {
  const view = octoberView({ lines: LINES, open: [missing, noCategory, waiting], month: { firstWait: "17.11.2026" } });

  it("are closed at first, each with its count, and there only when they hold a line", () => {
    expect(page(view).folds.map((f) => [f.label, f.open])).toEqual([
      ["1 Line Waiting", false],
      ["1 Finished Line", false],
    ]);
    expect(page(octoberView({ lines: [books], open: [missing] })).folds).toEqual([]);
    const two = octoberView({
      lines: [cafe, cafe, bakery, bakery],
      open: [1, 2].map((at) => onLine(at, cafe, { id: `w${at}`, state: "waiting", waits: WAITS })),
      month: { firstWait: "17.11.2026" },
    });
    expect(page(two).folds.map((f) => [f.label, f.note])).toEqual([
      ["2 Lines Waiting", "The first needs you from 17.11.2026."],
      ["2 Finished Lines", null],
    ]);
  });

  it("say what is in them: cash isn't a bank line", () => {
    const later = cash({ state: "waiting", waits: WAITS });
    const label = (view: MonthsView) => page(view).folds[0]!;
    const month = { firstWait: "17.11.2026" };

    expect(label(octoberView({ lines: [bakery], open: [later], month }))).toMatchObject({
      label: "Cash Waiting",
      note: "It needs you from 17.11.2026.",
    });
    expect(label(octoberView({ lines: LINES, open: [waiting, later], month }))).toMatchObject({
      label: "1 Line and Cash Waiting",
      note: "The first needs you from 17.11.2026.",
    });
  });

  it("have the column heads over them only while a line shows", () => {
    const done = octoberView({ lines: [bakery] });
    expect([page(done).heads, page(view).heads]).toEqual([false, true]);
    expect(page(done, { folds: { waiting: false, finished: true } }).heads).toBe(true);
  });
});

describe("a month the sheet has no tab for", () => {
  it.each(["2025-01", "October"])("says so for %s", (asked) => {
    expect(monthPage(octoberView(), asked, pageAtFirst)).toEqual({
      noTab: "The test copy has no tab for this month.",
    });
  });
});

describe("a click", () => {
  it("opens a line or closes it, and leaves the picked receipt", () => {
    const picked = pageReducer(pageAtFirst, { type: "pick", key: "receipt", folds: [] });
    const one = pageReducer(picked, { type: "line", key: "a", in: null });
    const other = pageReducer(one, { type: "line", key: "b", in: null });

    expect(
      [one, other, pageReducer(other, { type: "line", key: "b", in: null })].map((s) => [s.line, s.picked]),
    ).toEqual([
      ["a", "receipt"],
      ["b", "receipt"],
      [null, "receipt"],
    ]);
  });

  it("picks a receipt and opens the folds its lines are in, which stay as the admin leaves them", () => {
    const picked = pageReducer(pageAtFirst, { type: "pick", key: "receipt", folds: ["finished"] });
    const closed = pageReducer(picked, { type: "fold", fold: "finished" });

    expect(picked).toEqual({ ...pageAtFirst, picked: "receipt", folds: { waiting: false, finished: true } });
    expect(closed).toEqual({ ...picked, folds: { waiting: false, finished: false } });
    expect(pageReducer(picked, { type: "pick", key: "receipt", folds: ["finished"] })).toEqual({
      ...picked,
      picked: null,
    });
  });
});

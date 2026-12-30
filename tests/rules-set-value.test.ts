// Setting a bank line's Category or Tag, worked out: what there is to choose from, the cells a save changes with what
// each shows now, and why one is refused. Month tabs as people leave them, on the fake sheet. Synthetic data only.

import { describe, expect, it } from "vitest";
import { cell, FakeSheets } from "../src/sandbox/fakes/sheets";
import { parseDate } from "../src/shared/dates";
import type { ValueSet } from "../src/shared/rules/offer";
import {
  planValueSet,
  type ValueCells,
  valueCells,
  valueChoices,
  type ValueLists,
  type ValuePlan,
} from "../src/shared/rules/set-value";
import type { CategoryEntry } from "../src/shared/settings";
import { type CellInfo, HeaderNotFoundError } from "../src/shared/sheet-cells";
import { adminOverwrite } from "../src/shared/write-path/admin-overwrite";
import { planWrite, type WriteContext } from "../src/shared/write-path/plan";
import { forAll, type Gen } from "./helpers/property";

const TAB = "(10) October 2026";
const HEADERS = ["Date", "Vendor", "Amount", "Category", "Tag", "Details", "Receipt"];
const IBAN = "DE00123456781234567890";

const entry = (name: string, off = false, usedFor: CategoryEntry["usedFor"] = "both"): CategoryEntry => ({
  name,
  row: 2,
  usedFor,
  noReceiptBecause: null,
  turnedOffOn: off ? parseDate("01.11.2026") : null,
});
const LISTS: ValueLists = {
  categories: [entry("Books"), entry("Travel"), entry("Old", true), entry("Meals, Entertainment")],
  tags: ["Term 1", "Events", "Trip"],
};

const tabOf = (category: CellInfo | string, tag: CellInfo | string = "", headers = HEADERS): CellInfo[][] => {
  const at = (c: CellInfo | string): CellInfo => (typeof c === "string" ? cell(c) : c);
  const cells: Record<string, CellInfo> = {
    Date: cell("08.10.2026"),
    Vendor: cell("Example Books"),
    Amount: cell("€10.00"),
    Category: at(category),
    Tag: at(tag),
  };
  return [headers.map((h) => cell(h)), headers.map((h) => cells[h.trim()] ?? cell(""))];
};
const on = (category: CellInfo | string, tag: CellInfo | string = "", headers = HEADERS): ValueCells =>
  valueCells(TAB, tabOf(category, tag, headers), 1);
const plan = (cells: ValueCells, set: ValueSet, lists = LISTS): ValuePlan => planValueSet(cells, set, lists);
const NOTHING = { ok: true, cells: [] };
const refused = (column: string, sentence: string) => ({ ok: false, refusals: [{ column, sentence }] });

describe("planValueSet: the cells a save changes", () => {
  it("gives each changed cell with its new text and what it shows now", () => {
    expect(plan(on("Travel", ""), { category: "Books", tags: ["Events", "Term 1"] })).toEqual({
      ok: true,
      cells: [
        { tab: TAB, row: 1, col: 3, column: "Category", seen: "Travel", value: { kind: "text", text: "Books" } },
        { tab: TAB, row: 1, col: 4, column: "Tag", seen: "", value: { kind: "text", text: "Events, Term 1" } },
      ],
    });
  });

  it.each([
    ["the same Category", "Books", { category: "Books" }],
    ["a space after it", "Books ", { category: "Books" }],
    ["one left out", "Books", {}],
    ["an empty cell, cleared", "", { category: "" }],
    ["a cell with only a space, cleared", " ", { category: " " }],
    ["a turned-off one the line holds", "Old", { category: "Old" }],
    ["one that isn't on the tab any more", "Gone", { category: "Gone" }],
    ["a list, as it stands", "Books, Travel", { category: "Books, Travel" }],
    ["one with a trailing comma, as it stands", "Books,", { category: "Books," }],
  ])("gives nothing to write for %s", (_what, holds, set) => {
    expect(plan(on(holds), set)).toEqual(NOTHING);
  });

  it.each([
    ["the same tags in another order", "Events, Term 1", ["Term 1", "Events"]],
    ["spaces, a trailing comma and a repeat", " Events ,Term 1, Events, ", ["Events", "Term 1"]],
    ["a tag that no longer exists", "Gone, Events", ["Events", "Gone"]],
    ["none on an empty cell", "", []],
  ])("gives nothing to write for tags that don't change: %s", (_what, holds, tags) => {
    expect(plan(on("", holds), { tags })).toEqual(NOTHING);
  });

  it("clears to an empty cell", () => {
    expect(plan(on("Books", "Events"), { category: "", tags: [] })).toMatchObject({
      ok: true,
      cells: [
        { column: "Category", seen: "Books", value: { kind: "clear" } },
        { column: "Tag", seen: "Events", value: { kind: "clear" } },
      ],
    });
  });

  it("keeps the cell's order for the tags that stay, and adds new ones after them", () => {
    const { cells } = plan(on("", "Trip, Gone, Events"), { tags: ["Term 1", "Events", "Trip", "Term 1"] }) as {
      cells: { value: unknown }[];
    };
    expect(cells.map((c) => c.value)).toEqual([{ kind: "text", text: "Trip, Events, Term 1" }]);
  });

  it("writes a name as its tab spells it, and tells a cell spelled another way from it", () => {
    expect(plan(on(""), { category: " books ", tags: ["events"] })).toMatchObject({
      cells: [{ value: { text: "Books" } }, { value: { text: "Events" } }],
    });
    expect(plan(on("books"), { category: "Books" })).toMatchObject({ cells: [{ seen: "books" }] });
    expect(plan(on("books"), { category: "books" })).toEqual(NOTHING);
  });

  it.each([
    ["kept as typed by a save that doesn't touch the tags", "events", ["events"], null],
    ["kept as typed beside a new one", "events", ["events", "Trip"], "events, Trip"],
    ["written as the tab spells it once ticked", "events", ["events", "Events"], "Events"],
    ["written as the tab spells it when that alone is given", " EVENTS ,Trip", ["Trip", "Events"], "Events, Trip"],
    ["there twice, and kept by a save that doesn't touch the tags", "Trip, events,  Events", ["Trip", "events"], null],
    ["there twice, and written once by a save that does", "events, Events", ["events", "Trip"], "events, Trip"],
    ["not on the tab, and given in another case", "Gone, Trip", ["GONE", "Trip"], null],
    ["new, and given in two cases", "", ["term  1", "Term 1"], "Term 1"],
  ])("takes case and spaces for no other tag: one %s", (_what, holds, tags, text) => {
    expect(plan(on("", holds), { tags })).toMatchObject({
      ok: true,
      cells: text === null ? [] : [{ column: "Tag", seen: holds, value: { kind: "text", text } }],
    });
  });

  it("sets one of a list, a turned-off one it holds too", () => {
    expect(plan(on("Books, Old"), { category: "Old" })).toMatchObject({
      cells: [{ seen: "Books, Old", value: { text: "Old" } }],
    });
    expect(plan(on("Books,"), { category: "Books" })).toMatchObject({ cells: [{ value: { text: "Books" } }] });
  });

  it("replaces a number somebody typed", () => {
    expect(plan(on(cell("2026", 2026)), { category: "Books" })).toMatchObject({ cells: [{ seen: "2026" }] });
  });

  it("gives cells the write path takes with the admin's overwrite, and refuses once a cell shows something else", () => {
    const grid = tabOf("Travel", "Events");
    const planned = plan(valueCells(TAB, grid, 1), { category: "Books", tags: [] });
    if (!planned.ok) throw new Error("refused");
    const request = {
      why: "You set it",
      change: "c-1",
      cells: planned.cells,
      overwrite: adminOverwrite(planned.cells),
    };
    const write = (now: CellInfo[][]) => planWrite((_t, r, c) => now[r]![c]!, request, CONTEXT);
    expect(write(grid).entries.map((e) => [e.column, e.oldValue, e.newValue])).toEqual([
      ["Category", "Travel", "Books"],
      ["Tag", "Events", ""],
    ]);
    expect(write(tabOf("Food", "Events")).refused.map((r) => [r.cell.column, r.reason])).toEqual([
      ["Category", "changed since you looked"],
    ]);
    // One emptied since is a change too, though an empty cell needs no overwrite.
    expect(write(tabOf("", "Events")).refused.map((r) => [r.cell.column, r.reason])).toEqual([
      ["Category", "changed since you looked"],
    ]);
  });
});

const CONTEXT: WriteContext = {
  run: "20261114-152005-a1b2c3",
  person: "The admin",
  via: "app",
  version: "0.1.0",
  time: new Date("2026-11-14T14:20:05.000Z"),
  offsetMinutes: 60,
  where: "Finance sheet",
};

describe("planValueSet: what is refused", () => {
  it("a Category that is turned off or not on the Categories tab", () => {
    expect(plan(on("Books"), { category: "Old" })).toEqual(
      refused("Category", '"Old" is turned off. Choose another Category.'),
    );
    for (const holds of ["", "Books", "Gone"])
      expect(plan(on(holds), { category: "Unknown" })).toEqual(
        refused("Category", `"Unknown" isn't on the Categories tab. Choose a Category that is.`),
      );
  });

  it("a list, unless the cell shows it already", () => {
    expect(plan(on("Books"), { category: "Books, Travel" })).toMatchObject({ ok: false });
  });

  it("a tag that isn't on the Tags tab, unless the line holds it", () => {
    const sentence = `"Gone" isn't on the Tags tab, or is turned off. Choose another tag.`;
    expect(plan(on("", "Events"), { tags: ["Events", "Gone"] })).toEqual(refused("Tag", sentence));
    expect(plan(on("", "Gone"), { tags: ["Events", "Gone"] })).toMatchObject({
      cells: [{ value: { text: "Gone, Events" } }],
    });
  });

  it("both, each with its sentence, and the good one isn't written without the other", () => {
    expect(plan(on("", ""), { category: "Old", tags: ["Gone"] })).toMatchObject({
      ok: false,
      refusals: [{ column: "Category" }, { column: "Tag" }],
    });
    expect(plan(on("", ""), { category: "Books", tags: ["Gone"] })).toMatchObject({
      ok: false,
      refusals: [{ column: "Tag" }],
    });
  });

  it("tags on a tab with no Tag column, or while the program has none", () => {
    const noColumn = on(
      "",
      "",
      HEADERS.filter((h) => h !== "Tag"),
    );
    expect(plan(noColumn, { tags: ["Events"] })).toEqual(
      refused("Tag", "This month's tab has no Tag column, so a tag can't be set."),
    );
    expect(plan(noColumn, { category: "Books", tags: [] })).toMatchObject({
      ok: true,
      cells: [{ column: "Category" }],
    });
    for (const tags of [["Trip"], ["Events", "Trip"]])
      expect(plan(on("", "Events"), { tags }, { ...LISTS, tags: [] })).toEqual(
        refused("Tag", "The program has no tags, so a tag can't be set."),
      );
  });

  it("no tag taken off while the program has none: the line may hold one all the same", () => {
    const none = { ...LISTS, tags: [] };
    expect(plan(on("", "Books, Travel"), { tags: ["Travel"] }, none)).toMatchObject({
      cells: [{ column: "Tag", seen: "Books, Travel", value: { kind: "text", text: "Travel" } }],
    });
    expect(plan(on("", "Books"), { tags: [] }, none)).toMatchObject({ cells: [{ value: { kind: "clear" } }] });
    expect(plan(on("", "Books"), { tags: ["Books"] }, none)).toEqual(NOTHING);
  });

  it.each([
    ["a chip", cell("Notes", { chipUris: ["https://drive.google.com/file/d/demo-file-1/view"] })],
    ["a chip that shows nothing", cell("", { chipUris: ["https://drive.google.com/file/d/demo-file-1/view"] })],
    ["a link", cell("Notes", { links: ["https://example.org/"] })],
  ])("a cell with %s in it: a save would lose it", (_what, held) => {
    const sentence = (column: string) => `The ${column} cell holds a link. Ask support to change it.`;
    expect(plan(on(held), { category: "Books" })).toEqual(refused("Category", sentence("Category")));
    expect(plan(on("", held), { tags: ["Events"] })).toEqual(refused("Tag", sentence("Tag")));
    expect(plan(on(held), { category: held.text })).toEqual(NOTHING);
    expect(valueChoices(on(held, held), LISTS)).toMatchObject({
      category: { says: sentence("Category") },
      tag: { says: sentence("Tag") },
    });
  });
});

describe("valueChoices", () => {
  it("gives what the line holds and the Categories and tags that are on, in their tabs' order", () => {
    expect(valueChoices(on(" Travel ", "Events"), LISTS)).toEqual({
      category: { holds: "Travel", choices: ["Books", "Travel", "Meals, Entertainment"], says: null },
      tag: { holds: ["Events"], choices: ["Term 1", "Events", "Trip"], says: null },
    });
  });

  it("adds what the line holds and the tabs don't have, so saving something else can't drop it unseen", () => {
    const { category, tag } = valueChoices(on("Old", "Gone, Events, Gone"), LISTS);
    expect(category.choices).toEqual(["Books", "Travel", "Meals, Entertainment", "Old"]);
    expect(tag).toMatchObject({ holds: ["Gone", "Events"], choices: ["Term 1", "Events", "Trip", "Gone"] });
    expect(valueChoices(on("Books,"), LISTS).category).toMatchObject({ holds: "Books,", says: null });
    expect(valueChoices(on("Books,"), LISTS).category.choices).toContain("Books,");
  });

  it("shows a tag's name once, however the cell spells it, and gives what the cell holds as typed", () => {
    const tags = (text: string) => valueChoices(on("", text), LISTS).tag;
    expect(tags("events")).toMatchObject({ holds: ["events"], choices: ["Term 1", "Events", "Trip"] });
    expect(tags("Gone, term  1, gone, Term 1")).toMatchObject({
      holds: ["Gone", "term  1"],
      choices: ["Term 1", "Events", "Trip", "Gone"],
    });
  });

  it("keeps a list's text, and says that choosing one replaces them", () => {
    const says = (text: string) => valueChoices(on(text), LISTS).category;
    expect(says("Books, Old")).toEqual({
      holds: "Books, Old",
      choices: ["Books", "Travel", "Meals, Entertainment", "Old"],
      says: "This bank line has two Categories: Books, Old. Choose one to replace them.",
    });
    expect(says("Books,Travel , Old").says).toBe(
      "This bank line has several Categories: Books, Travel, Old. Choose one to replace them.",
    );
  });

  it("doesn't take a Category with a comma in its name for a list, nor one twice", () => {
    const says = (text: string) => valueChoices(on(text), LISTS).category.says;
    expect(says("Meals, Entertainment")).toBeNull();
    expect(says("meals,entertainment")).toBeNull();
    expect(says("Books, Books")).toBeNull();
    expect(says("Meals, Entertainment, Books")).toBe(
      "This bank line has two Categories: Meals, Entertainment, Books. Choose one to replace them.",
    );
  });

  it("offers no Tag without a Tag column, or while neither the program nor the line has tags", () => {
    const noColumn = on(
      "",
      "",
      HEADERS.filter((h) => h !== "Tag"),
    );
    expect(valueChoices(noColumn, LISTS).tag).toBeNull();
    expect(valueChoices(on("", " "), { ...LISTS, tags: [] }).tag).toBeNull();
    // One it holds can still be seen and taken off.
    expect(valueChoices(on("", "Events"), { ...LISTS, tags: [] }).tag).toEqual({
      holds: ["Events"],
      choices: ["Events"],
      says: null,
    });
  });

  it("shows no bank identifier, and what it shows can be sent back unchanged", () => {
    const held = on(`Books ${IBAN}`, `Trip 12345678, Events`);
    const { category, tag } = valueChoices(held, LISTS);
    expect(JSON.stringify([category, tag])).not.toMatch(/DE00|12345678/);
    expect(plan(held, { category: category.holds, tags: tag!.holds })).toEqual(NOTHING);
    // The tag stays as the cell has it, whole, when another is added.
    expect(plan(held, { tags: [...tag!.holds, "Term 1"] })).toMatchObject({
      cells: [{ value: { text: "Trip 12345678, Events, Term 1" } }],
    });
    const listed = valueChoices(on(`Books, ${IBAN}`), LISTS).category;
    expect(listed.says).toBe("This bank line has two Categories: Books, …. Choose one to replace them.");
    expect(plan(on("Books"), { category: IBAN })).toEqual(
      refused("Category", `"…" isn't on the Categories tab. Choose a Category that is.`),
    );
  });
});

describe("valueCells", () => {
  it("finds the columns by name, in any order and case, on the tab as it is read", async () => {
    const sheets = new FakeSheets();
    const headers = ["Tag ", "Amount", "category", "Vendor", "Date"];
    await sheets.addTab(TAB, [[cell("October")], ...tabOf("Travel", "Events", headers)]);
    sheets.tab(TAB).grid[1] = headers.map((h) => cell(h));
    sheets.tab(TAB).grid[2] = ["Events", "€10.00", "Travel", "Example Books", "08.10.2026"].map((t) => cell(t));
    const found = valueCells(TAB, await sheets.readCells(TAB), 2);
    expect(found).toMatchObject({ row: 2, category: { col: 2, cell: { text: "Travel" } }, tag: { col: 0 } });
    expect(plan(found, { category: "Books" })).toMatchObject({ cells: [{ row: 2, col: 2 }] });
  });

  it("reads a row shorter than its header as empty cells", () => {
    const [header] = tabOf("");
    const short = valueCells(TAB, [header!, [cell("08.10.2026"), cell("Example Books")]], 1);
    expect(plan(short, { category: "Books", tags: ["Events"] })).toMatchObject({ cells: [{ seen: "" }, { seen: "" }] });
  });

  it("refuses a tab with no Category column, or with one or a Tag column twice", () => {
    const broken = [HEADERS.filter((h) => h !== "Category"), [...HEADERS, "Category"], [...HEADERS, "tag"]];
    for (const headers of broken) expect(() => on("", "", headers)).toThrow(HeaderNotFoundError);
  });
});

/** The tab once the plan's cells are written, as Sheets shows them. */
function written(cells: ValueCells, planned: ValuePlan): ValueCells {
  if (!planned.ok) throw new Error(planned.refusals.map((r) => r.sentence).join(" "));
  const after = structuredClone(cells);
  for (const { column, value } of planned.cells) {
    const at = column === "Category" ? after.category : after.tag!;
    at.cell = cell(value.kind === "text" ? value.text : "");
  }
  return after;
}

describe("set, then set back", () => {
  const ON = LISTS.categories.filter((c) => c.turnedOffOn === null).map((c) => c.name);
  const messy = (g: Gen, text: string): string =>
    `${g.pick(["", " "])}${text.replaceAll(",", () => g.pick([",", ", ", " , "]))}${g.pick(["", " "])}`;
  const drawTags = (g: Gen): string[] => LISTS.tags.filter(() => g.bool());
  const draw = (g: Gen) => ({
    category: g.pick(["", ...ON]),
    tags: drawTags(g),
    held: { category: "", tag: "" },
    set: { category: g.pick(["", ...ON]), tags: drawTags(g).reverse() },
  });

  it("gives nothing more to write, and the line holds what it held", () => {
    let changed = 0;
    forAll(
      { seed: 4740, runs: 1000 },
      (g) => {
        const d = draw(g);
        d.held = {
          category: `${d.category}${g.pick(["", " "])}`,
          tag: `${messy(g, d.tags.join(","))}${g.pick(["", ","])}`,
        };
        return d;
      },
      ({ category, tags, held, set }) => {
        const before = on(held.category, held.tag);
        const there = written(before, plan(before, set));
        expect(plan(there, set)).toEqual(NOTHING);
        const back = written(there, plan(there, { category, tags }));
        expect(plan(back, { category, tags })).toEqual(NOTHING);
        expect(plan(back, { category: valueChoices(before, LISTS).category.holds })).toEqual(NOTHING);
        expect(back.category.cell.text.trim()).toBe(category);
        if (there.category.cell.text !== before.category.cell.text) changed++;
      },
    );
    expect(changed).toBeGreaterThan(300);
  });

  it("holds for whatever somebody typed, once undo puts the old cell back", () => {
    const pieces = ["Books", "books", "Old", "Gone", "Meals, Entertainment", "Term 1", "Events", "", " ", "7", IBAN];
    pieces.push("events", "gone", "TERM  1");
    const names = (tags: readonly string[]) => tags.map((t) => t.replace(/ +/g, " ").trim().toLowerCase());
    let twice = 0;
    forAll(
      { seed: 4741, runs: 1000 },
      (g) => ({ texts: [0, 1].map(() => g.array(0, 3, (h) => h.pick(pieces)).join(g.pick([",", ", "]))), ...draw(g) }),
      ({ texts, set }) => {
        const before = on(texts[0]!, texts[1]!);
        const shown = valueChoices(before, LISTS);
        // What the form opened with is no change, and neither is what undo puts back.
        const same = { category: shown.category.holds, tags: shown.tag!.holds };
        expect(plan(before, same)).toEqual(NOTHING);
        const planned = plan(before, set);
        expect(planned.ok).toBe(true);
        if (planned.ok) for (const c of planned.cells) expect(c.seen).toBe(texts[c.column === "Category" ? 0 : 1]);

        // One tag for each name: among the choices, and in what a save writes when every one is ticked.
        const shownNames = names(shown.tag!.choices);
        expect(new Set(shownNames).size).toBe(shownNames.length);
        const all = plan(before, { tags: [...shown.tag!.holds, ...shown.tag!.choices] });
        const tagCell = written(before, all).tag!.cell.text;
        const inCell = names(tagCell.split(",")).filter((t) => t !== "");
        if (all.ok && all.cells.length > 0) expect(new Set(inCell).size).toBe(inCell.length);
        expect(new Set(inCell)).toEqual(
          new Set(names(shown.tag!.choices).map((t) => (t === "…" ? IBAN.toLowerCase() : t))),
        );
        if (names(texts[1]!.split(",")).filter((t) => t === "events").length > 1) twice++;
      },
    );
    expect(twice).toBeGreaterThan(20);
  });
});

// Taking a rule offer, and saying not to offer again: the rule, the bank lines it fills, the proposals it raises, and undo.
// All through the routes. Made-up data; every IBAN is DE00.

import { describe, expect, it } from "vitest";
import type { OfferRefused, OfferTake, OfferTaken, RuleOfferAnswer, RuleOfferView, UndoPreview } from "../src/app/api";
import { OFFER_ENDED, OFFER_KEPT_MS, RULES_WRONG_NO_OFFER } from "../src/app/server/rule-offer";
import { EXPORTS_SINCE, LINES_SINCE, NOT_A_TAKE, RULES_SINCE } from "../src/app/server/take-offer";
import { cell } from "../src/sandbox/fakes/sheets";
import { bankLineKey, type RowSubject } from "../src/shared/items/key";
import { ITEM_COLUMNS, ITEMS_TAB } from "../src/shared/items/line";
import {
  ADMIN,
  atLook,
  type Built,
  demoFakes,
  FINANCE,
  get,
  plantSupportRun,
  post,
  PROGRAM,
  readLog,
  TOOL,
} from "./helpers/app-context";
import { booking, csv } from "./helpers/bank-import";
import {
  askOffer,
  bank,
  CATEGORY,
  HEADERS,
  itemLines,
  type LineApp,
  lineApp,
  linePath,
  OCTOBER,
  proposalOn,
  readLine,
  recordLines,
  subject,
  TAG,
} from "./helpers/line-app";
import { problemsOf, reportOn } from "./helpers/problem-report";
import type { Rows } from "./helpers/rule-tabs";
import { listSheets, placeTestCopies } from "./helpers/settings";

const BOOKS = { "Bank text starts with": "EXAMPLE BOOKS", Vendor: "Example Books", Category: "Books" };
const RULES: Rows = { Vendors: [BOOKS], Tags: [{ Tag: "Events", "Vendor rule": "EXAMPLE BOOKS" }, { Tag: "Term 1" }] };

/** October, by the sheet's row number: the tests set 2; 4 waits for the cafe's rule and 3 holds something else. */
const LINES = () => [
  bank("03.10.2026", "Example Cafe", "€4.00"),
  bank("05.10.2026", "Example Cafe", "€15.00", "Travel"),
  bank("06.10.2026", "Example Cafe", "€16.00"),
  bank("08.10.2026", "Example Books", "€8.00", "Travel"),
  bank("09.10.2026", "Example Books", "€9.00", "Books"),
];
const CAFE = subject("03.10.2026", 400);
const OTHER_CAFE = subject("05.10.2026", 1500);
const A_BOOK = subject("08.10.2026", 800);

type Set = { category?: string; tags?: string[] };
interface World {
  built: Built;
  offer: RuleOfferView;
}

/** The app with this line set, and the offer that brings. */
async function offered(set: Set, on: RowSubject = CAFE, opts: LineApp = {}): Promise<World> {
  const built = await lineApp({ rules: RULES, lines: LINES(), ...opts });
  return { built, offer: await offerFor(built, set, on) };
}
const offerFor = async (built: Built, set: Set, on = CAFE): Promise<RuleOfferView> =>
  (await save(built, set, on)).offer!;
/** Sets the line, and gives the rule offer that is asked for then. */
async function save(built: Built, set: Set, on = CAFE): Promise<RuleOfferAnswer> {
  const { seen } = await readLine(built, on);
  expect((await post(built.app, `${linePath(on)}/category`, { ...set, seen })).status).toBe(200);
  const res = await askOffer(built, on, set);
  expect(res.status).toBe(200);
  return (await res.json()) as RuleOfferAnswer;
}

const answerOf = async (res: Response) => ({ status: res.status, body: (await res.json()) as unknown });
const take = async ({ built, offer }: World, asked: OfferTake = {}) =>
  answerOf(await post(built.app, `/api/offers/${offer.id}/take`, asked));
const taken = async (world: World, asked?: OfferTake): Promise<OfferTaken> => {
  const { status, body } = await take(world, asked);
  expect([status, body]).toEqual([200, expect.objectContaining({ saved: true })]);
  return body as OfferTaken;
};

const month = ({ fakes }: Built) => fakes.sheet(FINANCE).tab(OCTOBER).grid;
const put = (built: Built, row: number, col: number, text: string) => void (month(built)[row - 1]![col] = cell(text));
/** Each line's Category and Tag, in the tab's order. */
const shows = (built: Built) =>
  month(built)
    .slice(1)
    .map((r) => [r[CATEGORY]!.text, r[TAG]!.text].join("/"));
const ruleRows = ({ fakes }: Built, tab: "Vendors" | "Tags") =>
  fakes
    .sheet(TOOL)
    .tab(tab)
    .grid.slice(1)
    .map((r) => r.map((c) => c.text).join("|"))
    .filter((r) => r.replaceAll("|", "") !== "");
const proposals = (built: Built) =>
  itemLines(built)
    .filter((l) => l.Kind === "9")
    .map((l) => [l.Key.split("/").slice(0, 2).join("/"), l.How]);
const actions = async ({ fakes, toolFolder }: Built) =>
  (await readLog(fakes, toolFolder)).runs.map((r) => r.changes.map((c) => c.why));
/** What the sheets hold, to say that nothing was written. */
const all = (built: Built) =>
  structuredClone([month(built), ...["Vendors", "Tags", ITEMS_TAB].map((t) => built.fakes.sheet(TOOL).tab(t).grid)]);

/** Undoes a Change, and says how many proposals that closed. */
async function undo(built: Built, change: string): Promise<number> {
  const undone = () => proposals(built).filter(([, how]) => how === "Undone with the rule").length;
  const before = undone();
  const path = `/api/undo/changes/${change}`;
  const { digest } = (await (await get(built.app, path)).json()) as UndoPreview;
  expect((await post(built.app, path, { digest })).status).toBe(200);
  return undone() - before;
}

describe("taking an offer to add a rule", () => {
  it("adds the rule, fills the empty lines and proposes for the filled one, as one action", async () => {
    const world = await offered({ category: "Supplies" });
    const { built } = world;
    const { change, ...counts } = await taken(world);
    expect(counts).toEqual({
      saved: true,
      filled: 1,
      leftAlone: 0,
      notFilled: 0,
      notSure: 0,
      proposed: 1,
      says: "1 bank line is filled as this rule says. 1 bank line holds something else, so the rule's value is proposed for you to check.",
    });
    expect(ruleRows(built, "Vendors")).toEqual([
      "EXAMPLE BOOKS|Example Books|Books||||",
      "Example Cafe|Example Cafe|Supplies",
    ]);
    expect(shows(built)).toEqual(["Supplies/", "Travel/", "Supplies/", "Travel/", "Books/"]);

    const { runs } = await readLog(built.fakes, built.toolFolder);
    // The first action set the line.
    expect(runs.at(-1)!.changes.map((c) => c.why)).toEqual([
      "The admin added the vendor rule: Example Cafe",
      "Category from the vendor rule: Example Cafe",
    ]);
    expect(change).toBe(runs.at(-1)!.changes[0]!.id);
    const [item] = itemLines(built).filter((l) => l.Kind === "9");
    expect(item).toMatchObject({
      Month: "2026-10",
      What: "Example Cafe, 05.10.2026, €15.00, October 2026",
      Where: OCTOBER,
      Resolved: "",
    });
    expect(item!.Key.replace(/#[a-z]{7}$/, "#")).toBe(`9/${bankLineKey(OTHER_CAFE)}#`);
    expect(JSON.parse(item!.Holds)).toEqual({
      v: 1,
      column: "Category",
      holds: "Travel",
      gives: "Supplies",
      side: "Category",
      bankText: "Example Cafe",
      change,
    });
  });

  it("takes the fields the admin typed, and the side", async () => {
    const world = await offered({ category: "Travel" }, CAFE, { recorded: false });
    await taken(world, { bankText: "EXAMPLE", vendor: "Cafe Chain", side: "in" });
    expect(ruleRows(world.built, "Vendors").at(-1)).toBe("EXAMPLE|Cafe Chain||Travel");
  });

  it("adds a row for each tag, in the rule's own Change, and fills and proposes tags too", async () => {
    const lines = LINES();
    lines[1]![TAG] = cell("Events");
    const world = await offered({ category: "Supplies", tags: ["Term 1", "Events"] }, CAFE, { lines });
    const { built } = world;
    expect(await taken(world)).toMatchObject({ filled: 1, proposed: 1 });
    expect(ruleRows(built, "Tags").slice(2)).toEqual(["Term 1|Example Cafe||", "Events|Example Cafe||"].map(trimmed));
    expect(built.fakes.sheet(TOOL).batches.filter((b) => b.some((r) => r.updateCells)).length).toBe(1);
    expect(shows(built).slice(0, 3)).toEqual(["Supplies/Term 1, Events", "Travel/Events", "Supplies/Term 1, Events"]);
    // One proposal for each cell of the line.
    expect(proposals(built)).toHaveLength(2);
  });
});

/** A new row's cells end at the last one that was written. */
const trimmed = (row: string) => row.replace(/\|+$/, "");

describe("taking an offer to change a rule", () => {
  it("changes only what was set, and proposes for the lines that hold the old value", async () => {
    const world = await offered({ category: "Supplies" }, A_BOOK);
    const { built } = world;
    expect(await taken(world)).toMatchObject({ filled: 0, proposed: 1 });
    expect(ruleRows(built, "Vendors")).toEqual(["EXAMPLE BOOKS|Example Books|Supplies||||"]);
    // The rule gives a tag too, and the preview said nothing of it, so none is filled.
    expect(shows(built).slice(3)).toEqual(["Supplies/", "Books/"]);
    expect((await actions(built)).at(-1)).toEqual(["The admin changed the vendor rule: EXAMPLE BOOKS"]);
  });

  it("takes a new tag that the line's own cell has before the rule's", async () => {
    const world = await offered({ tags: ["Term 1", "Events"] }, A_BOOK);
    expect(await taken(world)).toMatchObject({ filled: 1 });
    expect(shows(world.built).slice(3)).toEqual(["Travel/Term 1, Events", "Books/Events, Term 1"]);
  });

  it("changes its tags: a new one, one turned on again and one turned off, and undo puts them back", async () => {
    const Tags: Rows["Tags"] = [
      { Tag: "Events", "Vendor rule": "EXAMPLE BOOKS" },
      { Tag: "Term 1", "Vendor rule": "EXAMPLE BOOKS", Months: "Sep", "Turned off on": "01.10.2026" },
      { Tag: "Trip" },
      { Tag: "Term 1" },
    ];
    const world = await offered({ tags: ["Term 1", "Trip"] }, A_BOOK, { rules: { ...RULES, Tags } });
    const { built } = world;
    const before = ruleRows(built, "Tags");
    const { change, filled } = await taken(world);
    expect(ruleRows(built, "Tags")).toEqual([
      "Events|EXAMPLE BOOKS||02.11.2026",
      "Term 1|EXAMPLE BOOKS||",
      "Trip|||",
      "Term 1|||",
      "Trip|EXAMPLE BOOKS",
    ]);
    expect([filled, shows(built)[4]]).toEqual([1, "Books/Term 1, Trip"]);
    await undo(built, change);
    expect(ruleRows(built, "Tags").map(trimmed)).toEqual(before.map(trimmed));
    expect(shows(built)[4]).toBe("Books/");
  });
});

describe("an offer that gives a rule only a tag", () => {
  it("takes back no Category with its undo, though the rule was saved as it is since", async () => {
    const cafe = { "Bank text starts with": "EXAMPLE CAFE", Vendor: "Example Cafe", Category: "Supplies" };
    const world = await offered({ tags: ["Term 1"] }, CAFE, { rules: { ...RULES, Vendors: [BOOKS, cafe] } });
    const { built } = world;
    const { change } = await taken(world);
    for (const col of [CATEGORY, TAG]) put(built, 4, col, "");
    const { vendors } = (await (await get(built.app, "/api/rules")).json()) as {
      vendors: { id: string; shows: Record<string, string> }[];
    };
    const { id, shows: fields } = vendors.find((v) => v.shows.Category === "Supplies")!;
    const asIs = { do: "edit", tab: "Vendors", rule: { id, shows: fields }, fields };
    const { digest } = (await (await post(built.app, "/api/rules/preview", asIs)).json()) as { digest: string };
    expect((await post(built.app, "/api/rules/change", { ...asIs, digest })).status).toBe(200);
    expect(shows(built)[2]).toBe("Supplies/Term 1");
    await undo(built, change);
    expect(shows(built)[2]).toBe("Supplies/Term 1");
  });
});

describe("an offer with two rules, one for the Category and one for the tags", () => {
  // With no booking, the rule with a Category decides the one and the rule with tags the other.
  const two: Rows = {
    Vendors: [
      { "Bank text starts with": "CAFE NORD", Vendor: "Example Cafe", Category: "Books" },
      { "Bank text starts with": "CAFE SUED", Vendor: "Example Cafe" },
    ],
    Tags: [{ Tag: "Events", "Vendor rule": "CAFE SUED" }, { Tag: "Term 1" }],
  };

  it("takes the one asked for, which ends the offer, and reading it again brings the other", async () => {
    const world = await offered({ category: "Supplies", tags: ["Term 1"] }, CAFE, { rules: two });
    const { built } = world;
    expect(world.offer.rules.map((r) => [r.bankText, r.sets])).toEqual([
      ["CAFE NORD", ["category"]],
      ["CAFE SUED", ["tags"]],
    ]);
    await taken(world, { rule: 1 });
    expect(ruleRows(built, "Vendors").map((r) => r.split("|")[2])).toEqual(["Books", ""]);
    expect(ruleRows(built, "Tags").at(-1)).toBe("Term 1|CAFE SUED");
    expect((await take(world, { rule: 0 })).status).toBe(410);
    const next = await offerFor(world.built, { category: "Supplies", tags: ["Term 1"] });
    expect(next.rules.map((r) => r.bankText)).toEqual(["CAFE NORD"]);
  });
});

describe("with the bank's export kept", () => {
  it("adds the rule with the bank's text, and fills and proposes by it", async () => {
    const on = demoFakes();
    const { drive } = on.fakes;
    const folder = drive.addPath(["2026 Demo Finances", "Demo test", "Bank statements"]);
    const file = csv(
      booking("03.10.2026", "CAFE NORD MUSTERSTADT", -400),
      booking("05.10.2026", "CAFE NORD MUESTERDORF", -1500),
      booking("08.10.2026", "CAFE NORD BEISPIELDORF", -700),
    );
    drive.putFile(folder, "october.csv", new TextEncoder().encode(file), "text/csv");
    const lines = [
      bank("03.10.2026", "Example Cafe", "€4.00"),
      bank("05.10.2026", "Coffee", "€15.00", "Travel"),
      bank("08.10.2026", "Lunch", "€7.00"),
    ];
    const world = await offered({ category: "Supplies" }, CAFE, { on, lines });

    // While Drive gives no export the lines would go by their Vendor, which isn't what the admin saw.
    const listFiles = drive.listFiles.bind(drive);
    drive.listFiles = () => Promise.reject(new Error("Drive is down"));
    const before = all(world.built);
    expect(await take(world, { bankText: "CAFE NORD" })).toEqual({ status: 409, body: { error: EXPORTS_SINCE } });
    expect(all(world.built)).toEqual(before);
    drive.listFiles = listFiles;

    expect(await taken(world, { bankText: "CAFE NORD" })).toMatchObject({ filled: 1, proposed: 1 });
    expect(ruleRows(world.built, "Vendors").at(-1)).toBe("CAFE NORD|Example Cafe|Supplies");
    expect(shows(world.built)).toEqual(["Supplies/", "Travel/", "Supplies/"]);
  });
});

describe("proposals", () => {
  it("aren't raised again for the same values once dismissed, and are for others", async () => {
    const dismissed = {
      resolved: "2026-10-23T08:40:00+02:00",
      resolvedBy: { person: ADMIN },
      dismissedBecause: "Mine is right",
    };
    const same = await offered({ category: "Supplies" }, CAFE, {
      items: [proposalOn(OTHER_CAFE, "Category", "Travel", "Supplies", dismissed)],
    });
    expect(await taken(same)).toMatchObject({ proposed: 0, says: "1 bank line is filled as this rule says." });
    expect(proposals(same.built)).toHaveLength(1);
    const other = await offered({ category: "Supplies" }, CAFE, {
      items: [proposalOn(OTHER_CAFE, "Category", "Travel", "Books", dismissed)],
    });
    expect((await taken(other)).proposed).toBe(1);
  });

  it("close when the rule is undone, all but a dismissed one, and the lines are cleared", async () => {
    const lines = [...LINES(), bank("10.10.2026", "Example Cafe", "€1.00", "Books")];
    const world = await offered({ category: "Supplies" }, CAFE, { lines });
    const { built } = world;
    const { change } = await taken(world);
    const tab = built.fakes.sheet(TOOL).tab(ITEMS_TAB).grid;
    const last = tab.at(-1)!;
    for (const [column, text] of [
      ["Resolved", "2026-11-02T10:00:00+01:00"],
      ["Resolved by", ADMIN],
      ["Dismissed because", "Mine is right"],
    ] as const)
      last[ITEM_COLUMNS.indexOf(column)] = cell(text);

    expect(await undo(built, change)).toBe(1);

    expect(proposals(built).map(([, how]) => how)).toEqual(["Undone with the rule", ""]);
    expect([ruleRows(built, "Vendors").length, shows(built).slice(0, 3)]).toEqual([1, ["Supplies/", "Travel/", "/"]]);
    // Nothing is left to close, and another rule's undo closes none of these.
    expect(proposals(built).filter(([, how]) => how === "")).toHaveLength(1);
  });

  it("stay open when something else is undone", async () => {
    const world = await offered({ category: "Supplies" });
    const { built } = world;
    const [setting] = (await readLog(built.fakes, built.toolFolder)).runs[0]!.changes;
    await taken(world);
    expect(await undo(built, setting!.id)).toBe(0);
    expect(proposals(built).map(([, how]) => how)).toEqual([""]);
  });

  it("stay open when the tab can't be read then, and the undo stands; the next rule's undo closes them", async () => {
    const world = await offered({ category: "Supplies" });
    const { built } = world;
    const { change } = await taken(world);
    const next = await taken({ built, offer: await offerFor(built, { category: "Supplies" }, A_BOOK) });
    const tool = built.fakes.sheet(TOOL);
    let looks = 0;
    tool.onRead = (title) => {
      // The click's first request has the tab too. It is the look after the undo that fails.
      if (title === ITEMS_TAB && ++looks > 1) throw new Error("Sheets is down");
    };
    expect(await undo(built, change)).toBe(0);
    expect(built.served).toEqual([expect.stringMatching(/^Closing an undone rule's proposals: Error/)]);
    tool.onRead = null;
    expect(ruleRows(built, "Vendors")).toHaveLength(1);
    // Its own, and the one that was left.
    expect(await undo(built, next.change)).toBe(2);
  });

  it("don't make the undo look failed when somebody changes one in the moment before it closes", async () => {
    const world = await offered({ category: "Supplies" });
    const { built } = world;
    const { change } = await taken(world);
    const path = `/api/undo/changes/${change}`;
    const { digest } = (await (await get(built.app, path)).json()) as UndoPreview;
    const tool = built.fakes.sheet(TOOL);
    const last = tool.tab(ITEMS_TAB).grid.at(-1)!;
    let reads = 0;
    tool.onRead = (title) => {
      if (title === ITEMS_TAB && ++reads === 4) last[ITEM_COLUMNS.indexOf("How")] = cell("By hand");
    };

    const { status, body } = await answerOf(await post(built.app, path, { digest }));

    tool.onRead = null;
    expect([status, body]).toEqual([200, expect.objectContaining({ undone: expect.anything() as unknown })]);
    expect(built.served).toEqual([expect.stringMatching(/^Closing an undone rule's proposals: WriteRefused/)]);
    expect([ruleRows(built, "Vendors").length, proposals(built).map(([, how]) => how)]).toEqual([1, ["By hand"]]);
  });

  it("are raised anew when the rule is taken again, though an undone one was left open", async () => {
    const world = await offered({ category: "Supplies" });
    const { built } = world;
    const { change } = await taken(world);
    const tool = built.fakes.sheet(TOOL);
    let looks = 0;
    tool.onRead = (title) => {
      // The click's first request has the tab too. It is the look after the undo that fails.
      if (title === ITEMS_TAB && ++looks > 1) throw new Error("Sheets is down");
    };
    await undo(built, change);
    tool.onRead = null;
    built.fakes.clock.advance(60_000);

    const again = await taken({ ...world, offer: await offerFor(world.built, { category: "Supplies" }) });

    expect(again.proposed).toBe(1);
    const its = itemLines(built).filter((l) => l.Kind === "9");
    expect(its.map((l) => [(JSON.parse(l.Holds) as { change: string }).change, l.How])).toEqual([
      [change, "Undone with the rule"],
      [again.change, ""],
    ]);
  });

  it("are accepted by setting the line to the rule's value, which closes them", async () => {
    const world = await offered({ category: "Supplies" });
    const { built } = world;
    await taken(world);
    const { gives } = JSON.parse(itemLines(built).find((l) => l.Kind === "9")!.Holds) as { gives: string };
    await save(built, { category: gives }, OTHER_CAFE);
    expect([shows(built)[1], proposals(built).map(([, how]) => how)]).toEqual([
      "Supplies/",
      ["The admin set the Category"],
    ]);
  });
});

describe("with both years' finance sheets open", () => {
  it("fills and proposes in each year's own sheet, and undo takes both years back", async () => {
    const on = demoFakes();
    const NEXT = "demo-2027";
    placeTestCopies(on.fakes.drive, PROGRAM, NEXT);
    await listSheets(on.fakes, TOOL, [2026, FINANCE], [2027, NEXT]);
    const next = on.fakes.sheet(NEXT);
    const january = "(1) January 2027";
    const lines = [bank("04.01.2027", "Example Cafe", "€2.00"), bank("05.01.2027", "Example Cafe", "€3.00", "Books")];
    await next.addTab(january, [HEADERS.map((h) => cell(h)), ...lines]);
    await recordLines({ fakes: on.fakes }, january, lines, NEXT);
    const world = await offered({ category: "Supplies" }, CAFE, { on });
    const { built } = world;
    const categories = () =>
      next
        .tab(january)
        .grid.slice(1)
        .map((r) => r[CATEGORY]!.text);

    const { change, ...counts } = await taken(world);
    expect(counts).toMatchObject({ filled: 2, proposed: 2 });
    expect([categories(), shows(built)[2]]).toEqual([["Supplies", "Books"], "Supplies/"]);
    expect(
      itemLines(built)
        .map((l) => [l.Kind, l.Month])
        .slice(-2),
    ).toEqual([
      ["9", "2026-10"],
      ["9", "2027-01"],
    ]);

    expect(await undo(built, change)).toBe(2);
    expect([categories(), shows(built).slice(0, 3)]).toEqual([
      ["", "Books"],
      ["Supplies/", "Travel/", "/"],
    ]);
    expect(proposals(built).map(([, how]) => how)).toEqual(["Undone with the rule", "Undone with the rule"]);
  });
});

describe("what changed since the offer opened", () => {
  it("proposes for a line filled since, leaves its cell alone, and says so", async () => {
    const world = await offered({ category: "Supplies" });
    const { built } = world;
    put(built, 4, CATEGORY, "Books");
    expect(await taken(world)).toMatchObject({
      filled: 0,
      leftAlone: 1,
      proposed: 2,
      says: "1 bank line changed since you looked, so it stays as it is. 2 bank lines hold something else, so the rule's value is proposed for you to check.",
    });
    expect(shows(built)[2]).toBe("Books/");
  });

  it("leaves the whole line alone when one of its cells was filled since, and doesn't count it as filled", async () => {
    const world = await offered({ category: "Supplies", tags: ["Term 1"] });
    const { built } = world;
    put(built, 4, CATEGORY, "Books");
    expect(await taken(world)).toMatchObject({ filled: 1, leftAlone: 1 });
    expect(shows(built).slice(1, 3)).toEqual(["Travel/Term 1", "Books/"]);
    expect(proposals(built)).toHaveLength(2);
  });

  it("proposes for a line that is filled in the moment before the write", async () => {
    const world = await offered({ category: "Supplies" });
    const { built } = world;
    atLook(built.fakes, 2, () => put(built, 4, CATEGORY, "Books"));
    expect(await taken(world)).toMatchObject({ filled: 0, leftAlone: 1, proposed: 2 });
    expect(shows(built)[2]).toBe("Books/");
  });

  it("isn't taken for an older click's when somebody types the very rule on the tab", async () => {
    const world = await offered({ category: "Supplies" }, A_BOOK);
    const { built } = world;
    await taken(world);
    // Somebody puts the rule back by hand, days later the admin gets the same offer, and somebody types it again.
    const category = (text: string) => void (built.fakes.sheet(TOOL).tab("Vendors").grid[1]![2] = cell(text));
    category("Books");
    built.fakes.clock.advance(60_000);
    const again = { ...world, offer: await offerFor(world.built, { category: "Supplies" }, A_BOOK) };
    category("Supplies");
    const before = all(built);
    expect(await take(again)).toEqual({ status: 409, body: { error: RULES_SINCE } });
    expect(all(built)).toEqual(before);
  });

  it("writes nothing when it would fill a line the admin didn't see", async () => {
    const world = await offered({ category: "Supplies" });
    const { built } = world;
    const added = bank("20.10.2026", "Example Cafe", "€20.00");
    month(built).push(added);
    await recordLines(built, OCTOBER, [added]);
    const before = all(built);
    expect(await take(world)).toEqual({ status: 409, body: { error: LINES_SINCE } });
    expect(all(built)).toEqual(before);
  });

  it("writes nothing when a line the admin saw as filled goes by another rule since", async () => {
    const lines = [LINES()[0]!, bank("06.10.2026", "Example Cafe Garden", "€16.00")];
    const world = await offered({ category: "Supplies" }, CAFE, { lines });
    const { built, offer } = world;
    expect(offer.rules[0]!.lines.category!.filledNow.map((l) => l.vendor)).toEqual(["Example Cafe Garden"]);
    add(built, ["Example Cafe Garden", "Example Cafe Garden", "Travel"]);
    const before = all(built);
    expect(await take(world)).toEqual({ status: 409, body: { error: LINES_SINCE } });
    expect(all(built)).toEqual(before);
  });

  it.each<[string, (built: Built) => void]>([
    ["has the bank text already", (b) => add(b, ["Example Cafe", "Example Cafe", "Travel"])],
    ["turned the rule off", (b) => void (b.fakes.sheet(TOOL).tab("Vendors").grid[1]![6] = cell("01.11.2026"))],
    ["gave it another Vendor", (b) => void (b.fakes.sheet(TOOL).tab("Vendors").grid[1]![1] = cell("Books Ltd"))],
  ])("writes nothing when somebody %s", async (_what, change) => {
    const world = await offered({ category: "Supplies" }, _what.startsWith("has") ? CAFE : A_BOOK);
    change(world.built);
    const before = all(world.built);
    expect(await take(world)).toEqual({ status: 409, body: { error: RULES_SINCE } });
    expect(all(world.built)).toEqual(before);
  });

  it("writes nothing when the rules moved in the moment before the write", async () => {
    const world = await offered({ category: "Supplies" });
    const { built } = world;
    let before: unknown;
    atLook(built.fakes, 2, () => {
      built.fakes.sheet(TOOL).tab("Vendors").grid[0]!.splice(2, 0, cell("Notes"));
      before = all(built);
    });
    expect(await take(world)).toEqual({ status: 409, body: { error: RULES_SINCE } });
    expect(all(built)).toEqual(before);
  });
});

function add(built: Built, row: string[]): void {
  built.fakes
    .sheet(TOOL)
    .tab("Vendors")
    .grid.push([...row, "", "", "", ""].map((t) => cell(t)));
}

describe("an offer that waited", () => {
  it("is taken after another line was saved and got its own, which can be taken too", async () => {
    const first = await offered({ category: "Supplies" });
    const { built } = first;
    const second = { built, offer: await offerFor(built, { category: "Supplies" }, A_BOOK) };
    expect((await taken(first)).filled).toBe(1);
    expect((await taken(second)).proposed).toBe(1);
    expect(shows(built)[0]).toBe("Supplies/");
  });
});

describe("an offer that can't be taken", () => {
  const untouched = async (world: World, answer: unknown, asked?: unknown) => {
    const before = all(world.built);
    expect(await take(world, asked as OfferTake)).toEqual(answer);
    expect(all(world.built)).toEqual(before);
  };
  const ENDED = { status: 410, body: { error: OFFER_ENDED } };

  it("is one that has ended: too old, taken already, or with no such rule", async () => {
    const world = await offered({ category: "Supplies" });
    await untouched(world, ENDED, { rule: 1 });
    await taken(world);
    await untouched(world, ENDED);
    const old = await offered({ category: "Supplies" });
    old.built.fakes.clock.advance(OFFER_KEPT_MS);
    await untouched(old, ENDED);
  });

  it("is one with a field that can't be saved, which is said beside it", async () => {
    const sentence = "Fill in Bank text starts with.";
    await untouched(
      await offered({ category: "Supplies" }),
      { status: 422, body: { error: sentence, refusals: [{ field: "Bank text starts with", sentence }] } },
      { bankText: "" },
    );
  });

  it("waits for a run, for the rules to be put right, and for the Needs attention tab", async () => {
    const world = await offered({ category: "Supplies" });
    const { built } = world;
    add(built, ["EXAMPLE SHOP", "Example Shop", "Novels"]);
    await untouched(world, { status: 422, body: { error: RULES_WRONG_NO_OFFER } });
    built.fakes.sheet(TOOL).tab("Vendors").grid.pop();
    const { tabs } = built.fakes.sheet(TOOL);
    built.fakes.sheet(TOOL).tabs = tabs.filter((t) => t.title !== ITEMS_TAB);
    expect((await take(world)).status).toBe(422);
    built.fakes.sheet(TOOL).tabs = tabs;
    plantSupportRun(built.fakes);
    await untouched(world, { status: 409, body: expect.objectContaining({ runGoing: true }) });
  });

  it.each([[null], [{ rule: "first" }], [{ bankText: 7 }]])("is 400 for %j", async (body) => {
    await untouched(await offered({ category: "Supplies" }), { status: 400, body: { error: NOT_A_TAKE } }, body);
  });
});

describe("when part of it fails with the rule in", () => {
  it("keeps the offer, and the same request fills the rest without writing the rule again", async () => {
    const world = await offered({ category: "Supplies" });
    const { built } = world;
    built.fakes.sheet(FINANCE).throwOnTab = OCTOBER;
    const first = await taken(world);
    expect(first).toMatchObject({ filled: 0, notSure: 1, proposed: 1 });
    expect(await reportOn(built, first.problemId!)).toMatch(/^Where: Taking a rule offer$/m);
    built.fakes.sheet(FINANCE).throwOnTab = null;
    const second = await taken(world);
    expect(second).toMatchObject({ filled: 1, notSure: 0, proposed: 1, change: first.change });
    expect(second).not.toHaveProperty("problemId");
    expect([ruleRows(built, "Vendors").length, proposals(built).length]).toEqual([2, 1]);
    expect((await take(world)).status).toBe(410);
    // One undo of the rule takes it all back, what the second click filled too.
    expect(shows(built)[2]).toBe("Supplies/");
    expect(await undo(built, first.change)).toBe(1);
    expect([shows(built).slice(0, 3), ruleRows(built, "Vendors").length]).toEqual([["Supplies/", "Travel/", "/"], 1]);
  });

  it("says that the proposals aren't in, and the same request adds them, for the first click's rule", async () => {
    const world = await offered({ category: "Supplies" });
    const { built } = world;
    const tool = built.fakes.sheet(TOOL);
    const batchUpdate = tool.batchUpdate.bind(tool);
    tool.batchUpdate = async (requests) => {
      if (requests.some((r) => r.appendCells)) throw new Error("Sheets is down");
      return batchUpdate(requests);
    };
    const first = await taken(world);
    expect([first.filled, first.proposed, first.missed]).toEqual([1, 0, expect.stringContaining("Try again")]);
    expect(built.served).toEqual([expect.stringMatching(/^Adding an offered rule's proposals: .*Error/)]);
    const report = await reportOn(built, first.problemId!);
    expect(report).toMatch(/^Where: Taking a rule offer$/m);
    expect(report).toMatch(/^Outcome: failed$/m);
    expect(report).not.toMatch(/Sheets is down|Example Cafe/);
    tool.batchUpdate = batchUpdate;
    const second = await taken(world);
    expect([second.filled, second.proposed, second.missed, second.change]).toEqual([1, 1, undefined, first.change]);
    expect((await actions(built)).at(-1)).toEqual(["Proposed by the vendor rule: Example Cafe"]);
    // Undoing the first click takes the rule back, and closes what the second added.
    expect(await undo(built, first.change)).toBe(1);
  });
});

describe("Don't Offer for This Vendor Again", () => {
  const stop = async ({ built, offer }: World, asked: unknown = {}) =>
    answerOf(await post(built.app, `/api/offers/${offer.id}/stop`, asked));

  it("adds a row with only the bank text and the flag, touches no bank line, and ends the offer", async () => {
    const world = await offered({ category: "Supplies" });
    const { built } = world;
    const lines = structuredClone(month(built));
    const answer = await stop(world);
    expect(answer).toEqual({ status: 200, body: { saved: true, change: expect.any(String) } });
    expect(ruleRows(built, "Vendors").at(-1)).toBe("Example Cafe|||||Yes");
    expect([month(built), proposals(built)]).toEqual([lines, []]);
    expect((await actions(built)).at(-1)).toEqual(["The admin stopped rule offers for: Example Cafe"]);
    expect((await stop(world)).status).toBe(410);
    expect(await save(built, { category: "Supplies" })).toMatchObject({
      offer: null,
      why: { category: "don't offer again" },
    });
  });

  it("sets the flag on the rule that decides the line, and on a row that has the bank text", async () => {
    const world = await offered({ category: "Supplies" }, A_BOOK);
    await stop(world);
    expect(ruleRows(world.built, "Vendors")).toEqual(["EXAMPLE BOOKS|Example Books|Books|||Yes|"]);
    const never = { "Bank text starts with": "EXAMPLE CAFE", "Never send to Claude": "Yes" };
    const row = await offered({ category: "Supplies" }, CAFE, { rules: { Vendors: [never] } });
    await stop(row);
    expect(ruleRows(row.built, "Vendors")).toEqual(["EXAMPLE CAFE||||Yes|Yes|"]);
  });

  it("turns a row with only the flag on again, and is no refusal when somebody set the flag since", async () => {
    const off = { "Bank text starts with": "EXAMPLE CAFE", "Don't offer again": "Yes", "Turned off on": "01.10.2026" };
    const world = await offered({ category: "Supplies" }, CAFE, { rules: { Vendors: [off] } });
    await stop(world);
    expect(ruleRows(world.built, "Vendors")).toEqual(["EXAMPLE CAFE|||||Yes|"]);
    // What was turned off with the row stays off.
    const never = { ...off, "Don't offer again": "", "Never send to Claude": "Yes" };
    const sent = await offered({ category: "Supplies" }, CAFE, { rules: { Vendors: [never] } });
    await stop(sent);
    expect(ruleRows(sent.built, "Vendors")).toEqual(["EXAMPLE CAFE|||||Yes|"]);
    const other = await offered({ category: "Supplies" });
    add(other.built, ["Example Cafe", "", "", "", "", "Yes"].slice(0, 6));
    expect(await stop(other)).toEqual({ status: 200, body: { saved: true } });
  });

  it("keeps a problem when it fails, as taking an offer does, and none for a refusal", async () => {
    const world = await offered({ category: "Supplies" });
    const { built } = world;
    const before = all(built);
    built.fakes.whoAmI = () => Promise.reject(new Error("Google is down"));
    for (const [answer, click] of [
      [await stop(world), "Stopping rule offers"],
      [await take(world), "Taking a rule offer"],
    ] as const) {
      expect(answer).toEqual({ status: 502, body: { error: expect.any(String), problemId: expect.any(String) } });
      const { problemId } = answer.body as OfferRefused;
      expect(await reportOn(built, problemId!)).toMatch(new RegExp(`^Where: ${click}$`, "m"));
    }
    expect([all(built), problemsOf(built).length]).toEqual([before, 2]);
    const refused = await offered({ category: "Supplies" });
    plantSupportRun(refused.built.fakes);
    expect((await stop(refused)).body).not.toHaveProperty("problemId");
    expect(problemsOf(refused.built)).toEqual([]);
  });

  it("refuses a bank text that is blank", async () => {
    const answer = await stop(await offered({ category: "Supplies" }), { bankText: " " });
    expect(answer).toMatchObject({ status: 422, body: { error: "Fill in Bank text starts with." } });
  });
});

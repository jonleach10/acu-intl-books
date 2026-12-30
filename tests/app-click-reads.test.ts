// What a click reads of Google Sheets, and its first request, which has the tool spreadsheet's tabs that it looks at first
// (src/app/server/opening-read.ts): how many reads each kind of click takes, that each tab of the request is used once, and
// that a change made at any moment of a click is seen as it was when each tab was a request of its own. Through the app's
// routes on the fakes. Made-up data.

import { describe, expect, it, vi } from "vitest";
import type {
  ItemDetail,
  LineOffer,
  RuleChangeBody,
  RuleOfferAnswer,
  RulesView,
  ScanDetail,
  UndoPreview,
} from "../src/app/api";
import { LINE_CHANGED } from "../src/app/server/lines";
import { EVERY_CLICK_OPENS, OpeningRead } from "../src/app/server/opening-read";
import { NO_LOCK_TAB } from "../src/app/server/runs";
import { setLine } from "../src/app/server/set-line";
import { NOTHING_SAVED, notYetMs } from "../src/app/server/single-action";
import { cell } from "../src/sandbox/fakes/sheets";
import { FINANCE_SHEETS_TAB } from "../src/shared/finance-sheets/list";
import { bankLineKey } from "../src/shared/items/key";
import { ITEM_COLUMNS, ITEMS_TAB } from "../src/shared/items/line";
import type { SheetsPorts } from "../src/shared/ports";
import { RULE_BOOK_TABS } from "../src/shared/rules/load";
import { VENDORS_HEADERS } from "../src/shared/rules/tabs";
import { RUN_LOCK_HEADERS, RUN_LOCK_TAB } from "../src/shared/run-lock/record";
import { CATEGORIES_HEADERS, CATEGORIES_TAB, SETTINGS_TAB } from "../src/shared/settings";
import type { CellInfo } from "../src/shared/sheet-cells";
import {
  type Built,
  buildApp,
  demoFakes,
  FINANCE,
  freeLockTab,
  get,
  plantSupportRun,
  post,
  PROGRAM,
  TOOL,
} from "./helpers/app-context";
import {
  askOffer,
  bank,
  CATEGORY,
  HEADERS,
  itemLines,
  lineApp,
  linePath,
  OCTOBER,
  proposalOn,
  readLine,
  recordLines,
  subject,
} from "./helpers/line-app";
import { logRows } from "./helpers/log-rows";
import {
  BAKERY,
  BOOKS,
  FOLDERS,
  itemIdFor,
  itemOn as itemOnFile,
  OCTOBER as RECEIPTS_OCTOBER,
  receiptsApp,
  UNKNOWN_SHOP,
} from "./helpers/receipts-app";
import { countRequests } from "./helpers/requests";
import { listSheets, placeTestCopies } from "./helpers/settings";

type Years = 1 | 2;
const NEXT = "demo-2027";
const UNSURE = 3;
const day = (n: number): string => `${String(n).padStart(2, "0")}.10.2026`;
/** The bank line on row n + 1. */
const at = (n: number) => subject(day(n), 444);
const CAFE = { "Bank text starts with": "EXAMPLE CAFE", Vendor: "Example Cafe", Category: "Supplies" };
const ADD_CAFE = { do: "add", tab: "Vendors", fields: CAFE } as const satisfies RuleChangeBody;
const OPENED = [...EVERY_CLICK_OPENS, ...RULE_BOOK_TABS, ITEMS_TAB];

const json = async <T>(answer: Promise<Response>): Promise<T> => (await (await answer).json()) as T;

/** The fakes with 2026's finance sheet in the list, or 2027's too, with the same month there. */
async function sheetsOf(years: Years, on = demoFakes()) {
  if (years === 1) return on;
  placeTestCopies(on.fakes.drive, PROGRAM, NEXT);
  await listSheets(on.fakes, TOOL, [2027, NEXT], [2026, FINANCE]);
  const lines = [bank("01.10.2027", "Example Shop", "€4.44", "Travel")];
  await on.fakes.sheet(NEXT).addTab("(10) October 2027", [HEADERS.map((h) => cell(h)), ...lines]);
  return on;
}

/** Five lines with the Category Travel and the cafe's with none, on row 7. The second has an open proposal of a rule's. */
async function lines(years: Years = 1): Promise<Built> {
  const built = await lineApp({
    on: await sheetsOf(years),
    lines: [
      ...[1, 2, 3, 4, 5].map((n) => bank(day(n), "Example Shop", "€4.44", "Travel")),
      bank(day(6), "Example Cafe", "€4.44"),
    ],
    items: [proposalOn(at(2), "Category", "Travel", "Supplies"), itemOnFile(UNSURE, "scan-1")],
  });
  // The import record says that the cafe was paid, so its rule has a Category for the line.
  await recordLines(built, OCTOBER, [bank(day(6), "Example Cafe", "€4.44")], TOOL);
  return built;
}

const setTo = async (built: Built, n: number, category: string, seen?: string) => {
  const body = { seen: seen ?? (await readLine(built, at(n))).seen, category };
  return () => post(built.app, `${linePath(at(n))}/category`, body);
};
const shows = (built: Built, n: number): string => built.fakes.sheet(FINANCE).tab(OCTOBER).grid[n]![CATEGORY]!.text;

/** Every request from now on, by name; `before` runs as each is sent. */
async function watched(built: Built, before: (nth: number, name: string) => void = () => {}): Promise<string[]> {
  const logId = await built.fakes.drive.findSpreadsheet(built.toolFolder, "Log 2026");
  const names = { [FINANCE]: "finance", [NEXT]: "2027's", [TOOL]: "tool", ...(logId ? { [logId]: "log" } : {}) };
  const { names: sent } = countRequests(built.fakes, names);
  const push = sent.push.bind(sent);
  sent.push = (name: string) => {
    before(sent.length, name);
    return push(name);
  };
  return sent;
}
const readsIn = (names: readonly string[]): string[] =>
  names.filter((name) => /^(finance|2027's|tool|log) (?!batchUpdate|writeCells)/.test(name));

/** The reads of each kind of click, with the log and the folders there and Settings read before. */
async function countsOf(years: Years): Promise<Record<string, number>> {
  const counts: Record<string, number> = {};
  const counting = async (names: string[], what: string, click: () => Promise<Response>): Promise<Response> => {
    names.length = 0;
    const res = await click();
    expect([what, res.status]).toEqual([what, 200]);
    counts[what] = readsIn(names).length;
    return res;
  };
  const undoing = async (built: Built, names: string[], what: string, change: string) => {
    const path = `/api/undo/changes/${change}`;
    const look = await counting(names, `the look at the undo of ${what}`, () => get(built.app, path));
    const { digest } = (await look.json()) as UndoPreview;
    await counting(names, `the undo of ${what}`, () => post(built.app, path, { digest }));
  };
  const changeOf = async (res: Response): Promise<string> => ((await res.json()) as { change: string }).change;

  const built = await lines(years);
  await (
    await setTo(built, 5, "Books")
  )(); // Makes the log.
  const names = await watched(built);
  const save = await counting(names, "a bank line's save", await setTo(built, 1, "Books"));
  await undoing(built, names, "a save", await changeOf(save));
  await counting(names, "a save that closes an item", await setTo(built, 2, "Books"));
  const item = `/api/items/${itemIdFor(UNSURE, "scan-1")}`;
  const { seen } = await json<ItemDetail>(get(built.app, item));
  await counting(names, "a label", () => post(built.app, `${item}/label`, { seen, label: "Ask Someone" }));
  const { digest } = await json<{ digest: string }>(post(built.app, "/api/rules/preview", ADD_CAFE));
  const rule = () => post(built.app, "/api/rules/change", { ...ADD_CAFE, digest });
  const added = await counting(names, "a rule's change that fills a line", rule);
  expect(shows(built, 6)).toBe("Supplies");
  await undoing(built, names, "a rule's change", await changeOf(added));
  const offerOn = async (n: number, category: string): Promise<string> => {
    expect((await (await setTo(built, n, category))()).status).toBe(200);
    const { offer } = await json<RuleOfferAnswer>(askOffer(built, at(n), { category }));
    return `/api/offers/${offer!.id}`;
  };
  const cafes = await offerOn(6, "Supplies");
  await counting(names, "taking an offer", () => post(built.app, `${cafes}/take`, {}));
  const shops = await offerOn(3, "Books");
  await counting(names, "stopping offers", () => post(built.app, `${shops}/stop`, {}));

  const w = await receiptsApp();
  await sheetsOf(years, w);
  for (const path of FOLDERS.others) w.fakes.drive.addPath(path);
  const ids = [BOOKS, BAKERY, UNKNOWN_SHOP].map((says, i) => w.put(FOLDERS.inbox, `${i}.pdf`, says));
  const [books, bakery, paper] = ids as [string, string, string];
  await w.items(ids.map((id) => itemOnFile(UNSURE, id)));
  w.ctx.receipts!.changed = () => undefined; // The page's own look after a click isn't the click's.
  const filing = async (id: string, date: string, cents: number) => {
    const line = { year: 2026, key: `row:${RECEIPTS_OCTOBER}|${date}|${cents}|1` };
    const { offer } = await w.ok<LineOffer>(`/api/scans/${id}/offer?year=2026&key=${encodeURIComponent(line.key)}`);
    return () => post(w.app, `/api/scans/${id}/file`, { line, mark: offer!.mark });
  };
  expect((await (await filing(books, "06.10.2026", 2000))()).status).toBe(200); // Makes the log.
  const asked = await watched(w);
  const filed = await counting(asked, "a filing", await filing(bakery, "05.10.2026", 1400));
  await undoing(w, asked, "a filing", await changeOf(filed));
  const { mark } = (await w.ok<ScanDetail>(`/api/scans/${paper}`)).aside!;
  const aside = () => post(w.app, `/api/scans/${paper}/set-aside`, { reason: "not-a-receipt", mark });
  await counting(asked, "setting aside", aside);
  return counts;
}

// Google allows a person 60 a minute.
describe("the reads of Google Sheets that a click takes", () => {
  it("are as many as here, with one year's finance sheet open and with two", async () => {
    expect({ "one year": await countsOf(1), "two years": await countsOf(2) }).toEqual({
      "one year": {
        "a bank line's save": 9,
        "a save that closes an item": 12,
        "the look at the undo of a save": 4,
        "the undo of a save": 14,
        "a label": 8,
        "a rule's change that fills a line": 15,
        "the look at the undo of a rule's change": 6,
        // One to see whether the rule left a proposal open.
        "the undo of a rule's change": 23,
        "taking an offer": 12,
        "stopping offers": 9,
        "a filing": 16,
        "the look at the undo of a filing": 6,
        "the undo of a filing": 21,
        "setting aside": 9,
      },
      "two years": {
        "a bank line's save": 11,
        "a save that closes an item": 14,
        "the look at the undo of a save": 5,
        "the undo of a save": 17,
        "a label": 9,
        "a rule's change that fills a line": 18,
        "the look at the undo of a rule's change": 7,
        "the undo of a rule's change": 26,
        "taking an offer": 14,
        "stopping offers": 9,
        "a filing": 18,
        "the look at the undo of a filing": 7,
        "the undo of a filing": 24,
        "setting aside": 11,
      },
    });
  });
});

describe("the first request of a click", () => {
  it("has every tab of the tool spreadsheet that a bank line's save looks at first, and each later look is its own", async () => {
    const built = await lines();
    const click = await setTo(built, 2, "Books");
    const tool = built.fakes.sheet(TOOL);
    const opened = vi.spyOn(tool, "readTabs");
    const names = await watched(built);
    expect((await click()).status).toBe(200);
    expect(opened.mock.calls).toEqual([[OPENED]]);
    const ofTool = names.filter((name) => name.startsWith("tool "));
    // Beside the spreadsheet's name and tabs, before any answer.
    expect(ofTool.slice(0, 2).sort()).toEqual(["tool overview", "tool readTabs"]);
    // The second look at the lock, then the item: found again, and compared just before its write.
    expect(ofTool.slice(2)).toEqual([
      `tool readCells ${RUN_LOCK_TAB}`,
      `tool readCells ${ITEMS_TAB}`,
      "tool listTabs",
      `tool readCells ${ITEMS_TAB}`,
      "tool batchUpdate",
    ]);
  });

  it("asks for no tab that an action doesn't look at", async () => {
    const built = await lines();
    const { digest } = await json<{ digest: string }>(post(built.app, "/api/rules/preview", ADD_CAFE));
    const opened = vi.spyOn(built.fakes.sheet(TOOL), "readTabs");
    expect((await post(built.app, "/api/rules/change", { ...ADD_CAFE, digest })).status).toBe(200);
    expect(opened.mock.calls).toEqual([[[...EVERY_CLICK_OPENS, ...RULE_BOOK_TABS]]]);
  });

  it.each(["take", "stop"])("has the rules for an offer's %s", async (act) => {
    const built = await lines();
    expect((await (await setTo(built, 6, "Supplies"))()).status).toBe(200);
    const { offer } = await json<RuleOfferAnswer>(askOffer(built, at(6), { category: "Supplies" }));
    const opened = vi.spyOn(built.fakes.sheet(TOOL), "readTabs");
    expect((await post(built.app, `/api/offers/${offer!.id}/${act}`, {})).status).toBe(200);
    expect(opened.mock.calls[0]).toEqual([[...EVERY_CLICK_OPENS, ...RULE_BOOK_TABS]]);
  });

  it("isn't sent for a receipt from the line while an offer is being taken", async () => {
    const built = await lines();
    expect((await (await setTo(built, 6, "Supplies"))()).status).toBe(200);
    const { offer } = await json<RuleOfferAnswer>(askOffer(built, at(6), { category: "Supplies" }));
    expect(notYetMs(built.ctx)).toBe(0);
    let during = 0;
    await watched(built, () => void (during ||= notYetMs(built.ctx)));
    expect((await post(built.app, `/api/offers/${offer!.id}/take`, {})).status).toBe(200);
    expect(during).toBeGreaterThan(0);
    await vi.waitFor(() => expect(notYetMs(built.ctx)).toBe(0));
  });

  it("isn't there for the first click after a start, which writes the same", async () => {
    const built = await lines();
    const { seen } = await readLine(built, at(1));
    const started = buildApp({ on: built });
    const opened = vi.spyOn(built.fakes.sheet(TOOL), "readTabs");
    // Not by the route: it reads Settings itself, so there the last read is seldom missing.
    expect((await setLine(started.ctx, bankLineKey(at(1)), { seen, category: "Books" })).status).toBe(200);
    expect(opened.mock.calls).toEqual([[RULE_BOOK_TABS]]);
    expect(shows(built, 1)).toBe("Books");
  });

  it("isn't there either when the click's own look at the items fails after a start, and nothing is changed", async () => {
    const built = await lines();
    const { seen } = await readLine(built, at(2));
    const { ctx } = buildApp({ on: built });
    const tool = built.fakes.sheet(TOOL);
    const readCells = tool.readCells.bind(tool);
    tool.readCells = async (title, range) => {
      if (title === ITEMS_TAB) throw new Error("Sheets is down");
      return readCells(title, range);
    };
    const { status, body } = await setLine(ctx, bankLineKey(at(2)), { seen, category: "Books" });
    expect([status, (body as { error: string }).error]).toEqual([502, expect.stringContaining(NOTHING_SAVED)]);
    expect(await written(built)).toEqual(NOTHING);
  });

  it("goes out when the click has its turn: a second one sees what the first wrote", async () => {
    const built = await lines();
    const [first, second] = [await setTo(built, 1, "Books"), await setTo(built, 1, "Supplies")];
    const names = await watched(built);
    const answers = await Promise.all([first(), second()]);
    expect(answers.map((res) => res.status)).toEqual([200, 409]);
    expect([shows(built, 1), await answers[1]!.json()]).toEqual([
      "Books",
      expect.objectContaining({ error: LINE_CHANGED }),
    ]);
    const openings = names.flatMap((name, i) => (name === "tool readTabs" ? [i] : []));
    expect(openings[1]).toBeGreaterThan(names.lastIndexOf("finance batchUpdate"));
  });

  it("of a second click has the item as the first left it", async () => {
    const built = await lines();
    const item = `/api/items/${itemIdFor(UNSURE, "scan-1")}`;
    const { seen } = await json<ItemDetail>(get(built.app, item));
    const label = (to: string) => post(built.app, `${item}/label`, { seen, label: to });
    const answers = await Promise.all([label("Ask Someone"), label("Waiting for the Vendor")]);
    expect(answers.map((res) => res.status)).toEqual([200, 409]);
    expect(itemLines(built)[1]!.Label).toBe("Ask Someone");
  });
});

/** What a change made as each request is sent does to a click: `until` is the last request that has to see it. */
async function atEachMoment(
  build: () => Promise<{ built: Built; click: () => Promise<Response> }>,
  change: (built: Built) => void,
  until: (names: readonly string[]) => number,
  expected: (built: Built, res: Response) => unknown,
): Promise<number> {
  const plain = await build();
  const whole = await watched(plain.built);
  expect((await plain.click()).status).toBe(200);
  const last = until(whole);
  expect(last).toBeGreaterThanOrEqual(0);
  for (let nth = 0; nth <= last; nth++) {
    const { built, click } = await build();
    await watched(built, (n) => void (n === nth && change(built)));
    const res = await click();
    try {
      await expected(built, res);
    } catch (err) {
      throw new Error(`A change as request ${nth} was sent (${whole[nth]})`, { cause: err });
    }
  }
  return last;
}

const written = async ({ fakes, toolFolder }: Built) => ({
  finance: fakes.sheet(FINANCE).batches.length + fakes.sheet(FINANCE).writes.length,
  tool: fakes.sheet(TOOL).batches.length + fakes.sheet(TOOL).writes.length,
  log: (await logRows(fakes, toolFolder)).length,
});
const NOTHING = { finance: 0, tool: 0, log: 0 };

describe("a change at any moment of a click", () => {
  const save = async () => {
    const built = await lines();
    return { built, click: await setTo(built, 2, "Books") };
  };
  const [FIRST, SECOND] = ["tool readTabs", `tool readCells ${RUN_LOCK_TAB}`];
  /** The last of these that is sent before the write of this name. */
  const lastBefore = (read: string, write: string) => (names: readonly string[]) =>
    names.lastIndexOf(read, names.indexOf(write));

  it("a run that starts, up to the second look at the lock: refused, naming it, and nothing is written", async () => {
    const until = (names: readonly string[]) => names.lastIndexOf(SECOND);
    const last = await atEachMoment(
      save,
      ({ fakes }) => plantSupportRun(fakes),
      until,
      async (built, res) => {
        expect([res.status, await res.json()]).toEqual([409, expect.objectContaining({ runGoing: true })]);
        expect(await written(built)).toEqual(NOTHING);
      },
    );
    // There are moments between the two looks.
    expect(last).toBeGreaterThan(5);
  });

  it("a run that ends after the first request: the click is refused all the same", async () => {
    const { built, click } = await save();
    plantSupportRun(built.fakes);
    const tool = built.fakes.sheet(TOOL);
    const readTabs = tool.readTabs.bind(tool);
    tool.readTabs = async (titles) => {
      const tabs = await readTabs(titles);
      tool.tab(RUN_LOCK_TAB).grid = freeLockTab();
      return tabs;
    };
    expect((await click()).status).toBe(409);
    expect(await written(built)).toEqual(NOTHING);
  });

  it("Settings that need fixing, or a Category turned off, up to the first request: refused", async () => {
    const turnOff = ({ fakes }: Built) => {
      const { grid } = fakes.sheet(TOOL).tab(CATEGORIES_TAB);
      const row = grid.find((r) => r[0]!.text === "Books")!;
      row[CATEGORIES_HEADERS.indexOf("Turned off on")] = cell("01.10.2026");
    };
    const noSigner = ({ fakes }: Built) =>
      void (fakes
        .sheet(TOOL)
        .tab(SETTINGS_TAB)
        .grid.find((r) => r[0]!.text === "Signer")![1] = cell(""));
    for (const change of [turnOff, noSigner])
      await atEachMoment(
        save,
        change,
        (names) => names.indexOf(FIRST),
        async (built, res) => {
          expect(res.status).toBe(422);
          expect(await written(built)).toEqual(NOTHING);
        },
      );
  });

  it("the line's Category typed by hand, up to the compare just before the write: it stays", async () => {
    await atEachMoment(
      save,
      ({ fakes }) => void (fakes.sheet(FINANCE).tab(OCTOBER).grid[2]![CATEGORY] = cell("Supplies")),
      lastBefore(`finance readCells ${OCTOBER}`, "finance batchUpdate"),
      async (built, res) => {
        expect([res.status, shows(built, 2)]).toEqual([409, "Supplies"]);
        expect(await written(built)).toEqual(NOTHING);
      },
    );
  });

  it("the item closed by hand, up to the compare just before its write: what was typed stays", async () => {
    const HOW = ITEM_COLUMNS.indexOf("How");
    await atEachMoment(
      save,
      ({ fakes }) => void (fakes.sheet(TOOL).tab(ITEMS_TAB).grid[1]![HOW] = cell("By hand")),
      lastBefore(`tool readCells ${ITEMS_TAB}`, "tool batchUpdate"),
      (built) => expect(itemLines(built)[0]!.How).toBe("By hand"),
    );
  });

  describe("a rule's own row, up to the compare just before the write: what was typed stays", () => {
    const VENDOR = VENDORS_HEADERS.indexOf("Vendor");
    const typed = ({ fakes }: Built) =>
      void (fakes.sheet(TOOL).tab("Vendors").grid[1]![VENDOR] = cell("Typed by hand"));
    const stays = (built: Built, res: Response) => {
      expect([res.status, built.fakes.sheet(TOOL).tab("Vendors").grid[1]![VENDOR]!.text]).toEqual([
        409,
        "Typed by hand",
      ]);
    };
    const edit = async () => {
      const built = await lines();
      const view = await json<Extract<RulesView, { state: "ready" }>>(get(built.app, "/api/rules"));
      const { id, shows: now } = view.vendors[0]!;
      const rule = { id: id!, shows: now };
      const change = { do: "edit", tab: "Vendors", rule, fields: { Vendor: "Example Bookshop" } } as const;
      const { digest } = await json<{ digest: string }>(post(built.app, "/api/rules/preview", change));
      return { built, click: () => post(built.app, "/api/rules/change", { ...change, digest }) };
    };
    const until = lastBefore("tool readCells Vendors", "tool batchUpdate");

    it("a change to it", async () => {
      await atEachMoment(edit, typed, until, stays);
    });

    it("the undo of one", async () => {
      const undo = async () => {
        const { built, click } = await edit();
        const { change } = await json<{ change: string }>(click());
        const path = `/api/undo/changes/${change}`;
        const { digest } = await json<UndoPreview>(get(built.app, path));
        return { built, click: () => post(built.app, path, { digest }) };
      };
      await atEachMoment(undo, typed, lastBefore("tool readCells Vendors", "tool writeCells"), stays);
    });
  });
});

describe("a first request that Google doesn't answer as it should", () => {
  /** The same save with Settings read before, and as the first click after a start, when each tab is a request of its own. */
  async function both(change: (built: Built) => void) {
    const answers = [];
    for (const isFirst of [false, true]) {
      const built = await lines();
      const { seen } = await readLine(built, at(2));
      const { ctx } = isFirst ? buildApp({ on: built }) : built;
      change(built);
      const res = await setLine(ctx, bankLineKey(at(2)), { seen, category: "Books" });
      const body = res.body as { error: string; problemId?: string };
      expect(await written(built)).toEqual(NOTHING);
      answers.push({ status: res.status, error: body.error, isProblem: body.problemId !== undefined });
    }
    return answers;
  }

  it.each([SETTINGS_TAB, FINANCE_SHEETS_TAB, RUN_LOCK_TAB, ITEMS_TAB, "Vendors", CATEGORIES_TAB])(
    "since the %s tab was renamed or taken away: refused, in the same words as before",
    async (title) => {
      for (const change of [
        ({ fakes }: Built) => void (fakes.sheet(TOOL).tab(title).title = "Renamed"),
        ({ fakes }: Built) => {
          const tool = fakes.sheet(TOOL);
          tool.tabs = tool.tabs.filter((t) => t.title !== title);
        },
      ]) {
        const [later, first] = await both(change);
        expect(later).toEqual(first);
        expect(later!.status).toBe(422);
        if (title === RUN_LOCK_TAB) expect(later!.error).toBe(NO_LOCK_TAB);
      }
    },
  );

  it.each([
    ["its limit is used up", 429, "Quota exceeded"],
    ["this account has no access", 403, "The caller does not have permission"],
    ["it is down", 503, "The service is currently unavailable"],
    ["it gives no answer", undefined, "socket hang up"],
  ])("since %s: refused in the words of before, and none of its tabs is asked for again", async (_, status, says) => {
    const failing = async (): Promise<never> => {
      throw Object.assign(new Error(says), status === undefined ? { code: "ECONNRESET" } : { status });
    };
    const [later, first] = await both(({ fakes }) => {
      fakes.sheet(TOOL).readTabs = failing;
      const readCells = fakes.sheet(TOOL).readCells.bind(fakes.sheet(TOOL));
      fakes.sheet(TOOL).readCells = (title, range) => (title === SETTINGS_TAB ? failing() : readCells(title, range));
    });
    expect(later).toEqual(first);
    expect(later).toMatchObject({ status: 422, isProblem: true });

    const built = await lines();
    const click = await setTo(built, 2, "Books");
    built.fakes.sheet(TOOL).readTabs = failing;
    const names = await watched(built);
    expect((await click()).status).toBe(422);
    // The wrapper waits for the limit a minute, each time it is asked.
    expect(names.filter((name) => name.startsWith("tool ")).sort()).toEqual(["tool overview", "tool readTabs"]);
    expect(await written(built)).toEqual(NOTHING);
  });

  it.each<[string, (grid: CellInfo[][]) => CellInfo[][]]>([
    ["without the record's row", (grid) => grid.slice(0, 1)],
    ["with a heading missing", ([header, ...rows]) => [header!.map((c, i) => (i === 7 ? cell("") : c)), ...rows]],
    ["with no heading at all", (grid) => grid.slice(1)],
    ["with nothing in it", () => []],
    ["with a record that names no run", ([header, , ...rest]) => [header!, [cell(""), cell("Support S")], ...rest]],
  ])("with a lock %s: the lock is read by itself, and a run that holds it is seen", async (_, cut) => {
    const built = await lines();
    const click = await setTo(built, 2, "Books");
    plantSupportRun(built.fakes);
    const tool = built.fakes.sheet(TOOL);
    const readTabs = tool.readTabs.bind(tool);
    tool.readTabs = async (titles) =>
      (await readTabs(titles)).map((t) => (t.title === RUN_LOCK_TAB ? { ...t, cells: cut(t.cells) } : t));
    const names = await watched(built);
    const res = await click();
    expect([res.status, await res.json()]).toEqual([409, expect.objectContaining({ runGoing: true })]);
    expect(names.filter((name) => name === `tool readCells ${RUN_LOCK_TAB}`)).toHaveLength(1);
    expect(await written(built)).toEqual(NOTHING);
  });
});

describe("OpeningRead", () => {
  const ID = "tool";
  const TABS = [SETTINGS_TAB, FINANCE_SHEETS_TAB, RUN_LOCK_TAB, "Vendors", "Tags", ITEMS_TAB];
  const lockRows = [RUN_LOCK_HEADERS.map((h) => cell(h)), []];
  const cellsOf = (title: string, from: string) => [...(title === RUN_LOCK_TAB ? lockRows : []), [cell(from)]];
  function opened(answer?: Promise<never>) {
    const asked: string[] = [];
    const sheets = {
      overview: async () => ({ name: "", tabs: [] }),
      listTabs: async () => [],
      readCells: async (title: string) => (asked.push(title), cellsOf(title, "asked")),
      readTabs: async (titles: readonly string[]) => {
        asked.push(titles.join("+"));
        return titles.map((title) => ({ title, cells: cellsOf(title, "asked") }));
      },
    } as unknown as SheetsPorts;
    const tabs = TABS.map((title) => ({ title, cells: cellsOf(title, "opened") }));
    return { opening: new OpeningRead(ID, TABS, answer ?? Promise.resolve(tabs)), sheets, asked };
  }
  const from = (cells: CellInfo[][]) => cells.at(-1)![0]!.text;

  it("hands out each tab once, to the look it is for, and the second look asks", async () => {
    for (const title of TABS) {
      const { opening, sheets, asked } = opened();
      const own = title === RUN_LOCK_TAB ? "forLock" : TABS.indexOf(title) < 2 ? "forSettings" : "forCheck";
      // The looks of the others get none of it, and leave it where it is.
      for (const other of (["forSettings", "forLock", "forCheck"] as const).filter((o) => o !== own))
        expect([title, from(await opening[other](sheets, ID).readCells(title))]).toEqual([title, "asked"]);
      const look = () => opening[own](sheets, ID).readCells(title);
      // Two at once are a first look and a second.
      const both = await Promise.all([look(), look()]);
      expect([title, both.map(from), from(await look())]).toEqual([title, ["opened", "asked"], "asked"]);
      expect(asked).toEqual([title, title, title, title]);
    }
  });

  it("is only for its own spreadsheet", async () => {
    const { opening, sheets } = opened();
    for (const own of ["forSettings", "forLock", "forCheck"] as const)
      expect(opening[own](sheets, "another")).toBe(sheets);
  });

  it("gives several tabs together only when none was looked at, and takes a look at a part as a look", async () => {
    const one = opened();
    const check = one.opening.forCheck(one.sheets, ID);
    expect((await check.readTabs(["Vendors", "Tags"])).map((t) => [t.title, from(t.cells)])).toEqual([
      ["Vendors", "opened"],
      ["Tags", "opened"],
    ]);
    const other = opened();
    const next = other.opening.forCheck(other.sheets, ID);
    expect(from(await next.readCells("Tags", "A1:B2"))).toBe("asked");
    expect((await next.readTabs(["Vendors", "Tags"])).map((t) => from(t.cells))).toEqual(["asked", "asked"]);
    expect(from(await next.readCells("Vendors"))).toBe("asked");
  });

  it("has nothing left once it is dropped, and only the others' tabs once the check is done", async () => {
    const { opening, sheets } = opened();
    opening.dropForCheck();
    expect(from(await opening.forCheck(sheets, ID).readCells(ITEMS_TAB))).toBe("asked");
    expect(from(await opening.forSettings(sheets, ID).readCells(SETTINGS_TAB))).toBe("opened");
    opening.drop();
    expect(from(await opening.forLock(sheets, ID).readCells(RUN_LOCK_TAB))).toBe("asked");
    expect(from(await opening.forSettings(sheets, ID).readCells(FINANCE_SHEETS_TAB))).toBe("asked");
  });

  it("lets each look ask for itself when a tab isn't there, and else fails each with the one failure", async () => {
    const gone = opened(Promise.reject(Object.assign(new Error("Unable to parse range"), { status: 400 })));
    expect(from(await gone.opening.forCheck(gone.sheets, ID).readCells(ITEMS_TAB))).toBe("asked");
    const spent = opened(Promise.reject(Object.assign(new Error("Quota exceeded"), { status: 429 })));
    await expect(spent.opening.forCheck(spent.sheets, ID).readCells(ITEMS_TAB)).rejects.toThrow("Quota exceeded");
    await expect(spent.opening.forLock(spent.sheets, ID).readCells(RUN_LOCK_TAB)).rejects.toThrow("Quota exceeded");
    expect(spent.asked).toEqual([]);
  });
});

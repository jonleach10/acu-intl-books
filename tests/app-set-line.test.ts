// Setting, changing and clearing a bank line's Category and Tag, with what goes with it on the Needs attention tab, and its
// undo. The tests call it as its route does, and one goes through the route (tests/app-single-action.test.ts says what may
// reach it). Made-up data; every IBAN is DE00.

import { OAuth2Client } from "google-auth-library";
import { afterEach, describe, expect, it } from "vitest";
import type { ItemDetail, ItemRefused, LineBody, MonthsView, UndoPreview } from "../src/app/api";
import { ITEM_SAYS } from "../src/app/server/items";
import { LINE_CHANGED, NO_CATEGORIES_TO_CHOOSE } from "../src/app/server/lines";
import { NO_LOCK_TAB } from "../src/app/server/runs";
import { NOTHING_SAVED } from "../src/app/server/single-action";
import { NOT_A_LINE_SET, setLine } from "../src/app/server/set-line";
import { LINE_TWICE, TYPED_IN_ITS_LINE } from "../src/app/server/stored-items";
import { cell } from "../src/sandbox/fakes/sheets";
import { googleClients } from "../src/shared/google/clients";
import { Sheets } from "../src/shared/google/sheets";
import { bankLineKey, formatKey, itemIdOf, type RowSubject } from "../src/shared/items/key";
import { KINDS } from "../src/shared/items/kinds";
import { ITEM_COLUMNS, ITEMS_TAB, type LineToWrite } from "../src/shared/items/line";
import { RUN_LOCK_TAB } from "../src/shared/run-lock/record";
import { withLog } from "../src/shared/write-path/run";
import { startGoogleStandIn } from "./google-stand-in";
import {
  ADMIN,
  atLook,
  type Built,
  demoFakes,
  events,
  FINANCE,
  get,
  plantSupportRun,
  post,
  PROGRAM,
  readLog,
  TOOL,
} from "./helpers/app-context";
import {
  bank,
  BOOKS,
  CATEGORY,
  HEADERS,
  itemLines,
  itemOn,
  KIOSK,
  type LineApp,
  lineApp,
  linePath,
  OCTOBER,
  proposalOn,
  readLine,
  subject,
  TAG,
} from "./helpers/line-app";
import { logRows } from "./helpers/log-rows";
import { problemsOf, reportOn } from "./helpers/problem-report";
import { CATEGORIES } from "./helpers/rule-tabs";
import { listSheets, placeTestCopies } from "./helpers/settings";

const IBAN = "DE00123456781234567890";
const DONE = { status: 200, body: { saved: true } };
const NO_CATEGORY = 7;
const NO_RECEIPT_YET = KINDS.get(1)!.says!;

type Asked = Omit<LineBody, "seen">;
/** A save on the line as it is now, or as the screen `seen` stands for showed it. It drops the kept reads, as a request does. */
const saveNaming = async (built: Built, on: RowSubject, asked: Asked, seen?: string) => {
  const body = { ...asked, seen: seen ?? (await readLine(built, on)).seen };
  return built.ctx.lineReads.whileChanging(() => setLine(built.ctx, bankLineKey(on), body));
};
/** The same, without the Change it names, which has tests of its own. */
async function save(...args: Parameters<typeof saveNaming>) {
  const { status, body } = await saveNaming(...args);
  const rest = { ...body };
  if ("saved" in rest) delete rest.change;
  return { status, body: rest };
}

const grid = ({ fakes }: Built) => fakes.sheet(FINANCE).tab(OCTOBER).grid;
/** The line's Category and Tag cells, by the sheet's row number. */
const shows = (built: Built, row: number): string[] => [CATEGORY, TAG].map((c) => grid(built)[row - 1]![c]!.text);
const put = (built: Built, row: number, col: number, text: string): void =>
  void (grid(built)[row - 1]![col] = cell(text));
const logged = async ({ fakes, toolFolder }: Built) =>
  (await logRows(fakes, toolFolder)).filter((r) => r.Kind !== "log made");

/** Nothing was written anywhere, and no log was made. */
async function expectUntouched({ fakes, toolFolder }: Built): Promise<void> {
  for (const id of [FINANCE, TOOL]) expect([fakes.sheet(id).writes, fakes.sheet(id).batches]).toEqual([[], []]);
  expect(await fakes.drive.findSpreadsheet(toolFolder, "Log 2026")).toBeNull();
}

/** Every change in the log, oldest first. */
const changes = async (built: Built): Promise<string[]> =>
  (await readLog(built.fakes, built.toolFolder)).runs.flatMap((r) => r.changes.map((c) => c.id));
/** Reopens a closed item as the screen does: it shows what that undoes, and the admin confirms it. */
async function reopen(built: Built, id: string): Promise<number> {
  const path = `/api/items/${id}`;
  const { seen } = (await (await get(built.app, path)).json()) as ItemDetail;
  const shown = (await (await post(built.app, `${path}/reopen`, { seen })).json()) as ItemRefused;
  return (await post(built.app, `${path}/reopen`, { seen, digest: shown.undo?.digest })).status;
}

const noCategoryId = (on: RowSubject): string =>
  itemIdOf(formatKey({ kind: NO_CATEGORY, subject: on, fingerprint: null }));
const months = async (built: Built): Promise<MonthsView> =>
  (await (await get(built.app, "/api/months")).json()) as MonthsView;
/** The ID of the one change the log's newest single action made. */
const lastChange = async (built: Built): Promise<string> =>
  (await readLog(built.fakes, built.toolFolder)).runs.at(-1)!.changes.at(-1)!.id;
async function undo(built: Built, change: string): Promise<{ preview: UndoPreview; status: number }> {
  const path = `/api/undo/changes/${change}`;
  const preview = (await (await get(built.app, path)).json()) as UndoPreview;
  return { preview, status: (await post(built.app, path, { digest: preview.digest })).status };
}

describe("a line that a run marked as needing no receipt", () => {
  const DETAILS = HEADERS.indexOf("Details");
  const RECEIPT = HEADERS.indexOf("Receipt");
  const categories = [...CATEGORIES, { Category: "Bank Fees", "Used for": "Debit" }];
  /** One line with the wrong Category Bank Fees, and what is in its Receipt and Details. */
  async function wrong(receipt = "", details = ""): Promise<Built> {
    const line = bank("03.10.2026", "Example Books", "€24.90", "Bank Fees");
    line[RECEIPT] = cell(receipt);
    line[DETAILS] = cell(details);
    return lineApp({ categories, lines: [line] });
  }
  async function marked(): Promise<Built> {
    const built = await wrong();
    const { runId } = (await (await post(built.app, "/api/runs", { kind: "mark-no-receipt" })).json()) as {
      runId: string;
    };
    await events(built.app, runId);
    expect([RECEIPT, DETAILS].map((c) => grid(built)[1]![c]!.text)).toEqual(["N/A", "No receipt needed: bank fee"]);
    return built;
  }
  const october = async (built: Built) => (await months(built)).months[0]!;

  it("asks for a receipt once its Category is put right", async () => {
    const built = await marked();
    expect(await october(built)).toMatchObject({ state: "done", missingAmount: "€0.00" });
    expect(await save(built, BOOKS, { category: "Books" })).toEqual(DONE);
    expect(await october(built)).toMatchObject({ lines: [{ state: "needs-you" }], missingAmount: "€24.90" });
    const [item] = (await months(built)).items.open;
    expect([item!.kindName, item!.line!.missingReceipt, item!.says]).toEqual([
      "Missing Receipt",
      true,
      [NO_RECEIPT_YET, ITEM_SAYS.oldMark],
    ]);
    // Nothing but the Category was written: only a filing replaces the N/A.
    expect([RECEIPT, DETAILS].map((c) => grid(built)[1]![c]!.text)).toEqual(["N/A", "No receipt needed: bank fee"]);
    put(built, 2, RECEIPT, "");
    put(built, 2, DETAILS, "");
    expect((await months(built)).items.open.map((i) => i.says)).toEqual([[NO_RECEIPT_YET]]);
  });

  it("is Done again once that is undone, and asks for both a Category and a receipt while it has neither", async () => {
    const built = await marked();
    await save(built, BOOKS, { category: "" });
    const [item] = (await months(built)).items.open;
    expect([item!.kindName, ...item!.also.map((a) => a.kindName)].sort()).toEqual(["Missing Receipt", "No Category"]);
    expect((await undo(built, await lastChange(built))).status).toBe(200);
    expect(await october(built)).toMatchObject({ state: "done", missingAmount: "€0.00" });
  });

  it("takes the run's N/A back by undo, also once its Category was put right", async () => {
    const built = await marked();
    const mark = await lastChange(built);
    await save(built, BOOKS, { category: "Books" });
    expect((await undo(built, mark)).status).toBe(200);
    expect([RECEIPT, DETAILS].map((c) => grid(built)[1]![c]!.text)).toEqual(["", ""]);
    expect((await months(built)).items.open.map((i) => i.says)).toEqual([[NO_RECEIPT_YET]]);
  });

  it.each([
    ["a space after the N/A", cell("N/A "), cell("No receipt needed: bank fee")],
    ["a space after its note", cell("N/A"), cell("No receipt needed: bank fee ")],
    ["a link on its note", cell("N/A"), cell("No receipt needed: bank fee", { links: ["https://example.org"] })],
  ])("asks for a receipt, and says to call support, when somebody put %s", async (_, receipt, details) => {
    const line = bank("04.10.2026", "Example Books", "€22.22", "Books");
    [line[RECEIPT], line[DETAILS]] = [receipt, details];
    const built = await lineApp({ categories, lines: [line] });
    expect((await months(built)).items.open.map((i) => i.says)).toEqual([[NO_RECEIPT_YET, ITEM_SAYS.changedMark]]);
    expect(ITEM_SAYS.changedMark).toMatch(/Call support\.$/);
  });

  it.each(["", "Agreed with the shop", "No receipt needed: the shop has closed"])(
    "stays Done when a person typed the N/A, with %j in Details",
    async (details) => {
      const built = await wrong("N/A", details);
      expect(await save(built, BOOKS, { category: "Books" })).toEqual(DONE);
      expect(await october(built)).toMatchObject({ state: "done", missingAmount: "€0.00" });
    },
  );
});

describe("setting a missing Category", () => {
  it("fills the cell and adds a closed No Category line, as one Change by the admin", async () => {
    const built = await lineApp();
    expect(await save(built, BOOKS, { category: "Books" })).toEqual(DONE);

    expect(shows(built, 2)).toEqual(["Books", ""]);
    const change = await lastChange(built);
    expect(itemLines(built)).toEqual([
      expect.objectContaining({
        Key: `7/${bankLineKey(BOOKS)}`,
        Kind: "7",
        Month: "2026-10",
        What: "Example Books, 03.10.2026, €24.90, October 2026",
        Where: OCTOBER,
        "Resolved by": ADMIN,
        How: "The admin set the Category",
        Change: change,
        "Dismissed because": "",
      }),
    ]);
    expect(Date.parse(itemLines(built)[0]!.Resolved)).toBe(built.fakes.now().getTime());
    const rows = await logged(built);
    expect(new Set(rows.map((r) => [r.Change, r.Person, r.Via, r.Why].join("|")))).toEqual(
      new Set([[change, ADMIN, "app", "The admin set the Category"].join("|")]),
    );
    expect(rows[0]).toMatchObject({
      Where: "Finance sheet",
      Column: "Category",
      "Old value": "",
      "New value": "Books",
      "Row is": "03.10.2026 · Example Books · €24.90",
    });
    expect((await readLog(built.fakes, built.toolFolder)).runs.map((r) => r.kind)).toEqual(["single action"]);
  });

  it("logs before it writes, the finance sheet first", async () => {
    const built = await lineApp();
    await save(built, BOOKS, { category: "Books" });
    const log = await built.fakes.drive.findSpreadsheet(built.toolFolder, "Log 2026");
    expect(built.fakes.spreadsheets.journal.map((e) => e.id).slice(-4)).toEqual([log, FINANCE, log, TOOL]);
  });

  it("shows in the months, the tiles and the item on the next read", async () => {
    const built = await lineApp();
    const counts = async () => {
      const view = await months(built);
      return [view.months[0]!.needsYou, view.year!.needsYou, view.items.open.length];
    };
    expect(await counts()).toEqual([1, 1, 1]);
    await save(built, BOOKS, { category: "Books" });
    expect(await counts()).toEqual([0, 0, 0]);
    const item = (await (await get(built.app, `/api/items/${noCategoryId(BOOKS)}`)).json()) as ItemDetail;
    expect(item.item).toMatchObject({ state: "closed", closedBy: ADMIN, how: "The admin set the Category" });
  });

  it("closes the item's own line when it has one, with its label, and adds none", async () => {
    const built = await lineApp({ items: [itemOn(BOOKS, NO_CATEGORY, { label: "Ask Someone" })] });
    expect(await save(built, BOOKS, { category: "Books" })).toEqual(DONE);
    expect(itemLines(built)).toEqual([
      expect.objectContaining({ Label: "Ask Someone", How: "The admin set the Category", "Resolved by": ADMIN }),
    ]);
  });

  it("adds a new line when an older one was closed, and none beside one a person dismissed", async () => {
    const over = { resolved: "2026-11-01T08:40:00+01:00", resolvedBy: { person: ADMIN } };
    const closed = await lineApp({ items: [itemOn(BOOKS, NO_CATEGORY, { ...over, how: "Earlier" })] });
    await save(closed, BOOKS, { category: "Books" });
    expect(itemLines(closed).map((l) => l.How)).toEqual(["Earlier", "The admin set the Category"]);
    const dismissed = await lineApp({ items: [itemOn(BOOKS, NO_CATEGORY, { ...over, dismissedBecause: "Typed" })] });
    expect(await save(dismissed, BOOKS, { category: "Books" })).toEqual(DONE);
    expect(itemLines(dismissed)).toHaveLength(1);
  });
});

describe("changing and clearing", () => {
  it("sets the Category and Tag as one Change with two cells", async () => {
    const built = await lineApp();
    expect(await save(built, KIOSK, { category: "Supplies", tags: ["Term 1", "Events"] })).toEqual(DONE);
    expect(shows(built, 3)).toEqual(["Supplies", "Events, Term 1"]);
    const rows = await logged(built);
    expect(rows.map((r) => [r.Column, r["Old value"], r["New value"]])).toEqual([
      ["Category", "Travel", "Supplies"],
      ["Tag", "Events", "Events, Term 1"],
    ]);
    expect(new Set(rows.map((r) => r.Change)).size).toBe(1);
    expect(itemLines(built)).toEqual([]);
  });

  it.each<[Asked, string[], string]>([
    [{ category: "" }, ["", "Events"], "The admin cleared the Category"],
    [{ tags: [] }, ["Travel", ""], "The admin cleared the Tag"],
    [{ category: "", tags: [] }, ["", ""], "The admin cleared the Category and Tag"],
    [{ category: "Books", tags: [] }, ["Books", ""], "The admin set the Category and cleared the Tag"],
    [{ tags: ["Term 1"] }, ["Travel", "Term 1"], "The admin set the Tag"],
  ])("%j", async (asked, cells, why) => {
    const built = await lineApp();
    expect(await save(built, KIOSK, asked)).toEqual(DONE);
    expect(shows(built, 3)).toEqual(cells);
    expect(new Set((await logged(built)).map((r) => r.Why))).toEqual(new Set([why]));
    expect(itemLines(built)).toEqual([]);
  });

  it("makes a line whose Category is cleared need the admin", async () => {
    const built = await lineApp();
    await save(built, KIOSK, { category: "" });
    expect((await months(built)).items.open.map((i) => i.id)).toContain(noCategoryId(KIOSK));
  });

  it("writes and logs nothing when nothing changes", async () => {
    const built = await lineApp();
    expect(await save(built, KIOSK, { category: "Travel", tags: ["Events"] })).toEqual(DONE);
    await expectUntouched(built);
  });

  it("takes a tag that only the column's own dropdown has", async () => {
    const built = await lineApp({ tagOptions: ["Field Trip"] });
    expect(await save(built, BOOKS, { tags: ["Field Trip"] })).toEqual(DONE);
    expect(shows(built, 2)).toEqual(["", "Field Trip"]);
  });

  it("shows a Category's name that a line has as its Tag, and takes it off, in a program with no tags", async () => {
    const lines = [
      bank("05.10.2026", "Example Books", "€22.22", "Books", "Supplies"),
      bank("06.10.2026", "Example Kiosk", "€33.33", "Travel"),
    ];
    const built = await lineApp({ lines, tagOptions: ["Books", "Supplies"], rules: { Vendors: [], Tags: [] } });
    const [tagged, other] = [subject("05.10.2026", 2222), subject("06.10.2026", 3333)];
    expect((await readLine(built, tagged)).choices!.tag).toMatchObject({ holds: ["Supplies"], choices: ["Supplies"] });
    expect((await readLine(built, other)).choices!.tag).toBeNull();
    expect(await save(built, tagged, { category: "Travel" })).toEqual(DONE);
    expect(shows(built, 2)).toEqual(["Travel", "Supplies"]);
    expect(await save(built, tagged, { tags: [] })).toEqual(DONE);
    expect(shows(built, 2)).toEqual(["Travel", ""]);
  });
});

describe("a vendor rule's open proposal", () => {
  const proposals = (built: Built) => itemLines(built).map((l) => [l.Resolved !== "", l.How]);

  it("is closed for the column that changes, and one for the other column stays", async () => {
    const items = [proposalOn(KIOSK, "Category", "Travel", "Books"), proposalOn(KIOSK, "Tag", "Events", "Term 1")];
    const built = await lineApp({ items });
    expect(await save(built, KIOSK, { category: "Supplies" })).toEqual(DONE);
    expect(proposals(built)).toEqual([
      [true, "The admin set the Category"],
      [false, ""],
    ]);
    // The items' writes are a second change of the one click, and their lines name the cells'.
    const [ofCells, ofItems] = await changes(built);
    expect((await logged(built)).map((r) => [r.Where, r.Change])).toEqual([
      ["Finance sheet", ofCells],
      ...Array.from({ length: 6 }, () => ["Tool spreadsheet", ofItems]),
    ]);
    expect(itemLines(built)[0]!.Change).toBe(ofCells);
  });

  it("stays when the save leaves its cell as it is", async () => {
    const built = await lineApp({ items: [proposalOn(KIOSK, "Category", "Travel", "Books")] });
    expect(await save(built, KIOSK, { category: "Travel", tags: ["Term 1"] })).toEqual(DONE);
    expect(proposals(built)).toEqual([[false, ""]]);
  });

  it.each<[string, Asked]>([
    ["with a Tag that is changed", { category: "Travel", tags: ["Term 1"] }],
    ["with nothing changed", { category: "Travel", tags: ["Events"] }],
  ])("stays when somebody else changed its cell and the form sends that back, %s", async (_how, asked) => {
    const built = await lineApp({ items: [proposalOn(KIOSK, "Category", "Books", "Supplies")] });
    expect(await save(built, KIOSK, asked)).toEqual(DONE);
    expect(proposals(built)).toEqual([[false, ""]]);
  });

  it.each(["Resolved by", "How", "Change", "Dismissed because"] as const)(
    "is left with what somebody typed under %s, and so is the cell",
    async (column) => {
      const items = [proposalOn(KIOSK, "Category", "Travel", "Books"), itemOn(BOOKS, NO_CATEGORY, { label: "Later" })];
      const built = await lineApp({ items });
      const tab = built.fakes.sheet(TOOL).tab(ITEMS_TAB).grid;
      for (const row of [1, 2]) tab[row]![ITEM_COLUMNS.indexOf(column)] = cell("Asked by phone");
      for (const on of [KIOSK, BOOKS]) {
        const refused = { status: 422, body: { error: TYPED_IN_ITS_LINE } };
        expect(await save(built, on, { category: "Books" })).toEqual(refused);
      }
      await expectUntouched(built);
    },
  );

  it("is left alone on another bank line, and when it is dismissed or can't be read", async () => {
    const dismissed: Partial<LineToWrite> = {
      resolved: "2026-11-01T08:40:00+01:00",
      resolvedBy: { person: ADMIN },
      dismissedBecause: "Mine is right",
    };
    const items = [
      proposalOn(BOOKS, "Category", "Travel", "Books"),
      proposalOn(KIOSK, "Category", "Travel", "Books", dismissed),
      proposalOn(KIOSK, "Category", "Travel", "Supplies"),
    ];
    const built = await lineApp({ items });
    const tab = built.fakes.sheet(TOOL).tab(ITEMS_TAB).grid;
    tab[3]![tab[0]!.findIndex((c) => c.text === "Holds")] = cell('{"v":2,"column":"Category"}');
    const before = structuredClone(tab);
    expect(await save(built, KIOSK, { category: "Books" })).toEqual(DONE);
    expect(built.fakes.sheet(TOOL).tab(ITEMS_TAB).grid).toEqual(before);
  });

  it("refuses, with nothing written, when its line is there twice", async () => {
    const twice = proposalOn(KIOSK, "Category", "Travel", "Books");
    const built = await lineApp({ items: [twice, twice] });
    expect(await save(built, KIOSK, { category: "Books" })).toEqual({ status: 422, body: { error: LINE_TWICE } });
    await expectUntouched(built);
  });
});

describe("a value that can't be set", () => {
  it.each<[string, Asked, string, LineApp?]>([
    ["turned off", { category: "Old" }, '"Old" is turned off. Choose another Category.'],
    ["not on the tab", { category: "Novels" }, `"Novels" isn't on the Categories tab. Choose a Category that is.`],
    [
      "a tag turned off",
      { tags: ["Old Tag"] },
      `"Old Tag" isn't on the Tags tab, or is turned off. Choose another tag.`,
    ],
    [
      "a tag that is a Category's name in the Tag column's dropdown",
      { tags: ["Travel"] },
      `"Travel" isn't on the Tags tab, or is turned off. Choose another tag.`,
      { tagOptions: ["Books", "Travel"] },
    ],
    ["a formula", { category: "=1+1" }, `"=1+1" isn't on the Categories tab. Choose a Category that is.`],
    ["an IBAN", { category: IBAN }, `"…" isn't on the Categories tab. Choose a Category that is.`],
    ["set without Categories", { category: "Books" }, NO_CATEGORIES_TO_CHOOSE, { categories: [] }],
    [
      "set without a Needs attention tab",
      { category: "Books" },
      "The tool spreadsheet has no Needs attention tab. Ask support to run tool-setup.",
      { items: null },
    ],
  ])("is refused with its sentence: %s", async (_what, asked, error, opts) => {
    const built = await lineApp(opts);
    expect(await save(built, BOOKS, asked)).toEqual({ status: 422, body: { error } });
    await expectUntouched(built);
  });

  it("writes neither cell when one of the two is refused", async () => {
    const built = await lineApp();
    expect(await save(built, BOOKS, { category: "Books", tags: ["Gone"] })).toMatchObject({ status: 422 });
    await expectUntouched(built);
  });

  it("is refused while the Categories tab holds a bank reference, which reaches nothing", async () => {
    const built = await lineApp({ categories: [...CATEGORIES, { Category: `Fees ${IBAN}` }] });
    for (const category of [`Fees ${IBAN}`, "Fees …", "Books"]) {
      const answer = await save(built, BOOKS, { category });
      expect(answer).toMatchObject({ status: 422, body: { error: expect.stringContaining("bank reference") } });
      expect(JSON.stringify(answer)).not.toContain(IBAN);
    }
    await expectUntouched(built);
  });

  it("leaves a cell that holds a formula alone, which undo couldn't put back", async () => {
    const built = await lineApp();
    grid(built)[2]![CATEGORY] = cell("Travel", { formula: true });
    grid(built)[2]![TAG] = cell("Events", { formula: true });
    expect(await save(built, KIOSK, { category: "Books", tags: [] })).toEqual({
      status: 422,
      body: {
        error:
          "The Category cell holds a formula. Ask support to change it. The Tag cell holds a formula. Ask support to change it.",
      },
    });
    await expectUntouched(built);
  });

  it("leaves a cell with a link in it alone", async () => {
    const built = await lineApp();
    grid(built)[2]![CATEGORY] = cell("Travel", { links: ["https://example.org/"] });
    expect(await save(built, KIOSK, { category: "Books" })).toEqual({
      status: 422,
      body: { error: "The Category cell holds a link. Ask support to change it." },
    });
    await expectUntouched(built);
  });

  it.each([
    ["nothing", null],
    ["no value", { seen: "abcdefg-abcdefg-abcdefg" }],
    ["no `seen`", { category: "Books" }],
    ["a `seen` that isn't one", { category: "Books", seen: "row 2" }],
    ["a number", { category: 7, seen: "abcdefg-abcdefg-abcdefg" }],
    ["a tag that isn't a text", { tags: [7], seen: "abcdefg-abcdefg-abcdefg" }],
  ])("is no request with %s: 400", async (_what, body) => {
    const built = await lineApp();
    expect(await setLine(built.ctx, bankLineKey(BOOKS), body)).toEqual({
      status: 400,
      body: { error: NOT_A_LINE_SET },
    });
    await expectUntouched(built);
  });
});

describe("a value that starts as a formula does", () => {
  const stops: (() => Promise<void>)[] = [];
  afterEach(async () => {
    for (const stop of stops.splice(0)) await stop();
  });

  it.each(["=SUM(A1)", "+Plus", "-Minus", "@Home"])("goes to Google as plain text: %s", async (name) => {
    const on = demoFakes();
    const standIn = await startGoogleStandIn({ driveName: "Demo drive", drive: on.fakes.drive });
    stops.push(() => standIn.stop());
    const auth = new OAuth2Client({ clientId: "stand-in", clientSecret: "stand-in" });
    auth.setCredentials({ access_token: "stand-in-token", expiry_date: Date.now() + 3_600_000 });
    const tag = `${name} Tag`;
    const built = await lineApp({ on, categories: [...CATEGORIES, { Category: name }], tagOptions: [tag] });
    const sheet = standIn.spreadsheets.sheet(FINANCE);
    sheet.tabs = built.fakes.sheet(FINANCE).tabs;
    const open = on.fakes.openSheets.bind(on.fakes);
    on.fakes.openSheets = async (target) =>
      target.id === FINANCE
        ? new Sheets(auth, FINANCE, googleClients(auth, standIn.target).sheets, async () => {})
        : open(target);

    expect(await save(built, BOOKS, { category: name, tags: [tag] })).toEqual(DONE);

    const sent = sheet.batches.flat().map((r) => r.updateCells!.rows![0]!.values![0]!.userEnteredValue);
    expect(sent).toEqual([{ stringValue: name }, { stringValue: tag }]);
    expect(
      sheet
        .tab(OCTOBER)
        .grid[1]!.slice(CATEGORY, TAG + 1)
        .map((c) => c.text),
    ).toEqual([name, tag]);
    expect(standIn.refused).toEqual([]);
  });
});

describe("a line that changed since the admin saw it", () => {
  const changedTo = (line: unknown) => ({ status: 409, body: { error: LINE_CHANGED, line } });

  it.each<[string, number, string]>([
    ["its Category was changed", CATEGORY, "Books"],
    ["its Category was emptied", CATEGORY, ""],
    ["its Vendor was changed", 1, "Example Shop"],
  ])("is left alone when %s, and the answer has the line as it is now", async (_what, col, text) => {
    const built = await lineApp();
    const { seen } = await readLine(built, KIOSK);
    put(built, 3, col, text);
    const now = await readLine(built, KIOSK);
    expect(await save(built, KIOSK, { category: "Supplies" }, seen)).toEqual(changedTo(now));
    await expectUntouched(built);
  });

  it("is refused when it is gone", async () => {
    const built = await lineApp();
    const { seen } = await readLine(built, KIOSK);
    grid(built).splice(2, 1);
    expect(await save(built, KIOSK, { category: "Books" }, seen)).toEqual(changedTo(null));
    await expectUntouched(built);
  });

  it("is left alone when its Tag was changed and a Tag is asked for", async () => {
    const built = await lineApp();
    const { seen } = await readLine(built, KIOSK);
    put(built, 3, TAG, "Term 1");
    for (const asked of [{ tags: [] }, { category: "Books", tags: ["Events"] }]) {
      expect(await save(built, KIOSK, asked, seen)).toMatchObject({ status: 409, body: { error: LINE_CHANGED } });
    }
    await expectUntouched(built);
  });

  it("goes on when only the cell that isn't asked for changed", async () => {
    const built = await lineApp();
    const { seen } = await readLine(built, KIOSK);
    put(built, 3, TAG, "Term 1");
    expect(await save(built, KIOSK, { category: "Books" }, seen)).toEqual(DONE);
    expect(shows(built, 3)).toEqual(["Books", "Term 1"]);
  });

  it("is found where it stands when rows were added above it", async () => {
    const built = await lineApp();
    const { seen } = await readLine(built, KIOSK);
    grid(built).splice(1, 0, bank("01.10.2026", "Example Shop", "€1.00"));
    expect(await save(built, KIOSK, { category: "Books" }, seen)).toEqual(DONE);
    expect([shows(built, 2), shows(built, 3), shows(built, 4)]).toEqual([
      ["", ""],
      ["", ""],
      ["Books", "Events"],
    ]);
  });

  // After the check, at the last look at the lock: nothing but the write comes after it.
  it.each<[string, (built: Built) => void]>([
    ["a row is put in above it", (b) => void grid(b).splice(1, 0, bank("01.10.2026", "Example Shop", "€1.00"))],
    ["a formula is put in its empty cell", (b) => void (grid(b)[1]![CATEGORY] = cell("", { formula: true }))],
    [
      "a link is put in its empty cell",
      (b) => void (grid(b)[1]![CATEGORY] = cell("", { links: ["https://a.example"] })),
    ],
    ["its Category is filled", (b) => put(b, 2, CATEGORY, "Travel")],
    ["it is taken out", (b) => void grid(b).splice(1, 1)],
  ])("is left alone when %s just before the write", async (_what, change) => {
    const built = await lineApp();
    const { seen } = await readLine(built, BOOKS);
    let after: unknown;
    atLook(built.fakes, 2, () => {
      change(built);
      after = structuredClone(grid(built));
    });
    expect(await save(built, BOOKS, { category: "Books" }, seen)).toMatchObject({
      status: 409,
      body: { error: LINE_CHANGED },
    });
    expect(grid(built)).toEqual(after);
    await expectUntouched(built);
  });

  it("writes neither cell when one changes between the save's own last read and the write path's", async () => {
    const built = await lineApp();
    const { seen } = await readLine(built, KIOSK);
    const finance = built.fakes.sheet(FINANCE);
    const before = finance.reads.get(OCTOBER)!;
    // The check's read, the save's own, then the write path's.
    finance.onRead = (_title, count) => {
      if (count === before + 3) put(built, 3, TAG, "Term 1");
    };
    expect(await save(built, KIOSK, { category: "Books", tags: [] }, seen)).toMatchObject({
      status: 409,
      body: { error: LINE_CHANGED },
    });
    expect(shows(built, 3)).toEqual(["Travel", "Term 1"]);
    await expectUntouched(built);
  });

  it("gives no text of the sheet that could hold a bank identifier", async () => {
    const built = await lineApp();
    const { seen } = await readLine(built, KIOSK);
    put(built, 3, CATEGORY, IBAN);
    const said = JSON.stringify([await save(built, KIOSK, { category: "Books" }, seen), built.served]);
    expect(said).not.toMatch(/\d{8}/);
  });
});

describe("when no click may change anything", () => {
  it("is refused while a run is going, naming it", async () => {
    const built = await lineApp();
    const { seen } = await readLine(built, BOOKS);
    plantSupportRun(built.fakes);
    expect(await save(built, BOOKS, { category: "Books" }, seen)).toEqual({
      status: 409,
      body: { error: expect.stringContaining("A run is going on another Mac"), runGoing: true },
    });
    await expectUntouched(built);
  });

  it("is refused while Settings need fixing", async () => {
    const built = await lineApp();
    const { seen } = await readLine(built, BOOKS);
    built.fakes
      .sheet(TOOL)
      .tab("Settings")
      .grid.find((r) => r[0]!.text === "Signer")![1] = cell("");
    expect(await save(built, BOOKS, { category: "Books" }, seen)).toEqual({
      status: 422,
      body: { error: expect.stringContaining("Signer: Fill in its Value.") },
    });
    await expectUntouched(built);
  });

  it.each([
    [RUN_LOCK_TAB, NO_LOCK_TAB],
    [ITEMS_TAB, "The tool spreadsheet has no Needs attention tab. Ask support to run tool-setup."],
  ])("writes nothing when the %s tab has other capitals, though Google answers for it", async (title, error) => {
    const built = await lineApp();
    const tool = built.fakes.sheet(TOOL);
    const own = title.toUpperCase();
    tool.tab(title).title = own;
    const readCells = tool.readCells.bind(tool);
    tool.readCells = (asked, range) => readCells(asked === title ? own : asked, range);
    expect(await save(built, BOOKS, { category: "Books" })).toEqual({ status: 422, body: { error } });
    await expectUntouched(built);
  });

  it("writes nothing when the log can't be reached", async () => {
    const built = await lineApp();
    built.fakes.drive.parentOf = async () => {
      throw new Error("Drive is down");
    };
    expect(await save(built, BOOKS, { category: "Books" })).toEqual({
      status: 502,
      body: { error: expect.stringContaining(NOTHING_SAVED), problemId: expect.any(String) },
    });
    await expectUntouched(built);
  });
});

describe("when the second write fails", () => {
  const MISSED =
    "The Category is saved in the finance sheet, but the Needs attention tab couldn't be updated. Save it again to finish.";

  /** The Needs attention tab takes no write; the finance sheet does. */
  async function half(opts: LineApp = {}, on = BOOKS, asked: Asked = { category: "Books" }) {
    const built = await lineApp(opts);
    const { seen } = await readLine(built, on);
    const tool = built.fakes.sheet(TOOL);
    tool.throwOnBatch = new Error("Sheets is down");
    const first = await save(built, on, asked, seen);
    tool.throwOnBatch = null;
    return { built, seen, first };
  }

  it("says what is in and what isn't, and tells support", async () => {
    const { built, first } = await half();
    expect(first).toEqual({ status: 200, body: { saved: true, missed: MISSED, problemId: expect.any(String) } });
    const { problemId } = first.body as { problemId: string };
    expect(await reportOn(built, problemId)).toMatch(/^Where: Setting a Category or Tag\nOutcome: failed$/m);
    expect([shows(built, 2), itemLines(built)]).toEqual([["Books", ""], []]);
    expect(built.served).toEqual([
      expect.stringMatching(/^Setting a bank line, its items: unexpected \(problem \w+\) Error/),
    ]);
    const both = await half({}, KIOSK, { category: "", tags: [] });
    expect(both.first).toEqual(DONE); // Nothing on that tab goes with it.
  });

  it("the same save again finishes it, once, and writes the cell no more", async () => {
    const items = [proposalOn(BOOKS, "Category", "Travel", "Books")];
    const { built, seen } = await half({ items });
    const written = built.fakes.sheet(FINANCE).batches.length;
    for (let i = 0; i < 2; i++) expect(await save(built, BOOKS, { category: "Books" }, seen)).toEqual(DONE);
    expect(built.fakes.sheet(FINANCE).batches).toHaveLength(written);
    expect(itemLines(built).map((l) => [l.Kind, l.How])).toEqual([
      ["9", "The admin set the Category"],
      ["7", "The admin set the Category"],
    ]);
  });

  const PROPOSED = () => ({ items: [proposalOn(KIOSK, "Category", "Travel", "Supplies")] });
  const LABELLED = () => ({ items: [itemOn(BOOKS, NO_CATEGORY, { label: "Ask Someone" })] });
  const isClosed = (built: Built) => itemLines(built).map((l) => l.Resolved !== "");

  it.each([
    ["a proposal", KIOSK, 3, "Travel", PROPOSED],
    ["a labelled item", BOOKS, 2, "", LABELLED],
  ])("can be undone before it is finished, with %s on the line", async (_what, on, row, before, opts) => {
    const { built } = await half(opts(), on);
    const [first] = await changes(built);
    expect((await undo(built, first!)).status).toBe(200);
    expect([shows(built, row)[0], isClosed(built)]).toEqual([before, [false]]);
  });

  it.each([
    ["a proposal", KIOSK, 3, "Travel", PROPOSED],
    ["a labelled item", BOOKS, 2, "", LABELLED],
  ])("can be undone after it, oldest or newest first, with %s on the line", async (_what, on, row, before, opts) => {
    for (const newestFirst of [false, true]) {
      const { built, seen } = await half(opts(), on);
      await built.fakes.clock.advance(60_000);
      expect(await save(built, on, { category: "Books" }, seen)).toEqual(DONE);
      expect(isClosed(built)).toEqual([true]);
      const ids = await changes(built);
      if (newestFirst) expect((await undo(built, ids.at(-1)!)).status).toBe(200);
      expect((await undo(built, ids[0]!)).status).toBe(200);
      expect(shows(built, row)[0]).toBe(before);
      if (newestFirst) expect(isClosed(built)).toEqual([false]);
    }
  });

  it.each([
    ["with what the screen first showed", true],
    ["after the screen read the line again", false],
  ])("finishes a missing Category %s, and Reopen then takes the Category back", async (_how, stale) => {
    const { built, seen } = await half();
    const [setBy] = await changes(built);
    await built.fakes.clock.advance(60_000);
    for (let i = 0; i < 2; i++) {
      expect(await save(built, BOOKS, { category: "Books" }, stale ? seen : undefined)).toEqual(DONE);
    }
    expect(itemLines(built)).toEqual([
      expect.objectContaining({ Kind: "7", How: "The admin set the Category", Change: setBy }),
    ]);
    expect(await reopen(built, noCategoryId(BOOKS))).toBe(200);
    expect(shows(built, 2)).toEqual(["", ""]);
    expect((await months(built)).items.open.map((i) => i.id)).toEqual([noCategoryId(BOOKS)]);
  });

  describe("and the next save changes the Tag and sends the Category as it is", () => {
    const next = { category: "Books", tags: ["Term 1"] };

    it.each([
      ["none yet", {}],
      ["a labelled one", LABELLED()],
    ])("finishes the No Category item too: %s", async (_what, opts) => {
      const { built } = await half(opts);
      const [setBy] = await changes(built);
      await built.fakes.clock.advance(60_000);

      expect(await save(built, BOOKS, next)).toEqual(DONE);

      expect(shows(built, 2)).toEqual(["Books", "Term 1"]);
      expect(itemLines(built)).toEqual([
        expect.objectContaining({ Kind: "7", How: "The admin set the Category", Change: setBy }),
      ]);
      expect(isClosed(built)).toEqual([true]);
      // Undoing that save takes the Tag back, and the Category stays as the first save left it.
      expect((await undo(built, (await changes(built)).at(-1)!)).status).toBe(200);
      expect(shows(built, 2)).toEqual(["Books", ""]);
      expect((await months(built)).items.open.map((i) => i.id)).not.toContain(noCategoryId(BOOKS));
      expect(await save(built, BOOKS, { category: "Books" })).toEqual(DONE);
      expect(isClosed(built)).toEqual([true]);
    });

    it("closes each proposal by the click that changed its cell", async () => {
      const items = [
        proposalOn(KIOSK, "Category", "Travel", "Supplies"),
        proposalOn(KIOSK, "Tag", "Events", "Field Trip"),
      ];
      const { built } = await half({ items }, KIOSK);
      await built.fakes.clock.advance(60_000);
      expect(await save(built, KIOSK, next)).toEqual(DONE);
      const [, , tagSet, itemsClosed] = await changes(built);
      expect(itemLines(built).map((l) => [l.How, l.Change])).toEqual([
        ["The admin set the Category", itemsClosed],
        ["The admin set the Tag", tagSet],
      ]);
      expect((await undo(built, tagSet!)).status).toBe(200);
      expect([shows(built, 3), isClosed(built)]).toEqual([
        ["Books", "Events"],
        [false, false],
      ]);
    });

    it("says so when that fails too, and a third save finishes both", async () => {
      const { built } = await half();
      const tool = built.fakes.sheet(TOOL);
      tool.throwOnBatch = new Error("Sheets is down");
      expect(await save(built, BOOKS, next)).toEqual({
        status: 200,
        body: { saved: true, missed: MISSED.replace("Category", "Tag"), problemId: expect.any(String) },
      });
      tool.throwOnBatch = null;
      expect(await save(built, BOOKS, next)).toEqual(DONE);
      expect(itemLines(built).map((l) => l.How)).toEqual(["The admin set the Category"]);
    });
  });

  it("isn't what a run that filled the cell left: the same value saved then ends nothing", async () => {
    const built = await lineApp();
    const tool = { id: TOOL, isProduction: false, label: "the tool spreadsheet" };
    const ports = withLog(built.fakes, {
      run: "20261101-090000-abcdef",
      person: ADMIN,
      via: "CLI fill-categories",
      version: "0.0.0",
      why: "Fill categories",
      holdsLock: true,
      toolSpreadsheet: tool,
    });
    await ports.start();
    const sheets = await ports.openSheets({ id: FINANCE, isProduction: false, label: "the test copy" });
    const { sheetId } = (await sheets.listTabs()).find((t) => t.title === OCTOBER)!;
    await sheets.writeCells(sheetId, [{ row: 1, col: CATEGORY, value: { kind: "text", text: "Books" } }]);
    await ports.finish("Filled 1");
    expect(await save(built, BOOKS, { category: "Books" })).toEqual(DONE);
    expect(itemLines(built)).toEqual([]);
  });

  it("reopens a proposal that the second save closed", async () => {
    const { built } = await half(PROPOSED(), KIOSK);
    await built.fakes.clock.advance(60_000);
    await save(built, KIOSK, { category: "Books" });
    expect(await reopen(built, itemIdOf(itemLines(built)[0]!.Key))).toBe(200);
    expect([isClosed(built), shows(built, 3)[0]]).toEqual([[false], "Books"]);
  });

  it("is a 409 when a person changes the item's line just before the finishing write", async () => {
    const { built, seen } = await half(PROPOSED(), KIOSK);
    const tab = built.fakes.sheet(TOOL).tab(ITEMS_TAB).grid;
    atLook(built.fakes, 2, () => void tab.splice(1, 1));
    expect(await save(built, KIOSK, { category: "Books" }, seen)).toMatchObject({
      status: 409,
      body: { error: LINE_CHANGED },
    });
  });

  it("a save after the line was read again closes what was open", async () => {
    const items = [
      itemOn(BOOKS, NO_CATEGORY, { label: "Ask Someone" }),
      proposalOn(BOOKS, "Category", "Travel", "Books"),
    ];
    const { built } = await half({ items });
    expect(await save(built, BOOKS, { category: "Books" })).toEqual(DONE);
    expect(itemLines(built).every((l) => l.How === "The admin set the Category")).toBe(true);
  });

  it("puts the Category back when that Change is undone", async () => {
    const { built } = await half();
    expect((await undo(built, await lastChange(built))).status).toBe(200);
    expect(shows(built, 2)).toEqual(["", ""]);
  });

  it("says so too when a person changed an item's line in that moment, and keeps no problem of that", async () => {
    const built = await lineApp({ items: [proposalOn(KIOSK, "Category", "Travel", "Books")] });
    const { seen } = await readLine(built, KIOSK);
    const finance = built.fakes.sheet(FINANCE);
    const tab = built.fakes.sheet(TOOL).tab(ITEMS_TAB).grid;
    finance.afterWrite = () => void tab.splice(1, 1);
    expect(await save(built, KIOSK, { category: "Books" }, seen)).toEqual({
      status: 200,
      body: { saved: true, missed: MISSED },
    });
    expect([problemsOf(built), built.served]).toEqual([
      [],
      [expect.stringMatching(/^Setting a bank line, its items: /)],
    ]);
  });
});

describe("the Change the answer names", () => {
  const named = ({ body }: Awaited<ReturnType<typeof saveNaming>>) => ("saved" in body ? body.change : null);
  const PROPOSAL = () => ({ items: [proposalOn(KIOSK, "Category", "Travel", "Supplies")] });

  it("holds the save's cells, so undoing it puts them back, also when the save closes items in a Change of their own", async () => {
    const built = await lineApp(PROPOSAL());
    const change = named(await saveNaming(built, KIOSK, { category: "Books" }));
    const all = await changes(built);
    expect([change, all.length]).toEqual([all[0], 2]);
    expect((await undo(built, change!)).status).toBe(200);
    expect(shows(built, 3)).toEqual(["Travel", "Events"]);
  });

  it("is left out when nothing changed", async () => {
    const built = await lineApp();
    const same = await saveNaming(built, KIOSK, { category: "Travel" });
    expect(same).toEqual(DONE);
  });

  it("is there when the second write failed, and the save that finishes it names the first one's", async () => {
    const built = await lineApp();
    const tool = built.fakes.sheet(TOOL);
    tool.throwOnBatch = new Error("Sheets is down");
    const half = await saveNaming(built, BOOKS, { category: "Books" });
    tool.throwOnBatch = null;
    const [first] = await changes(built);
    expect([half.body, named(half)]).toEqual([expect.objectContaining({ missed: expect.any(String) }), first]);
    await built.fakes.clock.advance(60_000);
    expect(named(await saveNaming(built, BOOKS, { category: "Books" }))).toBe(first);
    expect((await undo(built, first!)).status).toBe(200);
    expect(shows(built, 2)).toEqual(["", ""]);
  });

  it("is the finishing one's own when that only closes a proposal", async () => {
    const built = await lineApp(PROPOSAL());
    const tool = built.fakes.sheet(TOOL);
    tool.throwOnBatch = new Error("Sheets is down");
    await save(built, KIOSK, { category: "Books" });
    tool.throwOnBatch = null;
    await built.fakes.clock.advance(60_000);
    const finishing = named(await saveNaming(built, KIOSK, { category: "Books" }));
    expect(finishing).toBe(await lastChange(built));
    const { preview } = await undo(built, finishing!);
    expect(preview.undo).toHaveLength(1);
  });
});

describe("a double click", () => {
  it("writes once, and the second is told that it is saved", async () => {
    const built = await lineApp();
    const { seen } = await readLine(built, BOOKS);
    const twice = [0, 1].map(() => save(built, BOOKS, { category: "Books", tags: ["Events"] }, seen));
    expect(await Promise.all(twice)).toEqual([DONE, DONE]);
    expect(built.fakes.sheet(FINANCE).batches).toHaveLength(1);
    expect(itemLines(built)).toHaveLength(1);
    expect((await readLog(built.fakes, built.toolFolder)).runs).toHaveLength(1);
  });
});

describe("undoing it", () => {
  const UNDOES: [string, (built: Built) => Promise<number>][] = [
    ["the cells' change", async (b) => (await undo(b, (await changes(b))[0]!)).status],
    ["the items' change", async (b) => (await undo(b, (await changes(b))[1]!)).status],
    ["Reopen on the proposal", (b) => reopen(b, itemIdOf(itemLines(b)[0]!.Key))],
    ["Reopen on the No Category item", (b) => reopen(b, noCategoryId(BOOKS))],
  ];
  it.each(UNDOES)("puts both cells and the proposal back, and the line shows as open again: %s", async (_how, take) => {
    const lines = [bank("03.10.2026", "Example Books", "€24.90", "", "Term 1")];
    const built = await lineApp({ lines, items: [proposalOn(BOOKS, "Tag", "Term 1", "Events")] });
    await save(built, BOOKS, { category: "Books", tags: ["Events"] });
    expect((await months(built)).items.open).toEqual([]);
    const { runs } = await readLog(built.fakes, built.toolFolder);
    expect(runs.map((r) => [r.kind, r.changes.length])).toEqual([["single action", 2]]);

    expect(await take(built)).toBe(200);

    expect(shows(built, 2)).toEqual(["", "Term 1"]);
    const { items, months: shown } = await months(built);
    expect(items.open.map((i) => [i.kindName, i.also.map((a) => a.kindName)])).toEqual([
      ["Recheck Proposal", ["No Category"]],
    ]);
    expect(shown[0]!.needsYou).toBe(1);
  });

  it("isn't taken for a click that set the Category, when the same value is saved after it", async () => {
    const built = await lineApp();
    await save(built, KIOSK, { category: "" });
    await undo(built, await lastChange(built));
    expect(await save(built, KIOSK, { category: "Travel" })).toEqual(DONE);
    expect([shows(built, 3)[0], itemLines(built)]).toEqual(["Travel", []]);
  });

  it("can be set again after it, which adds a new closed line", async () => {
    const built = await lineApp();
    await save(built, BOOKS, { category: "Books" });
    await undo(built, await lastChange(built));
    expect((await months(built)).items.open.map((i) => i.id)).toEqual([noCategoryId(BOOKS)]);
    expect(await save(built, BOOKS, { category: "Travel" })).toEqual(DONE);
    expect(itemLines(built).map((l) => l.Resolved !== "")).toEqual([true, true]);
  });

  it("is what reopening the closed item does", async () => {
    const built = await lineApp();
    await save(built, BOOKS, { category: "Books" });
    const path = `/api/items/${noCategoryId(BOOKS)}`;
    const { seen, offers } = (await (await get(built.app, path)).json()) as ItemDetail;
    expect(offers.reopen).toBe(true);
    const shown = (await (await post(built.app, `${path}/reopen`, { seen })).json()) as ItemRefused;
    const done = await post(built.app, `${path}/reopen`, { seen, digest: shown.undo!.digest });
    expect([done.status, shows(built, 2)]).toEqual([200, ["", ""]]);
    expect(((await (await get(built.app, path)).json()) as ItemDetail).item.state).toBe("needs-you");
  });

  it("keeps the change when the cell was changed by hand since", async () => {
    const built = await lineApp();
    await save(built, KIOSK, { category: "Books" });
    put(built, 3, CATEGORY, "Supplies");
    const { preview, status } = await undo(built, await lastChange(built));
    expect([preview.kept.length, status, shows(built, 3)[0]]).toEqual([1, 422, "Supplies"]);
  });
});

describe("of two equal bank lines", () => {
  it("sets the one asked for, and leaves the other", async () => {
    const lines = [bank("15.10.2026", "Example Cafe", "€3.50"), bank("15.10.2026", "Example Cafe", "€3.50")];
    const built = await lineApp({ lines });
    expect(await save(built, subject("15.10.2026", 350, 2), { category: "Books" })).toEqual(DONE);
    expect([shows(built, 2)[0], shows(built, 3)[0]]).toEqual(["", "Books"]);
  });

  type Twin = { details?: string; receipt?: string; tag?: string };
  const twin = ({ details = "", receipt = "N/A", tag = "" }: Twin) => {
    const line = bank("15.10.2026", "Example Cafe", "€3.50", "", tag);
    [line[5], line[6]] = [cell(details), cell(receipt)];
    return line;
  };
  const FIRST = subject("15.10.2026", 350, 1);
  const swap = (g: ReturnType<typeof grid>): void => void g.splice(1, 2, g[2]!, g[1]!);

  it.each<[string, Twin, Twin, (g: ReturnType<typeof grid>) => void]>([
    ["the first was taken out", {}, {}, (g) => void g.splice(1, 1)],
    ["a third was put in", {}, {}, (g) => void g.splice(1, 0, twin({}))],
    ["they changed places, with other Details", { details: "library" }, { details: "trip" }, swap],
    ["they changed places, with other receipts", { receipt: "a.pdf" }, { receipt: "b.pdf" }, swap],
    ["they changed places, with other Tags", { tag: "Events" }, { tag: "Term 1" }, swap],
  ])("writes to neither when %s since the admin looked", async (_what, one, two, move) => {
    const built = await lineApp({ lines: [twin(one), twin(two)] });
    const { seen } = await readLine(built, FIRST);
    move(grid(built));
    expect(await save(built, FIRST, { category: "Books" }, seen)).toMatchObject({
      status: 409,
      body: { error: LINE_CHANGED },
    });
    await expectUntouched(built);
  });

  it("a double click writes once, and the second is told that it is saved", async () => {
    const built = await lineApp({ lines: [twin({}), twin({})] });
    const { seen } = await readLine(built, FIRST);
    const twice = [0, 1].map(() => save(built, FIRST, { category: "Books", tags: ["Events"] }, seen));
    expect(await Promise.all(twice)).toEqual([DONE, DONE]);
    expect(built.fakes.sheet(FINANCE).batches).toHaveLength(1);
    expect([shows(built, 2), shows(built, 3)]).toEqual([
      ["Books", "Events"],
      ["", ""],
    ]);
  });

  it("the same save again finishes one whose second write failed", async () => {
    const built = await lineApp({ lines: [twin({}), twin({})] });
    const { seen } = await readLine(built, FIRST);
    const tool = built.fakes.sheet(TOOL);
    tool.throwOnBatch = new Error("Sheets is down");
    expect(await save(built, FIRST, { category: "Books" }, seen)).toMatchObject({
      body: { missed: expect.anything() },
    });
    tool.throwOnBatch = null;
    expect(await save(built, FIRST, { category: "Books" }, seen)).toEqual(DONE);
    expect(itemLines(built).map((l) => l.How)).toEqual(["The admin set the Category"]);
  });

  it.each<[string, Asked, (g: ReturnType<typeof grid>) => void]>([
    ["asks for something else", { category: "Travel" }, () => {}],
    ["asks for the other cell", { tags: ["Events"] }, () => {}],
    ["finds the two changed over", { category: "Books" }, swap],
    ["finds another cell of the row changed", { category: "Books" }, (g) => void (g[1]![5] = cell("trip"))],
    ["finds one more", { category: "Books" }, (g) => void g.push(twin({}))],
  ])("a second click is still a 409 when it %s", async (_what, asked, change) => {
    const built = await lineApp({ lines: [twin({}), twin({ details: "library" })] });
    const { seen } = await readLine(built, FIRST);
    expect(await save(built, FIRST, { category: "Books" }, seen)).toEqual(DONE);
    change(grid(built));
    const before = structuredClone(grid(built));
    expect(await save(built, FIRST, asked, seen)).toMatchObject({ status: 409, body: { error: LINE_CHANGED } });
    expect(grid(built)).toEqual(before);
  });

  it("is a 409 when the value was typed on the line since, by no click of this app", async () => {
    const built = await lineApp({ lines: [twin({}), twin({})] });
    const { seen } = await readLine(built, FIRST);
    put(built, 2, CATEGORY, "Books");
    expect(await save(built, FIRST, { category: "Books" }, seen)).toMatchObject({ status: 409 });
  });

  it("doesn't take the click that set the one for a click on the other", async () => {
    const built = await lineApp({ lines: [twin({}), twin({})] });
    await save(built, FIRST, { category: "Books" });
    put(built, 3, CATEGORY, "Books"); // Typed by hand.
    expect(await save(built, subject("15.10.2026", 350, 2), { category: "Books" })).toEqual(DONE);
    expect(itemLines(built).map((l) => l.Key)).toEqual([`7/${bankLineKey(FIRST)}`]);
  });

  it("goes on when only a line of another date or amount was added", async () => {
    const built = await lineApp({ lines: [twin({}), twin({})] });
    const { seen } = await readLine(built, FIRST);
    grid(built).push(bank("16.10.2026", "Example Cafe", "€3.50"));
    expect(await save(built, FIRST, { category: "Books" }, seen)).toEqual(DONE);
  });
});

describe("with two years' finance sheets open as one", () => {
  it("sets a line in its own year's sheet, and undo puts it back there", async () => {
    const built = await lineApp();
    const { fakes } = built;
    const next = fakes.sheet("demo-2027");
    const january = "(1) January 2027";
    // The same tab number and row as October's, as in a sheet copied from the last year's.
    await next.addTab(january, [HEADERS.map((h) => cell(h)), bank("04.01.2027", "Example Books", "€24.90")]);
    placeTestCopies(fakes.drive, PROGRAM, "demo-2027");
    await listSheets(fakes, TOOL, [2026, FINANCE], [2027, "demo-2027"]);
    await get(built.app, "/api/months");
    const on: RowSubject = { ...subject("04.01.2027", 2490), tab: january };

    expect(await save(built, on, { category: "Books" })).toEqual(DONE);
    const category = () => next.tab(january).grid[1]![CATEGORY]!.text;
    expect([category(), shows(built, 2)]).toEqual(["Books", ["", ""]]);
    expect(itemLines(built)[0]).toMatchObject({ Month: "2027-01", Where: january });
    expect((await undo(built, await lastChange(built))).status).toBe(200);
    expect(category()).toBe("");
  });
});

describe("its route", () => {
  it("sends its answer as it is", async () => {
    const built = await lineApp();
    const { seen } = await readLine(built, BOOKS);
    const path = `${linePath(BOOKS)}/category`;
    const answers = [
      await post(built.app, path, { category: "Books" }),
      await post(built.app, path, { category: "Books", seen }),
      await post(built.app, path, { category: "Travel", seen }),
    ];
    expect(await Promise.all(answers.map(async (r) => [r.status, await r.json()]))).toEqual([
      [400, { error: NOT_A_LINE_SET }],
      [200, { saved: true, change: await lastChange(built) }],
      [409, { error: LINE_CHANGED, line: await readLine(built, BOOKS) }],
    ]);
  });
});

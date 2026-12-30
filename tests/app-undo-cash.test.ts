// Undo of changes to the Cash tab, through the app's HTTP API on the fake ports: finding a line by its words, taking a
// change back whole, looking again just before the write, and finishing an undo that broke off, all at once. No tool and
// no route writes that tab yet, so a run is written here through the write path as a tool's would be. Synthetic data.

import { describe, expect, it } from "vitest";
import type { LogLastRunView, LogRunView, LogView, UndoDone, UndoPreview, UndoRefused } from "../src/app/api";
import { UNDO_CHANGED } from "../src/app/server/undo";
import { cell } from "../src/sandbox/fakes/sheets";
import { financeSheetsTarget, joiningPorts } from "../src/shared/finance-sheets/open";
import type { Program } from "../src/shared/program";
import type { CellInfo, CellValue } from "../src/shared/sheet-cells";
import { adminOverwrite } from "../src/shared/write-path/admin-overwrite";
import { type LoggedPorts, withLog } from "../src/shared/write-path/run";
import {
  type Built,
  buildApp,
  events,
  FINANCE,
  get,
  JANUARY,
  line,
  post,
  PROGRAM,
  readLog,
  TOOL,
} from "./helpers/app-context";
import { filled } from "./helpers/cash-log";
import { cashLine } from "./helpers/finance-sheets";

/** The tab's name in the view over the finance sheets, which the log has, and in its own sheet. */
const [CASH, OWN_NAME] = ["Cash 2026", "Cash"];
const [DATE, VENDOR, AMOUNT, CATEGORY, DETAILS, , RECEIPT] = [0, 1, 2, 3, 4, 5, 6] as const;
const MONTH_CATEGORY = 3;
const CHIP = (id: string) => `https://drive.google.com/file/d/${id}/view`;
const NAME = "Demo Kiosk_€8.00.pdf";
const NOT_SURE = "Can't tell which row this was: Its date, vendor and amount don't name just one";
const BY_HAND = "Changed by hand in the sheet since the run";
const KIOSK_WORDS = "Demo Kiosk, 09.01.2026, €8.00";

const BANK = () => cashLine("03.01.2026", "Demo Bank", "€80.00", "CASH WITHDRAW", "", "€80.00");
const KIOSK = () => cashLine("09.01.2026", "Demo Kiosk", "€8.00", "", "CASH PAYMENT drinks", "€72.00");
const BAKERY = () => cashLine("10.01.2026", "Demo Bakery", "€4.00", "", "CASH PAYMENT", "€68.00");
/** A line with some cells set, by column. */
const withCells = (cells: CellInfo[], set: Record<number, string>): CellInfo[] =>
  cells.map((c, col) => (set[col] === undefined ? c : cell(set[col])));

const text = (t: string): CellValue => (t === "" ? { kind: "clear" } : { kind: "text", text: t });

async function build(cash = [BANK(), KIOSK()]): Promise<Built> {
  const built = buildApp();
  const finance = built.fakes.sheet(FINANCE);
  await finance.addMonth(JANUARY, [line("06.01.2026", "Demo Market", "€12.34", "Groceries")]);
  await finance.addTab(OWN_NAME, cash);
  return built;
}
const grid = ({ fakes }: Built): CellInfo[][] => fakes.sheet(FINANCE).tab(OWN_NAME).grid;
const shows = (built: Built) => filled(grid(built));
/** What a tab with these lines shows. */
const tabOf = (...lines: CellInfo[][]) => filled(lines);

const LISTED: Program = { ...PROGRAM, financeSheets: [{ year: 2026, spreadsheetId: FINANCE, finishedOn: null }] };
const FINANCE_SHEETS = financeSheetsTarget(LISTED, { production: false });
let runs = 0;
/** A run of the app's, written and logged over the finance sheets. Gives its ID: its changes are `<run>-1` and on. */
async function run(
  built: Built,
  body: (on: Writing) => Promise<void>,
  why = "File receipts",
  click = false,
): Promise<string> {
  const id = `20260110-0900${String(runs++ % 60).padStart(2, "0")}-abcdef`;
  const ports = withLog(joiningPorts(built.fakes, LISTED, { production: false, proved: new Set() }), {
    run: id,
    person: "Support S (support@example.org)",
    via: "CLI receipts-inbox file",
    version: "0.0.0",
    why,
    // The admin's own click takes no lock, and logs no start and no end.
    holdsLock: !click,
    toolSpreadsheet: { id: TOOL, isProduction: false, label: "the tool spreadsheet" },
  });
  await ports.start();
  const sheets = await ports.openSheets(FINANCE_SHEETS);
  const set: Writing["set"] = async (tab, cells) => {
    const { sheetId } = (await sheets.listTabs()).find((t) => t.title === tab)!;
    const now = await sheets.readCells(tab);
    const seen = cells.map(([row, col]) => ({ tab, row, col, seen: now[row]?.[col]?.text ?? "" }));
    const writes = cells.map(([row, col, value]) => ({
      row,
      col,
      value: typeof value === "string" ? text(value) : value,
    }));
    return { write: () => sheets.writeCells(sheetId, writes), over: adminOverwrite(seen) };
  };
  await body({ ports, set });
  expect(ports.refused()).toEqual([]);
  await ports.finish("Done");
  return id;
}
type Cells = [row: number, col: number, value: string | CellValue][];
interface Writing {
  ports: LoggedPorts;
  set(tab: string, cells: Cells): Promise<{ write: () => Promise<void>; over: ReturnType<typeof adminOverwrite> }>;
}
/** One change that sets these cells of a tab, over whatever they show. */
async function change({ ports, set }: Writing, why: string, cells: Cells, tab = CASH): Promise<void> {
  const { write, over } = await set(tab, cells);
  await ports.under(why, why, write, over);
}
/** A run of one change on the Cash tab. Gives the change's ID. */
const changed = async (built: Built, cells: Cells, why = "Set a cash line"): Promise<string> =>
  `${await run(built, (on) => change(on, why, cells))}-1`;

/** Files a scan on a Cash line, by its row: the chip, whatever else the change writes there, and the move, as one change. */
async function filed(built: Built, row: number, cells: [col: number, to: string][] = [[CATEGORY, "Groceries"]]) {
  const { drive } = built.fakes;
  const inbox = drive.addPath(["2026 Demo Finances", "Demo test", "Demo scans"]);
  const folder = drive.addPath(["2026 Demo Finances", "Demo test", "(1) January 2026 Receipts"]);
  const scan = drive.putFile(inbox, "Scan 1.pdf", Buffer.from("scan")).id;
  const id = await run(built, async ({ ports, set }) => {
    const logged = await ports.openDrive();
    const { write, over } = await set(CASH, [
      ...cells.map(([col, to]): Cells[number] => [row, col, to]),
      [row, RECEIPT, { kind: "fileChip", uri: CHIP(scan) }],
    ]);
    const body = async () => {
      await write();
      await logged.moveFile(scan, { from: inbox, to: folder, name: NAME });
    };
    await ports.under("filing", "Filed: cash", body, over);
  });
  return { change: `${id}-1`, scan };
}
const folderOf = ({ fakes }: Built, id: string): string => {
  const file = fakes.drive.files.find((f) => f.id === id)!;
  return fakes.drive.folders.find((f) => f.id === file.folderId)!.name;
};
const [INBOX, FILED] = ["Demo scans", "(1) January 2026 Receipts"];

const LAST = "/api/undo/last-run";
const at = (id: string) => `/api/undo/changes/${id}`;
async function preview(built: Built, path = LAST): Promise<UndoPreview> {
  const res = await get(built.app, path);
  if (res.status !== 200) throw new Error(`${res.status}: ${await res.text()}`);
  return (await res.json()) as UndoPreview;
}
/** Confirms the undo of one change as it stands now. */
async function undo<T = UndoDone>(built: Built, id: string): Promise<[number, T]> {
  const { digest } = await preview(built, at(id));
  const res = await post(built.app, at(id), { digest });
  return [res.status, (await res.json()) as T];
}
async function undoLast(built: Built) {
  const res = await post(built.app, LAST, { digest: (await preview(built)).digest });
  if (res.status !== 202) throw new Error(`${res.status}: ${await res.text()}`);
  const all = await events(built.app, ((await res.json()) as { runId: string }).runId);
  return {
    done: all.find((e) => e.type === "done")!,
    lines: all.filter((e) => e.type === "line").map((e) => e.text),
  };
}
/** An undo that puts the change's cells back and then loses Drive, so its file stays. */
async function breakOff(built: Built, id: string, scan: string): Promise<void> {
  built.fakes.drive.failMove = scan;
  expect((await undo(built, id))[0]).toBe(502);
  built.fakes.drive.failMove = null;
}
/** The next write to the finance sheet fails as when Google is down: the undo's rows are logged, and nothing is written. */
function sheetsDownOnce({ fakes }: Built): void {
  const sheet = fakes.sheet(FINANCE);
  const write = sheet.writeCells.bind(sheet);
  sheet.writeCells = async () => {
    sheet.writeCells = write;
    throw Object.assign(new Error("The service is currently unavailable"), { status: 503 });
  };
}
/** Changes the Cash tab just before its read number `n` from now, from 0. */
function beforeRead(built: Built, n: number, then: () => void): void {
  let reads = 0;
  built.fakes.sheet(FINANCE).onRead = (title) => {
    if (title === OWN_NAME && reads++ === n) then();
  };
}
const keptOf = async (built: Built, path: string) => (await preview(built, path)).kept.map((k) => k.because);

describe("one change to a cash line, undone in the app", () => {
  it("is put back on its own line after a line that shows the same was added above", async () => {
    const built = await build();
    const id = await changed(built, [
      [1, CATEGORY, "Groceries"],
      [1, RECEIPT, "N/A"],
    ]);
    const like = withCells(BAKERY(), { [CATEGORY]: "Groceries", [RECEIPT]: "N/A" });
    grid(built).splice(1, 0, like);

    expect((await preview(built, at(id))).undo).toEqual([
      { what: `Marked ${KIOSK_WORDS} as needing no receipt`, effect: "Clears Category, clears Receipt" },
    ]);
    const [status, body] = await undo(built, id);

    expect([status, body.summary, body.missed]).toEqual([200, "Undid 1 change", []]);
    expect(shows(built)).toEqual(tabOf(BANK(), like, KIOSK()));
  });

  it("is kept when it was to one of two lines that look the same, whichever is left", async () => {
    const built = await build([BANK(), KIOSK(), KIOSK()]);
    const id = await changed(built, [[2, RECEIPT, "N/A"]]);
    const marked = withCells(KIOSK(), { [RECEIPT]: "N/A" });
    for (const lines of [
      [BANK(), KIOSK(), marked],
      [BANK(), marked],
    ]) {
      built.fakes.sheet(FINANCE).tab(OWN_NAME).grid = structuredClone(lines);
      expect(await keptOf(built, at(id))).toEqual([NOT_SURE]);
      expect((await undo(built, id))[0]).toBe(422);
      expect(shows(built)).toEqual(tabOf(...lines));
    }
  });

  it("is kept once a second line looks the same, since either could be it", async () => {
    const built = await build();
    const id = await changed(built, [[1, RECEIPT, "N/A"]]);
    grid(built).splice(1, 0, withCells(KIOSK(), { [RECEIPT]: "N/A" }));
    const before = shows(built);
    expect(await keptOf(built, at(id))).toEqual([NOT_SURE]);
    expect((await undo(built, id))[0]).toBe(422);
    expect(shows(built)).toEqual(before);
  });

  /**
   * Reads of the tab in one click: the plan's, the click's own look, the undo's look, and the write path's before it
   * writes.
   */
  const [UNDO_LOOKS, WRITE_LOOKS] = [2, 3];
  it.each([
    ["the plan and the undo's own look", UNDO_LOOKS],
    ["the undo's own look and the write", WRITE_LOOKS],
  ])("writes nothing when a line that shows the same is added above between %s", async (_when, read) => {
    const built = await build();
    const id = await changed(built, [[1, RECEIPT, "N/A"]]);
    const like = withCells(BAKERY(), { [RECEIPT]: "N/A" });
    const { digest } = await preview(built, at(id));
    const logged = (await readLog(built.fakes, built.toolFolder)).rows.length;
    beforeRead(built, read, () => grid(built).splice(1, 0, like));

    const res = await post(built.app, at(id), { digest });

    const body = (await res.json()) as UndoRefused;
    expect([res.status, body.error]).toEqual([409, UNDO_CHANGED]);
    expect(shows(built)).toEqual(tabOf(BANK(), like, withCells(KIOSK(), { [RECEIPT]: "N/A" })));
    expect((await readLog(built.fakes, built.toolFolder)).rows).toHaveLength(logged);
    // It can still be undone, on the line it was.
    expect((await undo(built, id))[0]).toBe(200);
    expect(shows(built)).toEqual(tabOf(BANK(), like, KIOSK()));
  });

  it("writes nothing when a line that looks the same in every cell is added above between the plan and the write", async () => {
    const built = await build();
    const id = await changed(built, [[1, RECEIPT, "N/A"]]);
    const { digest } = await preview(built, at(id));
    const twin = withCells(KIOSK(), { [RECEIPT]: "N/A" });
    beforeRead(built, UNDO_LOOKS, () => grid(built).splice(1, 0, twin));
    expect((await post(built.app, at(id), { digest })).status).toBe(409);
    expect(shows(built)).toEqual(tabOf(BANK(), twin, twin));
    expect(await keptOf(built, at(id))).toEqual([NOT_SURE]);
  });

  it("writes nothing when a column is added between the plan and the write", async () => {
    // No receipt anywhere, and an amount and a balance that are equal: the balance's old place shows the same.
    const built = await build([withCells(BANK(), { [DETAILS]: "", 5: "" }), withCells(KIOSK(), { [DETAILS]: "" })]);
    const id = await changed(built, [[1, 5, "€8.00"]]);
    const { digest } = await preview(built, at(id));
    beforeRead(built, UNDO_LOOKS, () => {
      for (const cells of grid(built)) cells.splice(3, 0, cell(""));
      grid(built)[1]![5] = cell("€8.00");
    });
    const res = await post(built.app, at(id), { digest });
    expect(res.status).toBe(409);
    expect(grid(built)[1]!.map((c) => c.text)).toEqual([
      "09.01.2026",
      "Demo Kiosk",
      "€8.00",
      "",
      "",
      "€8.00",
      "€8.00",
      "",
    ]);
  });
});

describe("a cash line a later change reworded", () => {
  it("keeps the older change, naming the later one, until that is undone", async () => {
    const built = await build();
    const older = await changed(built, [[1, RECEIPT, "N/A"]]);
    const later = await changed(built, [[1, AMOUNT, "€9.00"]], "Corrected the amount");
    // Another line comes to show the words the first one had, and the same receipt.
    grid(built).push(withCells(KIOSK(), { [RECEIPT]: "N/A" }));
    const before = shows(built);
    expect(await keptOf(built, at(older))).toEqual([
      expect.stringMatching(/^Changed by a later run on .*: Corrected the amount$/),
    ]);
    expect((await undo(built, older))[0]).toBe(422);
    expect(shows(built)).toEqual(before);

    grid(built).pop();
    expect((await undo(built, later))[0]).toBe(200);
    expect((await undo(built, older))[0]).toBe(200);
    expect(shows(built)).toEqual(tabOf(BANK(), KIOSK()));
  });

  it("keeps the older one too while the later one's undo was only tried, and undoes both once it is finished", async () => {
    const built = await build();
    const older = await changed(built, [[1, RECEIPT, "N/A"]]);
    const later = await changed(built, [[1, AMOUNT, "€9.00"]]);
    sheetsDownOnce(built);
    expect((await undo(built, later))[0]).toBe(502);
    // The line still has the later amount, whatever the log says was tried, and another has its old words.
    grid(built).push(withCells(KIOSK(), { [RECEIPT]: "N/A" }));
    const before = shows(built);
    expect(await keptOf(built, at(older))).toEqual([expect.stringMatching(/^Changed by a later run on /)]);
    expect((await undo(built, older))[0]).toBe(422);
    expect(shows(built)).toEqual(before);

    grid(built).pop();
    grid(built).splice(1, 0, BAKERY());
    expect((await undo(built, later))[0]).toBe(200);
    expect((await undo(built, older))[0]).toBe(200);
    expect(shows(built)).toEqual(tabOf(BANK(), BAKERY(), KIOSK()));
  });

  it("names a later change to the same line wherever it is, and never one to the line that has its number now", async () => {
    const built = await build();
    const older = await changed(built, [[1, CATEGORY, "Groceries"]]);
    grid(built).splice(1, 0, BAKERY());
    await changed(built, [[1, CATEGORY, "Office"]], "Another line's");
    grid(built)[2]![CATEGORY] = cell("Typed by hand");
    expect(await keptOf(built, at(older))).toEqual([BY_HAND]);

    grid(built)[2]![CATEGORY] = cell("Groceries");
    await changed(built, [[2, CATEGORY, "Travel"]], "This line's");
    expect(await keptOf(built, at(older))).toEqual([expect.stringContaining(": This line's")]);
  });
});

describe("what a later change did to a cash line stays when an older one is undone", () => {
  const MADE: Cells = [
    [2, DATE, "10.01.2026"],
    [2, VENDOR, "Demo Bakery"],
    [2, AMOUNT, "€4.00"],
    [2, RECEIPT, "N/A"],
  ];
  /** The change is kept, and trying it all the same writes nothing. */
  async function expectKept(built: Built, id: string, because: unknown): Promise<void> {
    const before = shows(built);
    expect(await keptOf(built, at(id))).toEqual([because]);
    expect((await undo(built, id))[0]).toBe(422);
    expect(shows(built)).toEqual(before);
  }

  it("a line made again once a person had removed it", async () => {
    const built = await build();
    const older = await changed(built, MADE);
    grid(built).splice(2, 1);
    const later = await changed(built, MADE, "Made it again");
    await expectKept(built, older, expect.stringMatching(/^Changed by a later run on .*: Made it again$/));
    expect((await undo(built, later))[0]).toBe(200);
    expect(shows(built)).toEqual(tabOf(BANK(), KIOSK()));
  });

  it("the same by the admin's own click, under Undo Last Run", async () => {
    const built = await build();
    await changed(built, MADE);
    grid(built).splice(2, 1);
    await run(built, (on) => change(on, "The admin added it", MADE), "A click", true);
    const before = shows(built);
    const seen = await preview(built);
    expect([seen.confirm, seen.kept.map((k) => k.because)]).toEqual([
      null,
      [expect.stringMatching(/^Changed by the admin on .*: The admin added it$/)],
    ]);
    expect((await post(built.app, LAST, { digest: seen.digest })).status).toBe(422);
    expect(shows(built)).toEqual(before);
  });

  it.each([
    ["removed before it", 1],
    ["removed after it, when both had them", 2],
  ])("another line that was given the words of one a person %s", async (_when, removed) => {
    const other = withCells(KIOSK(), { [AMOUNT]: "€7.00", [DETAILS]: "other", [RECEIPT]: "N/A" });
    const built = await build([BANK(), KIOSK(), other]);
    const older = await changed(built, [[1, RECEIPT, "N/A"]]);
    if (removed === 1) grid(built).splice(1, 1);
    await changed(built, [[removed, AMOUNT, "€8.00"]], "Corrected the amount");
    if (removed === 2) grid(built).splice(1, 1);
    await expectKept(built, older, expect.stringMatching(/^Changed by a later run on .*: Corrected the amount$/));
  });

  it("a value set again after a person cleared it", async () => {
    const built = await build();
    const older = await changed(built, [[1, RECEIPT, "N/A"]]);
    grid(built)[1]![RECEIPT] = cell("");
    grid(built).splice(1, 0, BAKERY());
    const later = await changed(built, [[2, RECEIPT, "N/A"]], "Set it again");
    await expectKept(built, older, expect.stringMatching(/: Set it again$/));
    expect((await undo(built, later))[0]).toBe(200);
    expect(shows(built)).toEqual(tabOf(BANK(), BAKERY(), KIOSK()));
  });

  it.each<[string, CellValue]>([
    ["text", text("€9.00")],
    ["a number", { kind: "number", value: 9 }],
  ])("a mark set again under an amount that was put back since: %s", async (_what, amount) => {
    const line = [...KIOSK().slice(0, AMOUNT), cell("€8.00", 8), ...KIOSK().slice(AMOUNT + 1)];
    const built = await build([BANK(), line]);
    const older = await changed(built, [[1, RECEIPT, "N/A"]]);
    const fix = await changed(built, [[1, AMOUNT, amount]], "Corrected the amount");
    await changed(built, [[1, RECEIPT, ""]]);
    await changed(built, [[1, RECEIPT, "N/A"]], "Marked it again");
    expect((await undo(built, fix))[0]).toBe(200);
    await expectKept(built, older, expect.stringMatching(/^Changed by a later run on .*: Marked it again$/));
  });

  it("but an older change is undone though a later run marked other lines the same, removed since or not", async () => {
    const built = await build([BANK(), KIOSK(), BAKERY()]);
    const older = await changed(built, [[1, RECEIPT, "N/A"]]);
    await run(built, async (on) => {
      await change(on, "The bakery", [[2, RECEIPT, "N/A"]]);
      await change(on, "The bank", [[0, RECEIPT, "N/A"]]);
      await change(on, "The bank's vendor", [[0, VENDOR, "Demo Bank 24"]]);
    });
    grid(built).splice(2, 1);
    expect((await undo(built, older))[0]).toBe(200);
    expect(shows(built)).toEqual(tabOf(withCells(BANK(), { [VENDOR]: "Demo Bank 24", [RECEIPT]: "N/A" }), KIOSK()));
  });
});

describe("a line added at the wrong moment", () => {
  it("between a run's write and its read-back: the log then has a neighbour's words, and the change is kept", async () => {
    const other = withCells(KIOSK(), { [AMOUNT]: "€7.00", [DETAILS]: "other" });
    const built = await build([BANK(), other, KIOSK()]);
    // The helper's look, the write path's, and then its read-back.
    beforeRead(built, 2, () => grid(built).splice(1, 0, BAKERY()));
    const id = await changed(built, [[2, AMOUNT, "€9.00"]]);
    const before = shows(built);
    expect(await keptOf(built, at(id))).toEqual([NOT_SURE]);
    expect((await undo(built, id))[0]).toBe(422);
    expect(shows(built)).toEqual(before);
  });

  /** A line gets in just before the undo's write reaches the tab. */
  function beforeWrite({ fakes }: Built, then: () => void): void {
    const sheet = fakes.sheet(FINANCE);
    const write = sheet.writeCells.bind(sheet);
    sheet.writeCells = async (...args) => {
      sheet.writeCells = write;
      then();
      await write(...args);
    };
  }
  const LINE_SETS: [string, Cells, string[]][] = [
    ["a mark", [[1, RECEIPT, "N/A"]], ["Receipt"]],
    [
      "a mark and an amount",
      [
        [1, AMOUNT, "€8.40"],
        [1, RECEIPT, "N/A"],
      ],
      ["Amount", "Receipt"],
    ],
    [
      "a line it made",
      [
        [2, DATE, "12.01.2026"],
        [2, VENDOR, "Demo Market"],
        [2, AMOUNT, "€5.00"],
      ],
      ["Date", "Vendor", "Amount"],
    ],
  ];

  it.each(LINE_SETS)(
    "between the write path's look and the write: the undo says what isn't back, and can be done again: %s",
    async (_what, cells, columns) => {
      const built = await build();
      const id = await changed(built, cells);
      const like = withCells(BAKERY(), { [RECEIPT]: "N/A" });
      beforeWrite(built, () => grid(built).splice(cells[0]![0], 0, like));

      const [status, body] = await undo(built, id);

      expect([status, body.undone, body.missed.map((m) => m.split(" isn't")[0])]).toEqual([200, [], columns]);
      expect((await readLog(built.fakes, built.toolFolder)).changes.get(id)!.undoneWhole).toBe(false);
      expect((await undo(built, id))[1]).toMatchObject({ summary: "Undid 1 change", missed: [] });
      const lines = grid(built).map((l) => l[VENDOR]?.text);
      expect(filled([grid(built)[lines.indexOf("Demo Kiosk")]!])).toEqual(filled([KIOSK()]));
      expect(lines).not.toContain("Demo Market");
    },
  );

  it.each(LINE_SETS)(
    "between the undo's write and its read-back: all of it is back, and it says so: %s",
    async (_what, cells) => {
      const built = await build();
      const id = await changed(built, cells);
      const { digest } = await preview(built, at(id));
      const like = withCells(BAKERY(), { [RECEIPT]: "N/A" });
      // The plan's look, the click's, the undo's, the write path's two, and then the undo's read-back.
      beforeRead(built, 5, () => grid(built).splice(1, 0, like));
      const res = await post(built.app, at(id), { digest });
      expect((await res.json()) as UndoDone).toMatchObject({ summary: "Undid 1 change", missed: [] });
      expect(shows(built)).toEqual(tabOf(BANK(), like, KIOSK()));
      expect((await readLog(built.fakes, built.toolFolder)).changes.get(id)!.undoneWhole).toBe(true);
    },
  );

  it("between two writes of one change, so that two lines had one number: the change is kept", async () => {
    const built = await build([BANK(), KIOSK(), BAKERY()]);
    const id = await run(built, async ({ ports, set }) => {
      for (const next of [() => void grid(built).splice(0, 1), () => {}]) {
        const { write, over } = await set(CASH, [[1, RECEIPT, "N/A"]]);
        await ports.under("both", "Both", write, over);
        next();
      }
    });
    const before = shows(built);
    expect(await keptOf(built, at(`${id}-1`))).toEqual([NOT_SURE]);
    expect((await undo(built, `${id}-1`))[0]).toBe(422);
    expect(shows(built)).toEqual(before);
  });

  it("the same with an amount on the one line and a mark on the other, though a third line has both", async () => {
    const both = withCells(BAKERY(), { [AMOUNT]: "€9.00", [DETAILS]: "other", [RECEIPT]: "N/A" });
    const built = await build([BANK(), KIOSK(), BAKERY(), both]);
    const id = await run(built, async ({ ports, set }) => {
      for (const [col, to] of [
        [AMOUNT, "€9.00"],
        [RECEIPT, "N/A"],
      ] as const) {
        const { write, over } = await set(CASH, [[1, col, to]]);
        await ports.under("both", "Both", write, over);
        if (col === AMOUNT) grid(built).splice(0, 1);
      }
    });
    const before = shows(built);
    expect(await keptOf(built, at(`${id}-1`))).toEqual([NOT_SURE]);
    expect((await undo(built, `${id}-1`))[0]).toBe(422);
    expect(shows(built)).toEqual(before);
  });

  it.each<[string, CellValue]>([
    ["text", text("€8.40")],
    ["a number", { kind: "number", value: 8.4 }],
  ])("none, when one change corrects a line's amount and marks it in a second write: %s", async (_what, amount) => {
    const line = [...KIOSK().slice(0, AMOUNT), cell("€8.00", 8), ...KIOSK().slice(AMOUNT + 1)];
    const built = await build([BANK(), line]);
    const before = shows(built);
    const id = await run(built, async ({ ports, set }) => {
      for (const cells of [
        [
          [1, AMOUNT, amount],
          [1, RECEIPT, "@"],
        ],
        [[1, RECEIPT, "N/A"]],
      ] as Cells[]) {
        const { write, over } = await set(CASH, cells);
        await ports.under("both", "Both", write, over);
      }
    });
    expect((await undo(built, `${id}-1`))[0]).toBe(200);
    expect(shows(built)).toEqual(before);
  });

  it("a second line with the words between the undo's look and the write path's: nothing is written", async () => {
    const built = await build();
    const id = await changed(built, [[1, RECEIPT, "N/A"]]);
    const { digest } = await preview(built, at(id));
    const marked = withCells(KIOSK(), { [RECEIPT]: "N/A" });
    const twin = withCells(marked, { [DETAILS]: "twin" });
    beforeRead(built, 3, () => grid(built).splice(1, 0, twin));
    expect((await post(built.app, at(id), { digest })).status).toBe(409);
    expect(shows(built)).toEqual(tabOf(BANK(), twin, marked));
  });
});

describe("Undo Last Run over a month's line and a cash line", () => {
  it("puts both back, each on its own line, after a line was added above each", async () => {
    const built = await build();
    await run(built, async (on) => {
      await change(on, "The month's line", [[1, MONTH_CATEGORY, "Travel"]], JANUARY);
      await change(on, "The cash line", [[1, CATEGORY, "Travel"]]);
    });
    const month = built.fakes.sheet(FINANCE).tab(JANUARY).grid;
    month.splice(1, 0, line("02.01.2026", "Added by hand", "€1.00", "Travel"));
    const like = withCells(BAKERY(), { [CATEGORY]: "Travel" });
    grid(built).splice(1, 0, like);

    expect((await undoLast(built)).done).toMatchObject({ outcome: "finished", counts: { undone: 2 } });

    expect(month.slice(1).map((r) => r[MONTH_CATEGORY]!.text)).toEqual(["Travel", "Groceries"]);
    expect(shows(built)).toEqual(tabOf(BANK(), like, KIOSK()));
  });

  it("keeps the cash change alone, noting why, when its line can't be told", async () => {
    const built = await build([KIOSK(), KIOSK()]);
    await run(built, async (on) => {
      await change(on, "The month's line", [[1, MONTH_CATEGORY, "Travel"]], JANUARY);
      await change(on, "The cash line", [[1, CATEGORY, "Travel"]]);
    });
    const before = shows(built);
    const { done, lines } = await undoLast(built);
    expect(done).toMatchObject({ outcome: "finished", counts: { undone: 1, kept: 1 } });
    expect(lines).toEqual([`Kept. ${NOT_SURE}: Changed Category in Cash 2026`]);
    expect(shows(built)).toEqual(before);
    expect(built.fakes.sheet(FINANCE).cellAt(JANUARY, 1, MONTH_CATEGORY).text).toBe("Groceries");
  });

  it("leaves the rest when a line is added above between two of its changes, and goes on from there", async () => {
    const built = await build([BANK(), KIOSK(), BAKERY()]);
    await run(built, async (on) => {
      await change(on, "The kiosk", [[1, RECEIPT, "N/A"]]);
      await change(on, "The bakery", [[2, RECEIPT, "N/A"]]);
    });
    // The bakery is first, being the newer. The line added gives the kiosk's row to one that shows the same.
    const like = cashLine("07.01.2026", "Added by hand", "€1.00", "", "", "", "N/A");
    const sheet = built.fakes.sheet(FINANCE);
    const write = sheet.writeCells.bind(sheet);
    sheet.writeCells = async (...args) => {
      sheet.writeCells = write;
      await write(...args);
      // Once the undo has read the first one back: the write path reads it, then the undo.
      beforeRead(built, 2, () => sheet.tab(OWN_NAME).grid.splice(1, 0, like));
    };
    const { done } = await undoLast(built);
    expect(done).toMatchObject({ outcome: "finished", counts: { undone: 1, kept: 1 } });
    expect(shows(built)).toEqual(tabOf(BANK(), like, withCells(KIOSK(), { [RECEIPT]: "N/A" }), BAKERY()));

    expect((await undoLast(built)).done).toMatchObject({ outcome: "finished", counts: { undone: 1 } });
    expect(shows(built)).toEqual(tabOf(BANK(), like, KIOSK(), BAKERY()));
  });

  it("moves a file back once the cash line made for it is cleared, though nothing names the blank line", async () => {
    const built = await build();
    const { drive } = built.fakes;
    const inbox = drive.addPath(["2026 Demo Finances", "Demo test", INBOX]);
    const folder = drive.addPath(["2026 Demo Finances", "Demo test", FILED]);
    const scan = drive.putFile(inbox, "Scan 1.pdf", Buffer.from("scan")).id;
    await run(built, async (on) => {
      const logged = await on.ports.openDrive();
      await on.ports.under("move", "Moved it", () => logged.moveFile(scan, { from: inbox, to: folder, name: NAME }));
      await change(on, "The line", [
        [2, DATE, "10.01.2026"],
        [2, VENDOR, "Demo Bakery"],
        [2, AMOUNT, "€4.00"],
        [2, RECEIPT, { kind: "fileChip", uri: CHIP(scan) }],
      ]);
    });
    expect((await undoLast(built)).done).toMatchObject({ outcome: "finished", counts: { undone: 2 } });
    expect([shows(built), folderOf(built, scan)]).toEqual([tabOf(BANK(), KIOSK()), INBOX]);
  });
});

describe("an undo of a cash change that broke off", () => {
  /** What the filing writes on the line beside the chip, and the line's row. */
  const FILINGS: [string, number, [number, string][]][] = [
    ["a line", 1, [[CATEGORY, "Groceries"]]],
    [
      "a line it also reworded",
      1,
      [
        [VENDOR, "Demo Kiosk 24"],
        [AMOUNT, "€8.40"],
      ],
    ],
    [
      "a line it made",
      2,
      [
        [DATE, "10.01.2026"],
        [VENDOR, "Demo Bakery"],
        [AMOUNT, "€4.00"],
      ],
    ],
  ];

  it.each(FILINGS)(
    "once the cells were back, is finished with the file alone, though a line was added above: %s",
    async (_what, row, cells) => {
      const built = await build();
      const { change: id, scan } = await filed(built, row, cells);
      await breakOff(built, id, scan);
      expect([shows(built), folderOf(built, scan)]).toEqual([tabOf(BANK(), KIOSK()), FILED]);
      const like = withCells(BAKERY(), { [DATE]: "02.01.2026", [CATEGORY]: "Groceries", [RECEIPT]: "N/A" });
      grid(built).splice(1, 0, like);

      expect((await preview(built, at(id))).undo.map((u) => u.effect)).toEqual([`Moves ${NAME} back`]);
      expect((await undo(built, id))[0]).toBe(200);

      expect([shows(built), folderOf(built, scan)]).toEqual([tabOf(BANK(), like, KIOSK()), INBOX]);
      expect(await keptOf(built, at(id))).toEqual([expect.stringMatching(/^Already undone on /)]);
    },
  );

  it.each(FILINGS)(
    "before anything was written, is finished whole on its own line, though one was added above: %s",
    async (_what, row, cells) => {
      const built = await build();
      const { change: id, scan } = await filed(built, row, cells);
      sheetsDownOnce(built);
      expect((await undo(built, id))[0]).toBe(502);
      const like = withCells(BAKERY(), { [DATE]: "02.01.2026", [CATEGORY]: "Groceries" });
      like[RECEIPT] = structuredClone(grid(built)[row]![RECEIPT]!);
      like[RECEIPT]!.chipUris = [CHIP("another")];
      grid(built).splice(1, 0, like);

      expect((await undo(built, id))[0]).toBe(200);
      expect([shows(built), folderOf(built, scan)]).toEqual([tabOf(BANK(), like, KIOSK()), INBOX]);
    },
  );

  it.each(FILINGS)(
    "is not finished once a person filled a moved line in again by hand: %s",
    async (_what, row, cells) => {
      const built = await build();
      const { change: id, scan } = await filed(built, row, cells);
      const again = structuredClone(grid(built)[row]!);
      // The undo logs the line with another number than the change did, and with other words when the change set them.
      grid(built).splice(1, 0, withCells(BAKERY(), { [VENDOR]: "Added by hand" }));
      await breakOff(built, id, scan);
      grid(built)[row + 1] = again;
      const before = shows(built);
      expect(await keptOf(built, at(id))).toEqual([BY_HAND]);
      expect((await undo(built, id))[0]).toBe(422);
      expect([shows(built), folderOf(built, scan)]).toEqual([before, FILED]);
    },
  );

  // The later run logs the line by the words it has then, which the change's own rows don't have when it reworded it.
  const REWORDED: [string, [number, string][]][] = [
    ["a line it left the words of", [[CATEGORY, "Groceries"]]],
    [
      "a line it also reworded",
      [
        [AMOUNT, "€8.40"],
        [CATEGORY, "Groceries"],
      ],
    ],
  ];

  it.each(REWORDED)("is not finished once a later run set a moved line again: %s", async (_what, cells) => {
    const built = await build();
    const { change: id, scan } = await filed(built, 1, cells);
    // Nothing was written, so the line shows what the change left there all along.
    sheetsDownOnce(built);
    expect((await undo(built, id))[0]).toBe(502);
    grid(built).splice(1, 0, BAKERY());
    for (const value of ["", "Groceries"]) await changed(built, [[2, CATEGORY, value]], "Set it again");
    const before = shows(built);
    expect(await keptOf(built, at(id))).toEqual([
      expect.stringMatching(/^Changed by a later run on .*: Set it again$/),
    ]);
    expect((await undo(built, id))[0]).toBe(422);
    expect([shows(built), folderOf(built, scan)]).toEqual([before, FILED]);
  });

  it.each(REWORDED)("is finished though a later run set the line that has its number now: %s", async (_what, cells) => {
    const built = await build();
    const { change: id, scan } = await filed(built, 1, cells);
    sheetsDownOnce(built);
    expect((await undo(built, id))[0]).toBe(502);
    grid(built).splice(1, 0, BAKERY());
    await changed(built, [[1, CATEGORY, "Groceries"]]);
    expect((await undo(built, id))[0]).toBe(200);
    expect([shows(built), folderOf(built, scan)]).toEqual([
      tabOf(BANK(), withCells(BAKERY(), { [CATEGORY]: "Groceries" }), KIOSK()),
      INBOX,
    ]);
  });

  it("is not finished when a later run set the line again while another looked the same", async () => {
    const built = await build();
    const { change: id, scan } = await filed(built, 1);
    sheetsDownOnce(built);
    expect((await undo(built, id))[0]).toBe(502);
    // The log then has no words for the later change's line, and nothing says that it wasn't this one.
    grid(built).push(withCells(KIOSK(), { [DETAILS]: "twin" }));
    for (const value of ["", "Groceries"]) await changed(built, [[1, CATEGORY, value]]);
    grid(built).pop();
    const before = shows(built);
    expect(await keptOf(built, at(id))).toEqual(["Changed since the run, by hand or by another change"]);
    expect((await undo(built, id))[0]).toBe(422);
    expect([shows(built), folderOf(built, scan)]).toEqual([before, FILED]);
  });

  it("doesn't bring back a value that the undo of an older change has taken out since", async () => {
    const built = await build();
    const older = await changed(built, [[1, CATEGORY, "Groceries"]]);
    const { change: later, scan } = await filed(built, 1, [[CATEGORY, ""]]);
    await breakOff(built, later, scan);
    expect(shows(built)).toEqual(tabOf(BANK(), withCells(KIOSK(), { [CATEGORY]: "Groceries" })));
    expect((await undo(built, older))[0]).toBe(200);
    expect(shows(built)).toEqual(tabOf(BANK(), KIOSK()));

    expect(await keptOf(built, at(later))).toEqual([expect.stringMatching(/^Changed by the admin on /)]);
    expect((await undo(built, later))[0]).toBe(422);
    expect(shows(built)).toEqual(tabOf(BANK(), KIOSK()));
  });

  it("never writes another line that has the words the change replaced", async () => {
    // The kiosk's line is corrected to €8.40, and another line shows €8.00 and what the change left in Category.
    const other = withCells(KIOSK(), { [CATEGORY]: "Groceries", [DETAILS]: "another" });
    const built = await build([BANK(), KIOSK(), other]);
    const { change: id, scan } = await filed(built, 1, [
      [AMOUNT, "€8.40"],
      [CATEGORY, "Groceries"],
    ]);
    sheetsDownOnce(built);
    expect((await undo(built, id))[0]).toBe(502);
    grid(built).splice(1, 1);
    const before = shows(built);
    expect((await preview(built, at(id))).undo).toEqual([]);
    expect((await undo(built, id))[0]).toBe(422);
    expect([shows(built), folderOf(built, scan)]).toEqual([before, FILED]);
  });

  it("leaves the file when a person typed the line it cleared again, in other words, with the same receipt", async () => {
    const built = await build();
    const { change: id, scan } = await filed(built, 2, FILINGS[2]![2]);
    const receipt = structuredClone(grid(built)[2]![RECEIPT]!);
    await breakOff(built, id, scan);
    grid(built)[2] = [...cashLine("11.01.2026", "Demo Bakery", "€4.00").slice(0, RECEIPT), receipt];
    expect((await preview(built, at(id))).undo).toEqual([]);
    expect((await undo(built, id))[0]).toBe(422);
    expect(folderOf(built, scan)).toBe(FILED);
  });
});

describe("a cash change in the Runs history", () => {
  it("is told in its line's words, and so are its undo and one that didn't finish", async () => {
    const built = await build();
    const { scan } = await filed(built, 1);
    const last = async (): Promise<LogLastRunView> => {
      const log = (await (await get(built.app, "/api/log")).json()) as Extract<LogView, { state: "ready" }>;
      return log.last!;
    };
    const what = `Filed the receipt for ${KIOSK_WORDS}`;
    expect((await last()).lines).toMatchObject([{ what, undone: null, noUndo: null }]);
    // Its line goes elsewhere before the undo, which logs it by the same words.
    grid(built).splice(1, 0, BAKERY());

    built.fakes.drive.failMove = scan;
    expect((await undoLast(built)).done).toMatchObject({ outcome: "failed" });
    expect((await last()).lines).toMatchObject([
      { what, undoUnfinished: true, undone: expect.stringMatching(/^Its undo on .* didn't finish$/) },
    ]);
    built.fakes.drive.failMove = null;
    await undoLast(built);
    expect((await last()).lines).toMatchObject([{ what, undone: expect.stringMatching(/^Undone on /) }]);

    const log = (await (await get(built.app, "/api/log")).json()) as Extract<LogView, { state: "ready" }>;
    const undos = log.entries.filter((e) => e.tags.includes("Undo"));
    const told = await Promise.all(
      undos.map(async ({ id }) => (await (await get(built.app, `/api/log/runs/${id}`)).json()) as LogRunView),
    );
    // Newest first: the second undo had only the file left.
    expect(told.map((r) => r.lines)).toMatchObject([
      [{ what: `Moved ${NAME} to ${INBOX}`, noUndo: "An undo can't be undone" }],
      [{ what: `Changed Category and Receipt for ${KIOSK_WORDS}`, noUndo: "An undo can't be undone" }],
    ]);
    const shown = JSON.stringify([log, told]);
    expect(shown).not.toMatch(/\brow \d|\bD2\b|\bG3\b/i);
  });
});

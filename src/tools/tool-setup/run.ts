// Sets up a program's tool spreadsheet (ADR 0001): finds or makes the Tool folder, the tool spreadsheet in
// it and every registered tab, then gives Settings a row for each setting it lacks and, with --from-config, fills
// blank Values, gives config.json's finance sheet its year's row in the Finance sheets tab, and fills an empty Categories
// tab from that sheet's dropdown. With --import-rules it fills the empty rule tabs from the alias file, once. It runs again
// safely: what exists is kept, and a filled cell is never written over (invariant 4). Drive and Sheets go through narrow
// ports.

import { type Config, drivePlace } from "../../shared/config";
import { FINANCE_SHEETS_TAB } from "../../shared/finance-sheets/list";
import type { SharedDrive } from "../../shared/google/drive";
import type { SheetsPorts } from "../../shared/ports";
import {
  CATEGORIES_HEADERS,
  CATEGORIES_TAB,
  OTHER_CREDITS_SETTING,
  readSettings,
  SETTINGS_TAB,
  type SettingsProblem,
} from "../../shared/settings";
import { buildUpdateCellsRequest, type CellInfo, type CellWrite } from "../../shared/sheet-cells";
import { toolFolderName, toolSpreadsheetName } from "../../shared/tool-spreadsheet";
import { type ChangeKeys, NO_KEYS } from "../../shared/write-path/changes";
import { type CategoriesPlan, type CategorySource, planCategories, readDropdown } from "./categories";
import { emptyTab, isBlank, withWrites } from "./empty-tab";
import { type FinanceSheetPlan, type FinanceSheetSource, planFinanceSheet } from "./finance-sheets";
import { planSettings } from "./plan";
import { nothingImported, planRules, type RulesImport, type RulesSource } from "./rules";
import { TOOL_TABS, type ToolTab } from "./tabs";

// The run lock tells whose a tool spreadsheet is by these names too, so they are made in shared/.
export { toolFolderName, toolSpreadsheetName };

export type ToolSetupDrive = Pick<
  SharedDrive,
  "driveId" | "findFolder" | "createFolder" | "findSpreadsheet" | "createSpreadsheet" | "parentOf"
>;
export type ToolSetupSheets = Pick<SheetsPorts, "listTabs" | "readCells" | "writeCells" | "batchUpdate" | "addTab">;

export interface ToolSetupPorts {
  drive: ToolSetupDrive;
  openSheets: (spreadsheetId: string) => Promise<ToolSetupSheets>;
  /** With --from-config: what an empty Categories tab is filled from. Without it the tab is left as it is. */
  categoriesFrom?: CategorySource;
  /** With --from-config: the finance sheet that gets a row in the Finance sheets tab, unless it has one. */
  financeSheetFrom?: FinanceSheetSource;
  /** With --import-rules: the alias file's rules, for empty rule tabs. Without it they are left as they are. */
  rulesFrom?: RulesSource;
  /** Tells the log which writes are one Change; `NO_KEYS` by default. */
  keys?: ChangeKeys;
  /**
   * The run lock's: asked before each tab, and before the Settings rows, the finance sheet's row, the Categories rows and
   * the rules. A Settings tab made in this run still gets its rows, which bring its header.
   */
  shouldStop?: () => boolean;
}

export interface ToolSetupOptions {
  dryRun: boolean;
  /** Production's Tool folder, at the drive's root; else the test copy's, in the test folder. */
  production: boolean;
  /** Production's Tool folder name; the test copy's adds " (test copy)". */
  folderName: string;
  /**
   * Folder names from the drive's root to the folder the Tool folder goes in: [] for production. They must exist.
   * Not used on the test copy when `knownId` is set: the Tool folder is then the one that spreadsheet is in.
   */
  parentPath: readonly string[];
  /** Each setting's value by name, to fill blank Values (--from-config); null to fill none. */
  fromConfig: Readonly<Record<string, string>> | null;
  /** The tool spreadsheet ID config.json already has for this target, if any. */
  knownId: string | null;
  /**
   * Where the folders are, as config.json names it: the shared drive, or in My Drive mode the folder in its
   * place, when Settings' Shared drive stays blank.
   */
  driveRoot: Pick<Config, "sharedDriveName" | "myDriveFolderName">;
}

export interface ToolSetupResult {
  dryRun: boolean;
  production: boolean;
  folder: { name: string; created: boolean };
  /** The ID is null in a dry run that would make the spreadsheet. */
  spreadsheet: { name: string; id: string | null; created: boolean };
  tabsAdded: string[];
  /** Settings given a row, by name. */
  rowsAdded: string[];
  /** Settings whose blank Value was filled from config.json, by name. */
  valuesFilled: string[];
  /** The year config.json's finance sheet was given a row for; null when it got none. */
  financeSheetAdded: number | null;
  /** The Categories given a row, in the tab's order. */
  categoriesAdded: string[];
  /** The dropdown's options that got no row, each being another one in other capitals or spaces. */
  categoriesLeftOut: CategoriesPlan["leftOut"];
  /** What the rules import did; null without --import-rules. `otherCredits`: it filled Other credits category. */
  rules: (RulesImport & { otherCredits: boolean }) | null;
  /** What readSettings finds in Settings afterwards: the settings still to fill in, and warnings. */
  settings: SettingsProblem[];
  /** Something that needs support: the run did its work, but this is wrong. */
  problems: string[];
}

const TAB_WHY = "A tab the tool needs";
const FINANCE_SHEET_WHY = "A year's finance sheet, from config.json";
const CATEGORY_WHY = "A Category from the finance sheet's dropdown";
const RULES_WHY = "The alias file's vendor rules, imported once";
const NO_CATEGORIES: CategoriesPlan = { writes: [], rows: [], leftOut: [] };

/**
 * A live run's check before it takes the run lock: the lock and the log go to the spreadsheet config.json names, so
 * it refuses here when that isn't the one it would set up. With no ID there, nothing is locked or logged.
 */
export async function refuseWrongSpreadsheet(
  openDrive: () => Promise<ToolSetupDrive>,
  opts: ToolSetupOptions,
): Promise<void> {
  if (opts.dryRun || opts.knownId === null) return;
  await lookUp(await openDrive(), opts);
}

/** What exists already, by ID. A spreadsheet other than the one config.json names refuses a live run. */
async function lookUp(
  drive: ToolSetupDrive,
  opts: ToolSetupOptions,
): Promise<{ parentId: string; folderId: string | null; sheetId: string | null; problems: string[] }> {
  const folderName = toolFolderName(opts.folderName, opts.production);
  const sheetName = toolSpreadsheetName(folderName);

  // The test copy's Tool folder stays under the year it was made in, so a known spreadsheet's own folder is used.
  const knownFolderId = opts.production || opts.knownId === null ? null : await folderOf(drive, opts);

  let parentId = drive.driveId;
  for (const [i, name] of knownFolderId === null ? opts.parentPath.entries() : []) {
    const id = await drive.findFolder(parentId, name);
    if (id === null) {
      const above = opts.parentPath.slice(0, i);
      const under = above.length > 0 ? `, under ${above.join("/")}` : "";
      throw new Error(`Folder "${name}" not found in ${drivePlace(opts.driveRoot)}${under}. Make it, then run again.`);
    }
    parentId = id;
  }

  const folderId = knownFolderId ?? (await drive.findFolder(parentId, folderName));
  const sheetId = folderId === null ? null : await drive.findSpreadsheet(folderId, sheetName);
  if (opts.knownId === null || opts.knownId === sheetId) return { parentId, folderId, sheetId, problems: [] };
  // Going on would lock and log one spreadsheet and set up another, or make a second one.
  // A known spreadsheet's own folder can be another one, such as production's when the two IDs are swapped.
  const place = knownFolderId === null ? `"${folderName}"` : "the folder it's in";
  const why =
    sheetId === null
      ? `${configNames(opts)}, but there is no "${sheetName}" in ${place}. Check that ID. If it's right, give ` +
        "the spreadsheet that name again. If not, correct it or take it out of config.json. Then run again."
      : `${configNames(opts)}, but the one in "${folderName}" is ${sheetId}. Check which is right.`;
  if (!opts.dryRun) throw new Error(why);
  return { parentId, folderId, sheetId, problems: [why] };
}

export async function runToolSetup(ports: ToolSetupPorts, opts: ToolSetupOptions): Promise<ToolSetupResult> {
  const { drive } = ports;
  const keys = ports.keys ?? NO_KEYS;
  const folderName = toolFolderName(opts.folderName, opts.production);
  const sheetName = toolSpreadsheetName(folderName);

  const found = await lookUp(drive, opts);
  const { parentId, problems } = found;
  let { folderId, sheetId } = found;
  const folderCreated = folderId === null;
  const sheetCreated = sheetId === null;

  // Every tab's cells, so a run that stopped part-way is finished: a registered tab it left empty gets its header.
  let sheets = sheetId === null ? null : await ports.openSheets(sheetId);
  const grids = new Map<string, CellInfo[][]>();
  for (const tab of sheets ? await sheets.listTabs() : []) grids.set(tab.title, await sheets!.readCells(tab.title));
  const missing = TOOL_TABS.filter((t) => !grids.has(t.title));
  for (const tab of TOOL_TABS) {
    if (tab.title === SETTINGS_TAB) continue;
    const { lost, twice } = columnsWrong(tab, grids.get(tab.title) ?? []);
    const header = `The ${tab.title} tab's header has`;
    if (lost.length > 0) {
      problems.push(`${header} no ${lost.join(", ")}. Add it by hand: the app can't read the tab.`);
    }
    if (twice.length > 0) {
      problems.push(`${header} ${twice.join(", ")} more than once. Keep one: the app can't read the tab.`);
    }
  }
  const cellsOf = (tab: string): CellInfo[][] => grids.get(tab) ?? [];
  let financeSheet: FinanceSheetPlan | null = null;
  if (ports.financeSheetFrom) {
    const planned = await planFinanceSheet(cellsOf(FINANCE_SHEETS_TAB), ports.financeSheetFrom);
    if (planned !== null && "problems" in planned) problems.push(...planned.problems);
    else financeSheet = planned;
  }
  let categories = NO_CATEGORIES;
  const room = ports.categoriesFrom ? emptyTab(cellsOf(CATEGORIES_TAB), CATEGORIES_HEADERS) : null;
  if (ports.categoriesFrom && room !== null) {
    const dropdown = await readDropdown(ports.categoriesFrom);
    if ("problem" in dropdown) problems.push(dropdown.problem);
    else categories = planCategories(room, dropdown.options, ports.categoriesFrom.program);
  }
  const settingsRead = readSettings(cellsOf(SETTINGS_TAB));
  let rules = ports.rulesFrom
    ? planRules(
        ports.rulesFrom,
        cellsOf,
        withWrites(cellsOf(CATEGORIES_TAB), CATEGORIES_HEADERS, categories.writes),
        settingsRead.values.otherCreditsCategory ?? "",
      )
    : null;
  problems.push(...(rules?.problems ?? []));
  const fromRules: Record<string, string> = rules ? { [OTHER_CREDITS_SETTING]: rules.otherCreditsCategory } : {};
  const plan = planSettings(cellsOf(SETTINGS_TAB), opts.fromConfig, fromRules);
  /** What the run did, or in a dry run would do: less than the plan when it was told to stop. */
  let added = missing;
  let settingsWritten = true;

  if (!opts.dryRun) {
    folderId ??= await drive.createFolder(parentId, folderName);
    sheetId ??= await drive.createSpreadsheet(folderId, sheetName);
    sheets ??= await ports.openSheets(sheetId);
    const current = await sheets.listTabs();
    // Google gives a new spreadsheet one empty tab. While it is still the only tab and still empty (here, or after
    // a run that stopped), the first missing tab takes it over rather than sit beside it.
    const only = current.length === 1 ? current[0]! : undefined;
    let spare =
      only &&
      !TOOL_TABS.some((t) => t.title === only.title) &&
      isBlank(grids.get(only.title) ?? (await sheets.readCells(only.title)))
        ? only
        : undefined;
    // Each tab, its header included, is one Change in the log; each Settings row is its own.
    const tabKey = (title: string): string => `tab:${title}`;
    for (const tab of TOOL_TABS) {
      const there = current.find((t) => t.title === tab.title);
      if (tab.title !== SETTINGS_TAB && there && isBlank(grids.get(tab.title)!)) {
        if (ports.shouldStop?.()) break;
        await keys.under(tabKey(tab.title), TAB_WHY, () => sheets!.writeCells(there.sheetId, tabWrites(tab)));
      }
    }
    for (const [n, tab] of missing.entries()) {
      if (ports.shouldStop?.()) {
        added = missing.slice(0, n);
        break;
      }
      await keys.under(tabKey(tab.title), TAB_WHY, async () => {
        let tabId: number;
        if (spare) {
          // Never under the run lock: with the lock held, the Run lock tab is there, so the spreadsheet has no spare.
          await sheets!.batchUpdate([
            { updateSheetProperties: { properties: { sheetId: spare.sheetId, title: tab.title }, fields: "title" } },
          ]);
          tabId = spare.sheetId;
          spare = undefined;
        } else {
          tabId = (await sheets!.addTab(tab.title)).sheetId;
        }
        // Settings' header comes with its rows.
        if (tab.title !== SETTINGS_TAB) await sheets!.writeCells(tabId, tabWrites(tab));
      });
    }
    for (const { row, why } of plan.rows) {
      keys.assign(why === TAB_WHY ? tabKey(SETTINGS_TAB) : `setting:${row}`, why, {
        cells: [{ tab: SETTINGS_TAB, row }],
      });
    }
    const settingsMade = added.some((t) => t.title === SETTINGS_TAB);
    if (plan.writes.length > 0 && !settingsMade && ports.shouldStop?.()) {
      settingsWritten = false;
    } else {
      const settingsTab = (await sheets.listTabs()).find((t) => t.title === SETTINGS_TAB)!;
      await sheets.writeCells(settingsTab.sheetId, plan.writes);
    }
    if (financeSheet !== null) {
      if (ports.shouldStop?.()) {
        financeSheet = null;
      } else {
        const { writes } = financeSheet;
        const { sheetId: tabId } = (await sheets.listTabs()).find((t) => t.title === FINANCE_SHEETS_TAB)!;
        await keys.under("finance-sheet", FINANCE_SHEET_WHY, () => sheets!.writeCells(tabId, writes));
      }
    }
    // One write for them all, so a tab never holds some of its Categories: a later run would leave it at that.
    if (categories.rows.length > 0) {
      if (ports.shouldStop?.()) {
        categories = NO_CATEGORIES;
      } else {
        for (const { row } of categories.rows) {
          keys.assign(`category:${row}`, CATEGORY_WHY, { cells: [{ tab: CATEGORIES_TAB, row }] });
        }
        const categoriesTab = (await sheets.listTabs()).find((t) => t.title === CATEGORIES_TAB)!;
        await sheets.writeCells(categoriesTab.sheetId, categories.writes);
      }
    }
    // All three tabs in one batch, and so one Change: with rules in only one of them, a later run would import no more.
    if (rules !== null && rules.writes.some((t) => t.writes.length > 0)) {
      if (ports.shouldStop?.()) {
        rules = nothingImported("The run was stopped before the rules.");
      } else {
        const tabs = new Map((await sheets.listTabs()).map((t) => [t.title, t.sheetId]));
        const requests = rules.writes.flatMap(({ tab, writes }) =>
          writes.map((w) => buildUpdateCellsRequest(tabs.get(tab)!, w)),
        );
        await keys.under("rules", RULES_WHY, () => sheets!.batchUpdate(requests));
      }
    }
  }
  const settings = settingsWritten ? plan.after : cellsOf(SETTINGS_TAB);

  return {
    dryRun: opts.dryRun,
    production: opts.production,
    folder: { name: folderName, created: folderCreated },
    spreadsheet: { name: sheetName, id: sheetId, created: sheetCreated },
    tabsAdded: added.map((t) => t.title),
    rowsAdded: settingsWritten ? plan.rowsAdded : [],
    valuesFilled: settingsWritten ? plan.valuesFilled : [],
    financeSheetAdded: financeSheet?.year ?? null,
    categoriesAdded: categories.rows.map((r) => r.category),
    categoriesLeftOut: categories.leftOut,
    rules: rules && { ...rules.result, otherCredits: settingsWritten && plan.filledFromRules.length > 0 },
    settings: readSettings(settings, { myDriveMode: opts.driveRoot.myDriveFolderName !== undefined }).problems,
    problems,
  };
}

/** A message's start: which ID in config.json to look at. */
function configNames(opts: ToolSetupOptions): string {
  return `config.json's "${opts.production ? "toolSpreadsheetId" : "testToolSpreadsheetId"}" names tool spreadsheet ${opts.knownId}`;
}

async function folderOf(drive: ToolSetupDrive, opts: ToolSetupOptions): Promise<string> {
  try {
    return await drive.parentOf(opts.knownId!);
  } catch (err) {
    throw new Error(
      `${configNames(opts)}, but its folder wasn't found: ${err instanceof Error ? err.message : String(err)}`,
      { cause: err },
    );
  }
}

/**
 * The columns a registered tab was made with that its header row no longer has, or has more than once; none for a tab left
 * empty, which gets its header. Settings has a check of its own. The header row is the one, of the first ten, that has
 * the most of them.
 */
function columnsWrong(tab: ToolTab, cells: readonly (readonly CellInfo[])[]): { lost: string[]; twice: string[] } {
  if (isBlank(cells)) return { lost: [], twice: [] };
  const normalise = (s: string): string => s.trim().replace(/\s+/g, " ").toLowerCase();
  const wrongIn = (row: readonly CellInfo[]) => {
    const names = row.map((c) => normalise(c.text));
    const times = (h: string): number => names.filter((n) => n === normalise(h)).length;
    return { lost: tab.header.filter((h) => times(h) === 0), twice: tab.header.filter((h) => times(h) > 1) };
  };
  return cells
    .slice(0, 10)
    .map(wrongIn)
    .reduce((fewest, wrong) => (wrong.lost.length < fewest.lost.length ? wrong : fewest));
}

/** A new tab's header and the rows under it, leaving empty cells unwritten. */
function tabWrites(tab: ToolTab): CellWrite[] {
  return [tab.header, ...(tab.rows ?? [])].flatMap((cells, row) =>
    cells.flatMap((text, col): CellWrite[] => (text === "" ? [] : [{ row, col, value: { kind: "text", text } }])),
  );
}

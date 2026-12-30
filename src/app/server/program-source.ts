// The app's program: read from the tool spreadsheet's Settings tab, as support filled it in, and its Finance sheets tab,
// the list of the years' finance sheets. The launch program says where the tool spreadsheet is: config.json's under
// `npm run app`, and in the installed app the one the admin picked at first run, whose own Settings say whether it is
// production's.

import { resolveToolSpreadsheet, type SpreadsheetTarget } from "../../shared/config";
import { FINANCE_SHEETS_TAB, type FinanceSheet, readFinanceSheets } from "../../shared/finance-sheets/list";
import { isGivenName } from "../../shared/legal-name";
import { PlainError } from "../../shared/plain-error";
import type { SheetsPorts } from "../../shared/ports";
import { PROBLEM_WORDS } from "../../shared/problem-report/codes";
import {
  financeSheetsErrors,
  launchFromDataFolder,
  type ListRead,
  type Program,
  programFromSettings,
  settingsErrors,
} from "../../shared/program";
import { readSettings, SETTINGS_TAB, type SettingValues } from "../../shared/settings";
import type { CellInfo } from "../../shared/sheet-cells";
import { wrongToolSpreadsheet } from "../../shared/tool-spreadsheet";
import type { OpeningRead } from "./opening-read";
import { notTheDemoWorlds } from "./rehearsal";
import { ownWords, told } from "./told";

export interface ProgramRead {
  program: Program;
  /** Why Settings couldn't be used, in words a screen may show, or null. */
  problem: string | null;
  /** The error that is the problem, when it isn't settings to fix: kept for support, and never shown. */
  error?: unknown;
  /**
   * When the problem is something to fix in Settings or the list of finance sheets: each one, a sentence naming the
   * setting or the Finance sheets tab. First run words its own refusal.
   */
  toFix?: string[];
  /**
   * Each setting this read found, by key, also while others need fixing. Absent when it reached none of them. The
   * Settings page's answer takes it, and the list of what a problem report may not hold: never the server's log or a
   * problem.
   */
  values?: Partial<SettingValues>;
  /** A rehearsal was given a tool spreadsheet that isn't the demo world's: nothing to fix, and `program` names none. */
  refused?: true;
  /** The tool spreadsheet as this read found it, so a request that needs one of its other tabs doesn't list them again. */
  tool: ToolSeen;
}

export type ToolSeen =
  /** Nothing names one. */
  | { state: "none" }
  /** It's the wrong one, or Google couldn't read it. */
  | { state: "unusable" }
  /** Its tabs' titles, and the labels its Settings give items. Settings may still need fixing. */
  | { state: "seen"; tabs: string[]; itemLabels: string[] };

export interface ProgramSourceOptions {
  /** The program the launcher built: from config.json, or launchFromDataFolder in the installed app. */
  launch: Program;
  /** Read production's tool spreadsheet rather than the test copy's. Unused with `picked`: Settings decide. */
  production: boolean;
  /** Read which month of a finished year is open for changes (AppOptions.opensMonths). */
  opensMonths?: boolean;
  open: (target: SpreadsheetTarget) => Promise<Pick<SheetsPorts, "overview" | "readCells">>;
  /**
   * The installed app's tool spreadsheet, picked at first run (the data folder's tool-spreadsheet.json), or null before
   * the pick. When given, its own Settings say whether it is production's: a blank Test folder is.
   */
  picked?: () => string | null;
  /**
   * What to fix in the Shared drive these Settings name, or null when it's the tool spreadsheet's own drive
   * (tool-drive.ts). Throws when Drive can't say. Asked only once Settings have nothing else to fix, and never in My
   * Drive mode, where config.json or a rehearsal's file names the folder and Settings name no drive.
   */
  sharedDriveToFix: (program: Program, tool: SpreadsheetTarget) => Promise<string | null>;
  /** The time in ms; Date.now when absent. */
  now?: () => number;
}

/** How old a save's read of Settings may be for the months read after it: a save takes a few seconds. */
const GOOD_FOR_MONTHS_MS = 15_000;

/** The settings that name somebody, or the program. Each is required, so Settings with nothing to fix give them all. */
const NAMES = ["programName", "legalName", "signer", "supportName"] as const;

/**
 * Reads Settings and the list of finance sheets fresh when asked (the months screen's read, and Start) and otherwise
 * answers from the last good read, so the screens' polls add no Sheets reads. A problem is never answered from the last
 * read: the next request reads again, so the run panel's lock poll sees a setting support fixed, or Google back. While
 * both stay the same it gives the same program object, across a problem too: the app keeps one program's ports, and its
 * Amazon session, by that object.
 */
export class ProgramSource {
  private last: ProgramRead | null = null;
  /** When the last read was begun. */
  private lastAt = 0;
  /** A read that the next read of the months takes as its own, and when it was begun. */
  private forMonths: { at: number; read: ProgramRead } | null = null;
  private readonly now: () => number;
  /** The last program read from Settings, and its key, so the same Settings give back this object. */
  private settled: { program: Program; key: string } | null = null;
  /** The last program given while a setting needed fixing, and its key, so the same Settings give back this object. */
  private fixing: { program: Program; key: string } | null = null;
  /** The list the last read of this tool spreadsheet gave; null once a read found that it can't be used. */
  private listed: { toolId: string; list: readonly FinanceSheet[] } | null = null;
  /** The picked tool spreadsheet's launch program, kept by ID so a read with a problem gives the same object. */
  private pickedLaunch: Program | null = null;
  /** Whether the picked tool spreadsheet's last read Settings were production's. */
  private pickedProduction = false;
  /** The last Support email a read could use, whatever else needed fixing. */
  private support: string | null = null;
  /** Support as the last read that reached Settings found them: each null when they gave none that can be used. */
  private contact: { name: string | null; email: string | null } = { name: null, email: null };

  constructor(private readonly opts: ProgramSourceOptions) {
    this.now = opts.now ?? Date.now;
  }

  /**
   * The program from Settings. While Settings can't be used (no tool spreadsheet, the wrong one, no Settings tab, a
   * setting or the list of finance sheets to fix, or Google can't read it), the launch program, and the problem: a
   * writing run refuses, naming the problem, and the screens that only read still work as long as the list can be used
   * or was, just before Google stopped answering. Without it they show nothing rather than one year as if it were all.
   * While it's a setting to fix, launchWith adds what the others say. When only the Shared drive is wrong, or Drive can't
   * say, the program is still Settings' own: the screens that only read need nothing else.
   *
   * `opening`: a click's first request, sent just now, whose Settings and list of finance sheets this read takes.
   */
  async read(opts: { fresh: boolean; forMonths?: true; opening?: OpeningRead }): Promise<ProgramRead> {
    const { forMonths } = this;
    if (opts.fresh) this.forMonths = null;
    if (!opts.fresh && this.last?.problem === null) return this.last;
    const age = forMonths === null ? -1 : this.now() - forMonths.at;
    if (opts.forMonths && forMonths?.read === this.last && age >= 0 && age < GOOD_FOR_MONTHS_MS) return forMonths!.read;
    const at = this.now();
    this.last = await this.readSettings(opts.opening);
    this.lastAt = at;
    return this.last;
  }

  /**
   * A bank line was just saved on Settings that were read anew for it. The page reads the months right after, and that one
   * read takes those Settings rather than read them a second time.
   */
  goodForMonths(): void {
    if (this.last?.problem === null) this.forMonths = { at: this.lastAt, read: this.last };
  }

  /** What the last read gave, its problem too, or null before the first. */
  lastRead(): ProgramRead | null {
    return this.last;
  }

  /** The last read's program, or the launch program before the first read. */
  latest(): Program {
    return this.last?.program ?? this.launch();
  }

  /**
   * Whether the program's spreadsheets are production's: `npm run app --production`, or in the installed app, what the
   * picked tool spreadsheet's last read Settings said (false before a read).
   */
  production(): boolean {
    return this.opts.picked ? this.pickedProduction : this.opts.production;
  }

  /**
   * The Support email from the last read of Settings that had one, or null. The launch program names no support, and a
   * read with another setting to fix gives that program, so this is kept apart from it. For telling support's account by:
   * a cleared address must not make it look like the admin's.
   */
  supportEmail(): string | null {
    return this.support;
  }

  /**
   * Support's name and email as the last read that reached Settings found them, whatever else in them needs fixing: who
   * Report a Problem names, and where the email goes. A read that couldn't reach them changes nothing.
   */
  supportAsRead(): { name: string | null; email: string | null } {
    return this.contact;
  }

  /** The last program Settings gave whole, also while they can't be read now: its names stay out of a report. */
  lastWhole(): Program | null {
    return this.settled?.program ?? null;
  }

  /**
   * Whether the tool spreadsheet this Mac uses now has given every name in NAMES, so that a report can keep them out. What
   * another one's Settings gave, before this Mac changed over to it, says nothing of its names.
   */
  namesKnown(): boolean {
    const launch = this.launch();
    const ofThisOne = ({ toolSpreadsheetId, testToolSpreadsheetId }: Program): boolean =>
      toolSpreadsheetId === launch.toolSpreadsheetId && testToolSpreadsheetId === launch.testToolSpreadsheetId;
    const given: Partial<Record<(typeof NAMES)[number], string | null>>[] = [launch];
    if (this.last?.values !== undefined && ofThisOne(this.last.program)) given.push(this.last.values);
    if (this.settled !== null && ofThisOne(this.settled.program)) given.push(this.settled.program);
    return NAMES.every((name) => given.some((values) => isGivenName(values[name])));
  }

  private launch(): Program {
    if (!this.opts.picked) return this.opts.launch;
    const id = this.opts.picked();
    if (id === null) return this.opts.launch;
    if (this.pickedLaunch?.toolSpreadsheetId !== id)
      this.pickedLaunch = launchFromDataFolder(id, this.opts.launch.myDriveFolderName);
    return this.pickedLaunch;
  }

  /** The installed app on the demo world (rehearsal.ts): it has a pick, and its launch names a My Drive folder. */
  private rehearsal(): boolean {
    return this.opts.picked !== undefined && this.opts.launch.myDriveFolderName !== undefined;
  }

  /**
   * The launch program while a setting needs fixing, with what can still be used: the list of finance sheets, and the
   * program's own date and money formats, each when it can be read. The installed app's launch program names no shared
   * drive, so it takes the one Settings name too: the log, which only the drive holds, can still be read. So it does the
   * Test folder and the Year folder, by which a test copy's finance sheet is told from production's. The same object while
   * these stay.
   */
  private launchWith(
    launch: Program,
    list: readonly FinanceSheet[] | null,
    { dateFormat, moneyFormat, sharedDrive, testFolder, yearFolder }: Partial<SettingValues> = {},
  ): Program {
    const { picked } = this.opts;
    const program: Program = {
      ...launch,
      financeSheets: list,
      ...(dateFormat ? { dateFormat } : {}),
      ...(moneyFormat ? { moneyFormat } : {}),
      ...(picked && sharedDrive ? { sharedDriveName: sharedDrive } : {}),
      ...(picked && testFolder ? { testDriveFolder: testFolder } : {}),
      ...(picked && yearFolder ? { yearFolderTemplate: yearFolder } : {}),
    };
    const key = JSON.stringify(program);
    if (key === JSON.stringify(launch)) return launch;
    if (this.fixing?.key !== key) this.fixing = { program, key };
    return this.fixing.program;
  }

  private settle(program: Program): Program {
    const key = JSON.stringify(program);
    if (this.settled?.key !== key) this.settled = { program, key };
    return this.settled.program;
  }

  private async readSettings(opening?: OpeningRead): Promise<ProgramRead> {
    const launch = this.launch();
    let seen: ToolSeen = { state: "none" };
    let toolId: string | null = null;
    try {
      if (this.opts.picked && launch.toolSpreadsheetId === null) throw new PlainError(NOTHING_PICKED);
      const target = resolveToolSpreadsheet(launch, { production: this.production() });
      toolId = target.id;
      seen = { state: "unusable" };
      const opened = await this.opts.open(target);
      const sheets = opening?.forSettings(opened, target.id) ?? opened;
      const { name, tabs } = await sheets.overview();
      const settingsTab = tabs.some((t) => t.title === SETTINGS_TAB);
      let reading: Promise<CellInfo[][]> | null = null;
      const cells = async () => (settingsTab ? (reading ??= sheets.readCells(SETTINGS_TAB)) : null);
      // The other tool spreadsheet's Settings would otherwise be called wrong for this one, and a person would change
      // them. A run is refused again where it takes the lock (takeLock).
      if (!this.opts.picked) {
        const wrong = await wrongToolSpreadsheet(this.production() ? "production" : "test copy", name, cells);
        if (wrong !== null) throw new PlainError(wrong);
      }
      const hasList = tabs.some((t) => t.title === FINANCE_SHEETS_TAB);
      const [settings, listed] = await Promise.all([
        cells(),
        settingsTab && hasList ? sheets.readCells(FINANCE_SHEETS_TAB) : null,
      ]);
      const refusal = this.rehearsal() ? notTheDemoWorlds(name, settings) : null;
      if (refusal !== null) return { program: this.opts.launch, problem: refusal, refused: true, tool: seen };
      // In My Drive mode config.json, or a rehearsal's file, names the drive, so Settings' Shared drive stays blank.
      const read = readSettings(settings ?? [], {
        myDriveMode: launch.myDriveFolderName !== undefined,
      });
      seen = { state: "seen", tabs: tabs.map((t) => t.title), itemLabels: read.values.itemLabels ?? [] };
      if (settings === null) throw new PlainError(NO_SETTINGS_TAB);
      this.contact = { name: read.values.supportName || null, email: read.values.supportEmail || null };
      if (this.contact.email !== null) this.support = this.contact.email;
      // Never a rehearsal's: production's were refused above, and a Test folder that can't be read is one to fix.
      if (this.opts.picked && !this.rehearsal()) this.pickedProduction = !read.values.testFolder;
      const tool = resolveToolSpreadsheet(launch, { production: this.production() });
      const listRead: ListRead = listed === null ? null : readFinanceSheets(listed, { opened: this.opts.opensMonths });
      const listErrors = financeSheetsErrors(listRead, launch, tool);
      // Whose the list is has to be certain: a test copy's opened as production's couldn't be told from it on a screen.
      const isWhose = read.values.testFolder !== undefined && (read.values.testFolder === null) === tool.isProduction;
      const list = listRead?.ok && listErrors.length === 0 && isWhose ? listRead.list : null;
      this.listed = list && { toolId: tool.id, list };
      const errors = [...settingsErrors(read, launch, tool), ...listErrors];
      // With no header row, no setting was read.
      const found = Object.keys(read.values).length > 0 ? { values: read.values } : {};
      if (errors.length > 0) {
        return { program: this.launchWith(launch, list, read.values), ...needFixing(errors), ...found, tool: seen };
      }
      const program = this.settle(programFromSettings(read, launch, tool, listRead));
      return { program, ...(await this.checkSharedDrive(program, tool)), ...found, tool: seen };
    } catch (err) {
      // The app's own refusal, such as a tool spreadsheet that is the wrong one, says nothing for the list either.
      if (ownWords(err) !== null) this.listed = null;
      const list = this.listed?.toolId === toolId ? this.listed!.list : null;
      return { program: this.launchWith(launch, list), problem: unread(err), error: err, tool: seen };
    }
  }

  private async checkSharedDrive(
    program: Program,
    tool: SpreadsheetTarget,
  ): Promise<Pick<ProgramRead, "problem" | "toFix" | "error">> {
    if (program.myDriveFolderName !== undefined) return { problem: null };
    try {
      const toFix = await this.opts.sharedDriveToFix(program, tool);
      return toFix === null ? { problem: null } : needFixing([toFix]);
    } catch (err) {
      return { problem: unread(err), error: err };
    }
  }
}

/** The problem while there are settings to fix, each a sentence naming its setting. */
function needFixing(errors: string[]): { problem: string; toFix: string[] } {
  return { problem: [SETTINGS_NEED_FIXING, ...errors].join(" "), toFix: errors };
}

/** Why Settings couldn't be read, for a screen: Google names a file by its ID, which is real data. */
function unread(err: unknown): string {
  return told(err, PROBLEM_WORDS["tool-unread"].stuck);
}

export const NO_SETTINGS_TAB = "The tool spreadsheet has no Settings tab. Ask support to run tool-setup.";

/** The installed app before first run's pick: setup's gate answers first, so a screen never shows it. */
export const NOTHING_PICKED = "No tool spreadsheet is picked on this Mac yet.";

/** What the run panel says first while Settings have an error; each setting to fix follows as its own sentence. */
export const SETTINGS_NEED_FIXING = "Runs can't start until the tool spreadsheet's Settings are fixed.";

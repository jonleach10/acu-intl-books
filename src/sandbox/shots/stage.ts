// A scene's app (docs/sandbox.md, Stage 2): a fresh sandbox run of the seed, so every scene starts from the same
// finished demo state and one scene's run never shows in the next, then the scene's setup, then the app's server on
// the run's fake ports, as the launcher builds it on the real ones. No socket here: run.ts listens on 127.0.0.1, and
// the tests send requests in-process.

import type { Hono } from "hono";
import type { ImportPreview, ReleaseNotes } from "../../app/api";
import { type AppVariables, createApp } from "../../app/server/app";
import type { AssetStore } from "../../app/server/assets";
import type { UpdateRecord } from "../../app/server/lifetime";
import { reportsInDrive } from "../../app/server/report-drive";
import { RUN_KINDS, type RunKinds } from "../../app/server/runs";
import { errorFileHeader, toolFileText, toolFingerprint } from "../../app/server/send-report";
import { fillTemplate, resolveSpreadsheet } from "../../shared/config";
import { AuthError } from "../../shared/google-errors";
import type { Ports, SheetsPorts } from "../../shared/ports";
import type { Program } from "../../shared/program";
import { buildLogRow, changeId, type LogEntry, logName } from "../../shared/log/format";
import { groupLog, lastRun, type LogChange, parseLog } from "../../shared/log/read";
import { LogStore } from "../../shared/log/store";
import { ITEMS_TAB } from "../../shared/items/line";
import type { ProblemCode } from "../../shared/problem-report/codes";
import { buildReport, parseRunId, reportFileNames, reportName } from "../../shared/problem-report/report";
import { RECHECK_PROPOSAL } from "../../shared/rules/proposal";
import { claim, newRunId, readRecord, recordWrites, RUN_LOCK_TAB } from "../../shared/run-lock/record";
import { SETTINGS_TAB } from "../../shared/settings";
import { VERSION } from "../../shared/version";
import { UNDONE_WHOLE, withLog } from "../../shared/write-path/run";
import { markNoReceiptTab, monthTabs } from "../../tools/receipts-inbox/no-receipt";
import { readMonthStatus } from "../../app/server/months";
import { CASH_COLUMNS } from "../../shared/cash-book/layout";
import { daysInMonth, formatDate } from "../../shared/dates";
import { formatMoney } from "../../shared/money";
import { findHeader } from "../../shared/sheet-cells";
import { sandboxOptions } from "../app-steps/app";
import { failOnce, recordToTool } from "../app-steps/finish-import";
import { MADE_UP_SIGNATURE } from "../app-steps/forms";
import { type BankExport, nextFile } from "../demo-data/bank-csv";
import { DEMO_ADMIN_EMAIL } from "../demo-data/sharing";
import { CASH_TAB } from "../demo-data/sheet";
import { launchFromDataFolder } from "../../shared/program";
import { toolFolderName, toolSpreadsheetName } from "../../tools/tool-setup/run";
import { FakeAmazonSession } from "../fakes/amazon-session";
import { googleDown } from "../fakes/google-down";
import type { FakePorts } from "../fakes/ports";
import { FakeReportFiles } from "../fakes/report-files";
import { FakeSetup } from "../fakes/setup";
import { cell, type FakeSheets } from "../fakes/sheets";
import { finishedDemo } from "../run";
import { RunGate } from "./gate";
import { plantForms } from "./plant-forms";
import { plantCash } from "./plant-cash";
import { plantCashWaiting } from "./plant-cash-waiting";
import { closeItems, labelAll, plantItems } from "./plant-items";
import { plantLateMove } from "./plant-late-move";
import { nameLineMeanwhile, plantLines, setMeanwhile } from "./plant-lines";
import { plantOffers } from "./plant-offers";
import {
  MADE_RECEIPTS,
  mistypedDates,
  NEW_AND_OLDER_RECEIPTS,
  ONE_PAID_IN_CASH,
  TWO_PAID_IN_CASH,
  oldMarks,
  plantReceipts,
  RECEIPTS_TO_PLACE,
  REFUND_TO_PLACE,
  refundLine,
  renameOctobersFolder,
  secondOctoberFolder,
  slowAndMissing,
  twinLine,
} from "./plant-receipts";
import { changeRuleMeanwhile, plantRules, plantWrongRules } from "./plant-rules";
import {
  LATE_RECEIPT,
  addMarchsFolder,
  addOpenedColumns,
  finishEveryYear,
  misspellOpenedOn,
  plantFinishedYear,
  plantNewYear,
  readyForImport,
} from "./plant-years";

/**
 * What a scene starts from, after the full demo cycle.
 * - `finished-demo`: as the cycle left it. The lock is free, and every row step 8 could mark is marked.
 * - `held-by-support`: support's CLI run holds the run lock, from another Mac.
 * - `held-on-this-mac`: the same run, from the command line of the Mac the app is on.
 * - `starts-on-another-mac`: the lock is free when the screen first reads it, and support's CLI run on another Mac
 *   takes it just after, so the screen still offers Start and the server refuses it.
 * - `starts-on-this-mac`: the same, with the run on the Mac the app is on.
 * - `no-tool-spreadsheet`: the program has no tool spreadsheet set up.
 * - `settings-need-fixing`: the tool spreadsheet's Settings have Signer left blank.
 * - `sheet-unreadable`: Google doesn't answer reads of the finance sheet.
 * - `amazon-signed-out`: the app's Amazon profile has no sign-in: a fresh fake session. The other setups keep the
 *   session step 13 signed in.
 * - `amazon-run`: the same, and Start's run uses Amazon. No run does, so the app is given a kinds table in
 *   which "Mark rows that need no receipt" is marked as using Amazon. The app's own kinds are unchanged.
 * - `all-done`: every gap filled by hand in the sheet: a receipt chip on each row with none, a Category on each row
 *   with none, and each month's unaccounted cash entered on the Cash tab as a payment.
 * - `waiting-only`: the same, but rows still in their receipt wait keep no receipt.
 * - `rows-done-cash-open`: every row filled as in `all-done`, but the Cash tab left as it is.
 * - `typed-by-hand`: as in `all-done`, but the cash payment entered and a bank line have their amounts in words, and the bank fee,
 *   which a run marked N/A, was given a Category that needs a receipt.
 * - `updated`: the launcher updated the app at this launch, from an older made-up version to this one, and two made-up
 *   releases' notes say what was fixed.
 * - `update-unreachable`: the launcher's update check couldn't reach GitHub at this launch.
 * - `update-checks-fail`: the same, and so did every check of the last 18 days.
 * - `update-not-installed`: the launcher found a made-up newer version, whose download was broken.
 * - `first-run`: the installed app's first launch on a Mac: no Google token and no pick in the data folder.
 *   The admin finishes Google's sign-in 1.5 seconds after its page opens. The Drive search finds the demo's tool
 *   spreadsheet, a test copy, and a made-up production one, which is preselected.
 * - `first-run-settings-error`: the same, already signed in to Google, and the demo tool spreadsheet's Settings have
 *   Signer left blank, so picking it is refused.
 * - `first-run-amazon`: the same, signed in to Google, and the app's Amazon profile has no sign-in: the pick offers it.
 * - `first-run-offline`: the same, and Google can't be reached.
 * - `first-run-wrong-account`: signed in with another made-up account, whose Drive has no tool spreadsheet. The next
 *   sign-in is the demo admin's.
 * - `first-run-permission-missing`: as in `first-run`, but the first sign-in leaves out a permission.
 * - `first-run-finance-shut`: as in `first-run-amazon`, but Google says that this account can't open the finance sheet.
 * - `first-run-signed-out`: the same, signed in, but Google withdraws the sign-in on the pick. The next sign-in holds.
 * - `installed`: the installed app on a later launch: signed in, with the demo's tool spreadsheet picked.
 * - `installed-held`: the same, while support's run on another Mac holds the lock.
 * - `stopped-run`: the log's newest run is one of the app's that marked six rows and never said it finished.
 * - `undone-change`: the log's newest run is an undo that took back the first change of the last run and broke off in its
 *   second. Its rows are planted in the log: no undo on the fakes breaks off by itself.
 * - `last-run-marks`: the log's newest run is one of the app's that marked every bank line that needs no receipt, in both
 *   months, three made-up ones among them, so Undo Last Run has two steps of changes to put back. The gate holds the
 *   undo's first write.
 * - `last-run-edited`: the same, and one of its N/A marks was typed over by hand since.
 * - `undo-breaks-off`: the same as `last-run-marks`, and Google can't be reached for the first write of an undo, just
 *   after the log has it. Later writes go through.
 * - `filed-then-moved`: Google failed as the admin filed a receipt of two pages, before the log heard of their move, and the
 *   newest run moved them (plant-late-move.ts). Undoing the filing leaves them in the month's folder, and says so.
 * - `no-log`: the tool spreadsheet is set up, and neither year has a log.
 * - `log-unreadable`: Google doesn't answer reads of the log.
 * - `run-fails`: the first month's rows marked N/A are unmarked, so Start's run marks them again, then fails in its
 *   second step, where Google can't be reached.
 * - `connection-drops`: the same as `run-fails`, and from then on nothing at Google can be reached: not the months, not
 *   the lock.
 * - `offline`: nothing at Google can be reached from the start.
 * - `start-fails`: Google doesn't say who is signed in, so Start is refused.
 * - `amazon-unexpected`: the app's Amazon profile has no sign-in, and its window lands on a page the app doesn't know.
 * - `no-support-email`: the tool spreadsheet's Settings have Support email left blank.
 * - `log-drops`: Settings need fixing until the log is read. From then on they are right, so what the app kept from that
 *   read is no longer this program's, and Google doesn't answer reads of the log.
 * - `amazon-window-fails`: the app's Amazon profile has no sign-in, and its window doesn't open: Chromium isn't there.
 * - `amazon-window-in-use`: the app's Amazon profile is still open in the window from before, so the check at launch
 *   fails too, and the banner says that the app couldn't check.
 * - `amazon-unreachable`: the profile has no sign-in, and its window opens and can't reach Amazon.
 * - `long-settings`: three of the tool spreadsheet's Settings have a long made-up value.
 * - `loose-receipts`: the Needs attention tab has the items a run will add (plant-items.ts): the demo's own loose receipts,
 *   some naming bank lines, and one of each other sort, one of them in no month.
 * - `closed-items`: the same, with one receipt filed in a run, which closed its item, and one item the admin dismissed.
 *   The gate holds the first write of an undo.
 * - `item-changes`: as in `loose-receipts`, and somebody labels the items on another Mac just as the admin clicks on one.
 * - `items-unreadable`: every gap filled by hand, as in `all-done`, and Google doesn't answer reads of that tab.
 * - `months-read-once`: Google answers the first read of the months, and no later one.
 * - `lines-to-set`: as in `loose-receipts`, with more Categories, two tags, and a line whose Category somebody took out
 *   though a vendor rule gives it one (plant-lines.ts). The gate holds the first write of a save.
 * - `line-changes`: the same, and somebody gives a line with no Category one in the sheet just as the admin saves it.
 * - `line-half-saved`: the same, and Google can't be reached for the first write to the Needs attention tab, just after a
 *   save's cells are in. Later writes go through.
 * - `offers-to-take`: as in `lines-to-set`, with lines of a vendor that no rule covers, one that nothing says the side of,
 *   and two lines with a vendor rule's proposals (plant-offers.ts).
 * - `offer-takes-long`: the same, but the gate holds the look for the kept bank exports, so that an offer is on its way.
 * - `offer-half-taken`: the same as `offers-to-take`, and Google can't be reached for the first proposals added to the Needs
 *   attention tab, just after a rule and the bank lines it fills are in. Later ones go through.
 * - `rules-to-change`: as in `lines-to-set`, with about 50 vendor rules, one of them turned off, and two tags that a vendor
 *   rule gives (plant-rules.ts). The gate holds the first write of the bank lines a rule fills.
 * - `rule-changes`: the same, and somebody gives the chemist's rule a Category just as the admin saves it.
 * - `rule-half-filled`: the same, and Google can't be reached for the first write to the finance sheet, just after a
 *   changed rule is in. Later writes go through.
 * - `rules-to-fix`: the same, and two vendor rules have something wrong with them.
 * - `import-going`: the app has just been given the bank's next file, whose rows are in a new month tab, and the gate holds
 *   the import in its last step, at its first mark, until the scene ends.
 * - `import-ended`: the same, to the end.
 * - `import-unmarked`: the same, but Google can't be reached for the first mark, so the import ends there.
 * - `import-kept`: the same with the file the demo's own import had, which has nothing new and is only kept.
 * - `import-stopped`: as in `import-ended`, with the import record in the tool spreadsheet, as after go-live, and Google
 *   can't be reached once the rows are in, so their lines aren't in the record.
 * - `import-never-landed`: the same, but Google can't be reached for the rows either.
 * - `import-stops-meanwhile`: no import has stopped yet. The one of `import-stopped` does, on another Mac, just as the admin
 *   clicks Import.
 * - `receipts-to-file`: three receipts to go through (plant-receipts.ts), and nothing else on the Needs attention tab. Only
 *   in this setup, the `receipts-` ones after it and `new-receipts` does the app read receipts. The gate holds the first
 *   write of a filing.
 * - `receipts-save-fails`: the same, and Google can't be reached when the first filing asks who is signed in, which is before
 *   anything is written.
 * - `receipts-half-filed`: the same, and Google can't be reached for the first write to the Needs attention tab, just after
 *   a receipt is on its line or set aside. Later writes go through.
 * - `receipts-line-changes`: the same, and somebody gives the first receipt's bank line another vendor in the sheet just as
 *   the admin files it.
 * - `receipts-run-going`: the same, and support's CLI run on another Mac holds the run lock.
 * - `receipts-slow-and-missing`: the same, but the second receipt can't be fetched from Drive, and the Mac's reader never
 *   gets through the third. A page waits half a second for it, not the app's own time.
 * - `receipts-after-a-crash`: the same three, October's folder has another name, so a filing makes one and takes the run
 *   lock for it, and a run of support's that stopped part-way on this Mac left its record there.
 * - `receipts-older`: the first of the three, and two of months long gone that couldn't be read.
 * - `receipts-old-month-done`: those two older ones alone, and every gap filled by hand, so that every month is Done. No
 *   tab is as old as they are, so they are on September's.
 * - `receipts-to-place`: two receipts with no line of their own: one fits two bank lines, and one couldn't be read.
 * - `receipts-two-folders`: the same three as `receipts-to-file`, and October has two folders in Drive, with a receipt in each.
 * - `receipts-date-mistyped`: the same three, and the dates of the first two bank lines are in September and in 2025, on
 *   October's tab.
 * - `receipts-old-marks`: the same three, and a run marked three bank lines N/A, two of them theirs, for a Category they no longer have.
 * - `receipts-money-in`: one that couldn't be read, for something brought back, and the bank line of its refund.
 * - `receipts-none`: the app reads receipts, and none waits.
 * - `new-receipts`: the three of `receipts-to-file` lie in the inbox and no run has seen them. The gate holds one of them
 *   as its PDF is to be fetched.
 * - `signed-out`: Google no longer takes the app's sign-in, as after a changed password.
 * - `signed-out-meanwhile`: the same, but only from the first click that starts a run.
 * - `support-ran-last`: as in `last-run-marks`, but support's command line marked the lines.
 * - `new-year`: it is 12 January 2027, and the demo's 2026 is as the cycle left it.
 * - `no-year-folder`: somebody renamed the year folder in Drive.
 * - `drive-unreachable`: the same as `run-fails`, and a report the admin sends can't reach Google Drive, so it stays on this
 *   Mac.
 * - `reports-on-this-mac`: four reports from earlier days are on this Mac and not in Google Drive. The third holds
 *   something that can't go there, and the oldest doesn't say which tool spreadsheet it is from.
 * - `both-years`: it is 12 January 2027, and a small finance sheet for 2027 is open beside the demo's own, which has a
 *   December (plant-years.ts).
 * - `import-both-years`: the same, ready for a bank file with lines of both years, with the import record in the tool
 *   spreadsheet.
 * - `import-next-year-fails`: the same, but Google can't be reached for the first rows of 2027.
 * - `finished-year`: 2025 is in the list too, finished in February 2026, with a sheet of its own.
 * - `finished-year-unreadable`: the same, and Google can't be reached for 2025's sheet.
 * - `finished-year-to-open`: as `finished-year`, with the list's columns for the month that is open for changes. The app may
 *   open one.
 * - `finished-year-to-file`: the same, and one receipt waits, for the line of March 2025 that has none.
 * - `finished-year-half-filed`: the same, and Google can't be reached for the first file that is moved.
 * - `finished-year-header-misspelled`: as `finished-year-to-open`, with one of those columns' headers misspelled.
 * - `no-open-year`: the tool spreadsheet's list of finance sheets has its one year finished.
 * - `forms-to-make`: this Mac has a signature, and Drive a blank form and the bank's export. October has two more payments with no
 *   receipt, one of them over the form's limit (plant-forms.ts).
 * - `forms-old-mark`: the same, and a run marked three October bank lines N/A, as in `receipts-old-marks`.
 * - `receipts-cash`: a cash payment of September has no receipt, and a receipt paid in cash waits (plant-cash.ts).
 * - `cash-over`: the demo's cash payments come to more than the cash withdrawn.
 * - `cash-no-receipt`: they come to just that, and one has no receipt.
 * - `receipts-cash-new`: two receipts paid in cash wait, and no line on the Cash tab fits either.
 * - `receipts-cash-there`: the same, and a payment for the first is on the Cash tab with no receipt.
 * - `receipts-cash-choice`: the same, and two payments fit it.
 * - `receipts-cash-another`: the same, and a payment of its amount at another shop has its receipt.
 * - `receipts-cash-copy`: the same, and its own payment has its receipt.
 * - `cash-waiting`: three cash withdrawals of October aren't on the Cash tab (plant-cash-waiting.ts).
 *
 * In every setup Quit answers as it does on the Mac, but stops nothing: the scene's server stays up for its steps.
 */
export const SETUPS = [
  "finished-demo",
  "held-by-support",
  "held-on-this-mac",
  "starts-on-another-mac",
  "starts-on-this-mac",
  "no-tool-spreadsheet",
  "settings-need-fixing",
  "sheet-unreadable",
  "amazon-signed-out",
  "amazon-run",
  "all-done",
  "waiting-only",
  "rows-done-cash-open",
  "typed-by-hand",
  "updated",
  "update-unreachable",
  "update-checks-fail",
  "update-not-installed",
  "first-run",
  "first-run-settings-error",
  "first-run-amazon",
  "first-run-offline",
  "first-run-wrong-account",
  "first-run-permission-missing",
  "first-run-finance-shut",
  "first-run-signed-out",
  "installed",
  "installed-held",
  "stopped-run",
  "undone-change",
  "last-run-marks",
  "last-run-edited",
  "undo-breaks-off",
  "filed-then-moved",
  "no-log",
  "log-unreadable",
  "run-fails",
  "connection-drops",
  "offline",
  "start-fails",
  "amazon-unexpected",
  "no-support-email",
  "log-drops",
  "amazon-window-fails",
  "amazon-window-in-use",
  "amazon-unreachable",
  "long-settings",
  "loose-receipts",
  "closed-items",
  "item-changes",
  "items-unreadable",
  "months-read-once",
  "lines-to-set",
  "line-changes",
  "line-half-saved",
  "offers-to-take",
  "offer-takes-long",
  "offer-half-taken",
  "rules-to-change",
  "rule-changes",
  "rule-half-filled",
  "rules-to-fix",
  "import-going",
  "import-ended",
  "import-unmarked",
  "import-kept",
  "import-stopped",
  "import-never-landed",
  "import-stops-meanwhile",
  "receipts-to-file",
  "receipts-save-fails",
  "receipts-half-filed",
  "receipts-line-changes",
  "receipts-run-going",
  "receipts-slow-and-missing",
  "receipts-after-a-crash",
  "receipts-older",
  "receipts-old-month-done",
  "receipts-to-place",
  "receipts-two-folders",
  "receipts-date-mistyped",
  "receipts-old-marks",
  "receipts-money-in",
  "receipts-none",
  "new-receipts",
  "signed-out",
  "signed-out-meanwhile",
  "support-ran-last",
  "new-year",
  "no-year-folder",
  "drive-unreachable",
  "reports-on-this-mac",
  "both-years",
  "import-both-years",
  "import-next-year-fails",
  "finished-year",
  "finished-year-unreadable",
  "finished-year-to-open",
  "finished-year-to-file",
  "finished-year-half-filed",
  "finished-year-header-misspelled",
  "no-open-year",
  "forms-to-make",
  "forms-old-mark",
  "receipts-cash",
  "cash-over",
  "cash-no-receipt",
  "receipts-cash-new",
  "receipts-cash-there",
  "receipts-cash-choice",
  "receipts-cash-another",
  "receipts-cash-copy",
  "cash-waiting",
] as const;
export type Setup = (typeof SETUPS)[number];

const FIRST_RUN: readonly Setup[] = [
  "first-run",
  "first-run-settings-error",
  "first-run-amazon",
  "first-run-offline",
  "first-run-wrong-account",
  "first-run-permission-missing",
  "first-run-finance-shut",
  "first-run-signed-out",
  "installed",
  "installed-held",
];
const RULES_TO_CHANGE: readonly Setup[] = ["rules-to-change", "rule-changes", "rule-half-filled", "rules-to-fix"];
/** This Mac has a signature, and Drive a blank form. */
const FORMS: readonly Setup[] = ["forms-to-make", "forms-old-mark"];
const OFFERS: readonly Setup[] = ["offers-to-take", "offer-takes-long", "offer-half-taken"];
const LINES_TO_SET: readonly Setup[] = [
  "lines-to-set",
  "line-changes",
  "line-half-saved",
  ...OFFERS,
  ...RULES_TO_CHANGE,
];
const WITH_ITEMS: readonly Setup[] = ["loose-receipts", "closed-items", "item-changes", ...LINES_TO_SET];
const FILES_IN_OPEN_MONTH: readonly Setup[] = ["finished-year-to-file", "finished-year-half-filed"];
const WITH_RECEIPTS: readonly Setup[] = [...SETUPS.filter((s) => s.startsWith("receipts-")), ...FILES_IN_OPEN_MONTH];
/** The receipts of the setups that don't have the three. */
const RECEIPTS_OF: Partial<Record<Setup, typeof MADE_RECEIPTS>> = {
  "receipts-none": [],
  "receipts-older": NEW_AND_OLDER_RECEIPTS,
  "receipts-old-month-done": NEW_AND_OLDER_RECEIPTS.slice(1),
  "receipts-to-place": RECEIPTS_TO_PLACE,
  "receipts-cash": ONE_PAID_IN_CASH,
  "receipts-cash-new": TWO_PAID_IN_CASH,
  "receipts-cash-there": TWO_PAID_IN_CASH,
  "receipts-cash-choice": TWO_PAID_IN_CASH,
  "receipts-cash-another": TWO_PAID_IN_CASH,
  "receipts-cash-copy": TWO_PAID_IN_CASH,
  "receipts-money-in": REFUND_TO_PLACE,
  "finished-year-to-file": [LATE_RECEIPT],
  "finished-year-half-filed": [LATE_RECEIPT],
};
/** The app may open a month of a finished year in these. */
const OPENS_MONTHS: readonly Setup[] = [
  "finished-year-to-open",
  "finished-year-header-misspelled",
  ...FILES_IN_OPEN_MONTH,
];
const FILLED_BY_HAND: readonly Setup[] = [
  "all-done",
  "waiting-only",
  "rows-done-cash-open",
  "typed-by-hand",
  "items-unreadable",
  "receipts-old-month-done",
];
const STOPPED_IMPORTS: readonly Setup[] = ["import-stopped", "import-never-landed"];
const IMPORTS: readonly Setup[] = [
  "import-going",
  "import-ended",
  "import-unmarked",
  "import-kept",
  ...STOPPED_IMPORTS,
];

const IMPORTS_BOTH_YEARS: readonly Setup[] = ["import-both-years", "import-next-year-fails"];

/** The setups in which Start's run fails in its second step. */
const RUN_FAILS: readonly Setup[] = ["run-fails", "drive-unreachable", "connection-drops"];

/** Where the app keeps its files, on the fakes' disk. */
const WORK_FOLDER = "/sandbox/local";

/** The made-up production tool spreadsheet the first-run setups' Drive search finds beside the demo's test copy. */
const DEMO_PRODUCTION_TOOL = "sandbox-production-tool";

/** The demo's tool folder, as the sandbox's tool-setup step names it (src/sandbox/run.ts). */
const DEMO_TOOL_FOLDER = "Finance tool";

/** This Mac, as the app's run lock sees it. Its process is alive, so a run of its own reads as held. */
const THIS_MAC = { host: "Sandbox-Mac#sandboxa", pid: 1 };
const ANOTHER_MAC = { host: "Support-Mac#sandboxb", pid: 4242 };
/** Of a process on this Mac that isn't running any more. */
const GONE_PID = 4243;

/** The day of the `new-year` setup. */
const NEW_YEAR = new Date("2027-01-12T09:00:00.000Z");

export interface StageOptions {
  seed: number;
  /** The repo root, which the sandbox's forbidden-file guard checks first. */
  root: string;
  /** The port the server will listen on, for its Host and Origin checks. */
  port: number;
  /** The launch token, which the launch link carries. */
  token: string;
  /** The built screens. */
  screens: AssetStore;
}

/** The demo data a scene makes a file up from. */
export interface DemoForFiles {
  /** The bank file the demo's own import had. */
  bank: BankExport;
  /** The demo's clock. */
  now: Date;
}

export interface Stage {
  app: Hono<{ Variables: AppVariables }>;
  demo: DemoForFiles;
  /** Holds the app's run at a step. */
  gate: RunGate;
  /** What the server said went wrong, for shots.md. */
  log: string[];
}

export async function stageScene(setup: Setup, opts: StageOptions): Promise<Stage> {
  const run = await finishedDemo({ seed: opts.seed, root: opts.root });
  if (setup === "new-year") await run.ports.clock.advance(NEW_YEAR.getTime() - run.ports.clock.now().getTime());
  const withTool: Program = { ...run.program, testToolSpreadsheetId: run.toolSpreadsheetId };
  const financeId = resolveSpreadsheet(run.program, {}).id;
  if (setup === "no-year-folder") renameYearFolder(run.ports, run.program, financeId);
  const finance = run.ports.sheet(financeId);
  const toUndo = setup === "last-run-marks" || setup === "last-run-edited" || setup === "undo-breaks-off";
  const holdsWrite =
    toUndo ||
    (["closed-items", "import-going", ...LINES_TO_SET, ...WITH_RECEIPTS].includes(setup) &&
      setup !== "offer-takes-long");
  const isNew = setup === "new-receipts";
  const holdsExports = setup === "offer-takes-long";
  const gate = new RunGate(finance, holdsWrite ? "write" : isNew ? "receipt" : holdsExports ? "exports" : "read");
  if (holdsExports) gate.exportsIn(run.ports.drive, run.program.bankStatementsFolder!);

  const supportRuns = (mac: typeof THIS_MAC) => plantSupportRun(run.ports, run.toolSpreadsheetId, finance, mac);
  if (["held-by-support", "installed-held", "receipts-run-going"].includes(setup)) await supportRuns(ANOTHER_MAC);
  if (setup === "held-on-this-mac") await supportRuns(THIS_MAC);
  if (setup === "starts-on-another-mac" || setup === "starts-on-this-mac") {
    const mac = setup === "starts-on-this-mac" ? THIS_MAC : ANOTHER_MAC;
    afterFirstLockRead(run.ports.sheet(run.toolSpreadsheetId), () => supportRuns(mac));
  }
  if (setup === "settings-need-fixing" || setup === "first-run-settings-error" || setup === "log-drops")
    await changeSetting(run.ports, run.toolSpreadsheetId, "Signer", "");
  if (setup === "no-support-email") await changeSetting(run.ports, run.toolSpreadsheetId, "Support email", "");
  if (setup === "long-settings")
    for (const [setting, value] of LONG_SETTINGS) await changeSetting(run.ports, run.toolSpreadsheetId, setting, value);
  const firstRun = FIRST_RUN.includes(setup) ? await firstRunSetup(setup, run.ports, run.toolSpreadsheetId) : undefined;
  if (FILLED_BY_HAND.includes(setup)) {
    await fillByHand(finance, run.ports.now(), run.program, {
      keepWaiting: setup === "waiting-only",
      enterCash: setup !== "rows-done-cash-open",
    });
  }
  if (setup === "typed-by-hand") typeByHand(finance);
  plantCash(setup, finance);
  if (setup === "cash-waiting") plantCashWaiting(run.ports, finance, run.program, run.bank);
  if (setup === "both-years" || IMPORTS_BOTH_YEARS.includes(setup))
    await plantNewYear(run.ports, financeId, run.ports.sheet(run.toolSpreadsheetId));
  if (IMPORTS_BOTH_YEARS.includes(setup)) {
    recordToTool(finance, run.ports.sheet(run.toolSpreadsheetId));
    const next = await readyForImport(run.ports, run.program, finance);
    if (setup === "import-next-year-fails") failOnce(next);
  }
  if (setup.startsWith("finished-year")) {
    const last = await plantFinishedYear(run.ports, financeId, run.ports.sheet(run.toolSpreadsheetId));
    if (OPENS_MONTHS.includes(setup)) addOpenedColumns(run.ports.sheet(run.toolSpreadsheetId));
    if (setup === "finished-year-header-misspelled") misspellOpenedOn(run.ports.sheet(run.toolSpreadsheetId));
    if (FILES_IN_OPEN_MONTH.includes(setup)) addMarchsFolder(run.fakes, run.program);
    if (setup === "finished-year-half-filed") {
      const { drive } = run.fakes;
      const { moveFile } = drive;
      drive.moveFile = () => {
        drive.moveFile = moveFile;
        return Promise.reject(googleDown("sandbox-drive"));
      };
    }
    if (setup === "finished-year-unreadable") last.listTabs = () => Promise.reject(googleDown("sandbox-sheet-2025"));
  }
  if (setup === "no-open-year") finishEveryYear(run.ports.sheet(run.toolSpreadsheetId));
  if (FORMS.includes(setup)) await plantForms(finance, run.ports.drive, { program: withTool, bank: run.bank });
  if (WITH_ITEMS.includes(setup)) plantItems(run, finance);
  if (LINES_TO_SET.includes(setup)) plantLines(finance, run.ports.sheet(run.toolSpreadsheetId));
  if (OFFERS.includes(setup))
    plantOffers(finance, run.ports.sheet(run.toolSpreadsheetId), run.program, run.ports.now());
  if (RULES_TO_CHANGE.includes(setup)) plantRules(run.ports.sheet(run.toolSpreadsheetId));
  if (setup === "receipts-to-place") twinLine(finance);
  if (setup === "receipts-date-mistyped") mistypedDates(finance);
  if (setup === "receipts-old-marks" || setup === "forms-old-mark") oldMarks(finance);
  if (setup === "receipts-two-folders") await secondOctoberFolder(run);
  if (setup === "receipts-money-in") refundLine(finance);
  if (setup === "rules-to-fix") plantWrongRules(run.ports.sheet(run.toolSpreadsheetId));
  let receiptsOnThisMac =
    isNew || WITH_RECEIPTS.includes(setup)
      ? await plantReceipts(run, WORK_FOLDER, RECEIPTS_OF[setup] ?? MADE_RECEIPTS, { listed: !isNew })
      : undefined;
  if (setup === "receipts-slow-and-missing") receiptsOnThisMac = slowAndMissing(run, receiptsOnThisMac!);
  if (receiptsOnThisMac !== undefined) receiptsOnThisMac.disk = gate.disk(receiptsOnThisMac.disk);
  if (setup === "receipts-after-a-crash") {
    renameOctobersFolder(run);
    await supportRuns({ ...THIS_MAC, pid: GONE_PID });
  }
  let halfSaved: SheetsPorts | null = null;
  if (setup === "line-half-saved" || setup === "receipts-half-filed") {
    const tool = new RunGate(run.ports.sheet(run.toolSpreadsheetId)).sheets;
    // An item is written with a batch. The run lock's record isn't, which a click takes first when it makes a folder.
    halfSaved = { ...failingOnce(tool, run.toolSpreadsheetId), writeCells: tool.writeCells };
  }
  if (setup === "offer-half-taken") {
    const tool = new RunGate(run.ports.sheet(run.toolSpreadsheetId)).sheets;
    // By their Keys: the save of the line before it adds a line too.
    const adds: Parameters<typeof failingOnce>[2] = (requests) =>
      requests.some((r) => JSON.stringify(r.appendCells ?? "").includes(`"${RECHECK_PROPOSAL}/`));
    halfSaved = { ...failingOnce(tool, run.toolSpreadsheetId, adds), writeCells: tool.writeCells };
  }
  if (setup === "closed-items") await closeItems(run, finance, financeId);
  if (setup === "items-unreadable") tabUnreadable(run.ports.sheet(run.toolSpreadsheetId), ITEMS_TAB);
  let down = setup === "offline";
  let signedOut = setup === "signed-out";
  const staged =
    setup === "sheet-unreadable"
      ? unreadable(gate.sheets, financeId)
      : RUN_FAILS.includes(setup)
        ? await failingInSecondMonth(finance, gate.sheets, () => {
            down = setup === "connection-drops";
            return googleDown(financeId);
          })
        : ["undo-breaks-off", "rule-half-filled", "import-unmarked"].includes(setup)
          ? failingOnce(gate.sheets, financeId)
          : setup === "months-read-once"
            ? readableOnce(gate.sheets, financeId)
            : gate.sheets;
  // An import adds its rows with a batch. What its setups hold or fail is the first mark, which comes after it.
  const sheets: SheetsPorts = IMPORTS.includes(setup)
    ? { ...staged, batchUpdate: (requests) => finance.batchUpdate(requests) }
    : staged;
  if (setup === "stopped-run") await plantStoppedRun(run.ports, run.toolSpreadsheetId);
  if (setup === "undone-change") await plantUndo(run.ports, run.toolSpreadsheetId);
  if (toUndo) await markAgain(run.ports, run.toolSpreadsheetId, financeId);
  if (setup === "support-ran-last") await markAgain(run.ports, run.toolSpreadsheetId, financeId, SUPPORTS_CLI);
  if (setup === "last-run-edited") await typeOverAMark(finance);
  if (setup === "filed-then-moved") await plantLateMove(run);
  if (setup === "no-log") hideLogs(run.ports.drive);
  if (setup === "drive-unreachable") {
    // The first thing a report's save asks of Drive, and nothing else in the app asks it.
    run.ports.drive.findFolders = async () => {
      throw googleDown("sandbox-drive");
    };
  }
  const logFails = setup === "log-unreadable" || setup === "log-drops";
  const unreadableLog = logFails ? await yearsLogId(run.ports, run.toolSpreadsheetId) : null;
  /** How many reads of that log still answer. */
  let logAnswers = setup === "log-drops" ? 1 : 0;
  const amazonSignedOut = setup === "amazon-signed-out" || setup === "amazon-run" || setup === "first-run-amazon";
  const ports: Ports = {
    ...run.ports,
    whoAmI: async () => {
      if (down) throw googleDown(run.toolSpreadsheetId);
      return firstRun?.account ?? run.ports.whoAmI();
    },
    openSheets: async (target) => {
      if (signedOut) throw new AuthError("Google token was revoked or has expired (invalid_grant).");
      if (down) throw googleDown(target.id);
      if (target.id === financeId && setup === "first-run-finance-shut")
        throw Object.assign(new Error("The caller does not have permission"), { status: 403 });
      if (target.id === financeId) return sheets;
      if (halfSaved !== null && target.id === run.toolSpreadsheetId) return halfSaved;
      const opened = await run.ports.openSheets(target);
      if (target.id !== unreadableLog) return opened;
      if (logAnswers-- <= 0) return unreadable(opened, target.id);
      await changeSetting(run.ports, run.toolSpreadsheetId, "Signer", "The admin");
      return opened;
    },
    amazonSession: amazonSignedOut ? new FakeAmazonSession() : run.ports.amazonSession,
  };
  if (setup === "receipts-save-fails") {
    let failed = false;
    ports.whoAmI = async () => {
      if (failed) return run.ports.whoAmI();
      failed = true;
      throw googleDown(run.toolSpreadsheetId);
    };
  }
  if (["item-changes", "line-changes", "rule-changes", "receipts-line-changes"].includes(setup)) {
    ports.whoAmI = async () => {
      // A click asks who is signed in before it looks at the item, line or rule, and nothing else on the page does.
      if (setup === "line-changes") setMeanwhile(finance);
      else if (setup === "receipts-line-changes") nameLineMeanwhile(finance);
      else if (setup === "rule-changes") changeRuleMeanwhile(run.ports.sheet(run.toolSpreadsheetId));
      else labelAll(run.ports.sheet(run.toolSpreadsheetId));
      return run.ports.whoAmI();
    };
  }
  if (setup === "import-stops-meanwhile") {
    const tool = run.ports.sheet(run.toolSpreadsheetId);
    recordToTool(finance, tool);
    let stopped = false;
    // The click on Import asks who is signed in before it takes the run lock.
    ports.whoAmI = async () => {
      if (!stopped) {
        stopped = true;
        failOnce(tool);
        const another = createApp({
          ...sandboxOptions(withTool, run.ports, (line) => void log.push(line)),
          port: opts.port,
          token: opts.token,
          thisMac: { ...ANOTHER_MAC, processAlive: () => true },
        });
        await (
          await startImport(another, opts, { ...run.bank, text: nextFile(run.bank, run.ports.now()) })
        )();
      }
      return run.ports.whoAmI();
    };
  }
  if (setup === "signed-out-meanwhile") {
    ports.whoAmI = async () => {
      signedOut = true;
      throw new AuthError("Google token was revoked or has expired (401).");
    };
  }
  if (setup === "start-fails") {
    ports.whoAmI = async () => {
      // As long as Google's own errors, and of no kind the app knows.
      throw new Error(googleDown(run.toolSpreadsheetId).message);
    };
  }
  if (setup === "amazon-unexpected") {
    const session = new FakeAmazonSession();
    session.scripts = [{ landed: "foreign" }];
    ports.amazonSession = session;
  }
  if (setup === "amazon-window-fails" || setup === "amazon-window-in-use" || setup === "amazon-unreachable") {
    const inUse = setup === "amazon-window-in-use";
    // A window from before has made a profile.
    const session = new FakeAmazonSession({ profile: inUse ? "persistent" : "none" });
    session.inUseElsewhere = inUse;
    if (setup === "amazon-window-fails") session.openFails = new Error(NO_CHROMIUM);
    if (setup === "amazon-unreachable") session.loadFails = new Error(NO_INTERNET);
    ports.amazonSession = session;
  }

  const reportFiles = new FakeReportFiles();
  if (setup === "reports-on-this-mac") await plantReports(reportFiles, run.toolSpreadsheetId);

  const log: string[] = [];
  const app = createApp({
    token: opts.token,
    workFolder: WORK_FOLDER,
    receiptsOnThisMac,
    signature: FORMS.includes(setup) ? async () => MADE_UP_SIGNATURE : undefined,
    reportFiles,
    reportsInDrive,
    port: opts.port,
    person: { name: "the admin" },
    // The installed app's launch program: the picked tool spreadsheet's Settings say the rest.
    program: firstRun ? launchFromDataFolder(null) : setup === "no-tool-spreadsheet" ? run.program : withTool,
    ports: () => ports,
    production: false,
    ...(OPENS_MONTHS.includes(setup) ? { opensMonths: true } : {}),
    screens: opts.screens,
    log: (line) => void log.push(line),
    thisMac: { ...THIS_MAC, processAlive: (pid) => pid === THIS_MAC.pid },
    runKinds: setup === "amazon-run" ? AMAZON_RUN_KINDS : undefined,
    lifetime: {
      now: () => Date.now(),
      exit: (why) => void log.push(`The app would stop here (${why}); the scene's server stays up.`),
      update: UPDATE_CHECKS[setup] ?? null,
      changes: setup === "updated" ? DEMO_CHANGES : [],
    },
    setup: firstRun && { ports: firstRun, data: firstRun },
  });
  if (STOPPED_IMPORTS.includes(setup)) {
    const tool = run.ports.sheet(run.toolSpreadsheetId);
    recordToTool(finance, tool);
    failOnce(setup === "import-stopped" ? tool : finance);
  }
  if (setup === "import-going") await gate.hold(1);
  if (IMPORTS.includes(setup)) {
    const text = setup === "import-kept" ? run.bank.text : nextFile(run.bank, run.ports.now());
    const ended = await startImport(app, opts, { ...run.bank, text });
    await (setup === "import-going" ? gate.reached : ended());
  }
  return { app, demo: { bank: run.bank, now: run.ports.now() }, gate, log };
}

/**
 * Previews a bank file and imports it, as the Bank Import screen does, before the scene opens the app. The import
 * goes on after this returns; what it gives waits for its end.
 */
async function startImport(
  app: Stage["app"],
  { port, token }: StageOptions,
  bank: BankExport,
): Promise<() => Promise<void>> {
  const host = `127.0.0.1:${port}`;
  const launch = await app.request(`/?token=${token}`, { headers: { host } });
  const cookie = (launch.headers.get("set-cookie") ?? "").split(";")[0]!;
  const headers = { host, origin: `http://${host}`, cookie };
  const body = new FormData();
  body.set("file", new File([bank.text], bank.fileName, { type: "text/csv" }));
  const shown = await app.request("/api/import/preview", { method: "POST", headers, body });
  const preview = (await shown.json()) as ImportPreview;
  if (preview.state !== "ready") throw new Error(`The bank's file was refused: ${preview.message}`);
  body.set("digest", preview.digest);
  const started = await app.request("/api/import", { method: "POST", headers, body });
  if (started.status !== 202) throw new Error(`The import didn't start: ${started.status} ${await started.text()}`);
  const { runId } = (await started.json()) as { runId: string };
  return async () => void (await (await app.request(`/api/runs/${runId}/events`, { headers })).text());
}

/**
 * The first-run setups' data folder and Google: the demo's tool spreadsheet, found as the test copy it is, and a made-up
 * production one with the same Settings but a blank Test folder, listed only (no scene picks it).
 */
async function firstRunSetup(setup: Setup, ports: FakePorts, toolId: string): Promise<FakeSetup> {
  const settings = ports.sheet(toolId).tab(SETTINGS_TAB).grid;
  await ports.sheet(DEMO_PRODUCTION_TOOL).addTab(
    SETTINGS_TAB,
    settings.map((row) => row.map((c, i) => (i === 1 && row[0]?.text === "Test folder" ? cell("") : { ...c }))),
  );
  const found = [
    {
      id: toolId,
      name: toolSpreadsheetName(toolFolderName(DEMO_TOOL_FOLDER, false)),
      folder: toolFolderName(DEMO_TOOL_FOLDER, false),
    },
    {
      id: DEMO_PRODUCTION_TOOL,
      name: toolSpreadsheetName(toolFolderName(DEMO_TOOL_FOLDER, true)),
      folder: toolFolderName(DEMO_TOOL_FOLDER, true),
    },
  ];
  const permissionMissing = setup === "first-run-permission-missing";
  const fake = new FakeSetup({
    token: setup !== "first-run" && !permissionMissing,
    picked: setup === "installed" || setup === "installed-held" ? toolId : undefined,
    finishAfterMs: 1500,
    found,
  });
  if (setup === "first-run-offline") fake.google = "down";
  if (permissionMissing) fake.next.push({ permissionMissing: true });
  if (setup === "first-run-wrong-account") {
    fake.next.push({ as: { account: fake.account, found } });
    fake.account = "Demo person (someone@example.com)";
    fake.found = [];
  }
  if (setup === "first-run-signed-out") {
    fake.findToolSpreadsheets = async () => {
      if (fake.signIns === 0) throw new AuthError("Google token was revoked or has expired (401).");
      return found;
    };
  }
  return fake;
}

/** What the launcher's update check found, in the setups that are about it. `updated`: from a made-up older version. */
const UPDATE_CHECKS: Partial<Record<Setup, UpdateRecord>> = {
  updated: { from: "0.0.8", to: VERSION },
  "update-unreachable": { unreachable: true },
  "update-checks-fail": {
    unreachable: true,
    at: "2026-10-30T08:00:00Z",
    failed: { what: "check", curl: 6, since: "2026-10-12T08:00:00Z" },
  },
  "update-not-installed": {
    unreachable: true,
    at: "2026-10-30T08:00:00Z",
    failed: { what: "install", to: "9.9.9", step: "checksum" },
  },
};

/** Made-up notes for the `updated` setup: this version's two, and one from the version between. */
const DEMO_CHANGES: ReleaseNotes[] = [
  {
    version: VERSION,
    notes: [
      "The months screen reads the sheet again when you come back to it.",
      "Quit waits for a run to finish, and says so.",
    ],
  },
  { version: "0.0.9", notes: ["The run panel names the step a run is on."] },
];

/** The app's kinds, with "Mark rows that need no receipt" standing in for a run that uses Amazon. */
const AMAZON_RUN_KINDS: RunKinds = {
  ...RUN_KINDS,
  "mark-no-receipt": { ...RUN_KINDS["mark-no-receipt"], usesAmazon: true },
};

/** A receipt chip the admin pastes in by hand. Made up. */
const HAND_CHIP = cell("Receipt", { chipUris: ["https://drive.google.com/file/d/sandbox-filed-by-hand/view"] });

/**
 * Fills the finance sheet's gaps by hand, as the admin would in the sheet: a receipt on each row with none (but
 * rows still in their wait, with `keepWaiting`), a Category on each row with none, and, with `enterCash`, each month's
 * unaccounted cash as a Cash tab payment on the month's last day.
 */
async function fillByHand(
  sheet: FakeSheets,
  now: Date,
  program: Program,
  opts: { keepWaiting: boolean; enterCash: boolean },
): Promise<void> {
  const { plan } = await readMonthStatus(sheet, now, program);
  for (const month of plan.months) {
    const grid = sheet.tab(month.tab).grid;
    const { columns: col } = findHeader(
      grid.map((r) => r.map((c) => c.text)),
      ["Category", "Receipt"],
    );
    for (const line of month.lines) {
      const row = grid[line.row - 1]!;
      if (line.missingReceipt && !(opts.keepWaiting && line.state === "waiting")) row[col.Receipt!] = HAND_CHIP;
      if (line.noCategory) row[col.Category!] = cell("House Items");
    }
    if (!opts.enterCash) continue;
    // The demo's only kind 10 part is cash left on a withdrawal: no payment is short, and every one has a receipt.
    for (const gap of month.gaps.filter((g) => g.leftCents > 0)) {
      const last = { year: gap.year, month: gap.month, day: daysInMonth(gap.year, gap.month) };
      sheet
        .tab(CASH_TAB)
        .grid.push([
          cell(formatDate(last)),
          cell("Muster Wochenmarkt"),
          cell(formatMoney(gap.leftCents)),
          cell(""),
          cell("CASH PAYMENT entered by hand"),
          cell(""),
          cell("Labelled record"),
        ]);
    }
  }
}

/**
 * Renames the year folder. The demo is a test copy, whose finance sheet the app opens only in the test folder of some year,
 * so the sheet lies in last year's by then.
 */
function renameYearFolder(ports: FakePorts, program: Program, financeId: string): void {
  const { drive } = ports;
  const year = ports.now().getFullYear();
  const folderId = drive.addPath([fillTemplate(program.yearFolderTemplate, year - 1, 1), program.testDriveFolder!]);
  Object.assign(
    drive.files.find((f) => f.id === financeId)!,
    { folderId, parents: [folderId] },
  );
  const name = fillTemplate(program.yearFolderTemplate, year, 1);
  drive.folders.find((f) => f.name === name)!.name = `${name} (old)`;
}

/** Puts the amount of the last cash payment and of one bank line of September in words, and gives its bank fee another Category. */
function typeByHand(sheet: FakeSheets): void {
  sheet.tab(CASH_TAB).grid.at(-1)![CASH_COLUMNS.amount] = cell("76,60 Euro");
  const { grid } = sheet.tab("(9) September 2026");
  const col = grid[0]!.findIndex((c) => c.text === "Category");
  const fee = grid.find((r) => r[col]?.text === "Bank Fees");
  const line = grid.find((r) => r.some((c) => c.text === "Muster Stadtwerke"));
  if (fee === undefined || line === undefined) throw new Error("The demo's September has no bank fee, or no such line");
  line[grid[0]!.findIndex((c) => c.text === "Amount")] = cell("11,11 Euro");
  fee[col] = cell("Office Supplies");
}

/** Made-up values that must wrap beside their names: a long name, a word with no space in it, and a sentence. */
const LONG_SETTINGS: readonly [setting: string, value: string][] = [
  ["Legal name", "Muster Beispielgesellschaft für Musterangelegenheiten und Beispielwesen am Musterplatz mbH & Co. KG"],
  ["Email label", "Musterbeispielveranstaltungsteilnahmegebührenrückerstattungsbescheinigungsnachweise"],
  [
    "Attendee terms",
    "Everybody who took part in the event, as listed on the sign-up sheet that is kept with the records for the month, and the guests they brought",
  ],
];

/** Changes one setting's Value in the tool spreadsheet's Settings tab, as a person would; "" clears it. */
async function changeSetting(ports: FakePorts, toolId: string, setting: string, value: string): Promise<void> {
  const tool = ports.sheet(toolId);
  const tab = (await tool.listTabs()).find((t) => t.title === SETTINGS_TAB)!;
  const row = (await tool.readCells(tab.title)).findIndex((r) => r[0]?.text === setting);
  const to = value === "" ? ({ kind: "clear" } as const) : ({ kind: "text", text: value } as const);
  await tool.writeCells(tab.sheetId, [{ row, col: 1, value: to }]);
}

/** Calls `then` once, after the next read of the Run lock tab has its answer: the screen's, when it opens. */
function afterFirstLockRead(tool: FakeSheets, then: () => Promise<void>): void {
  tool.onRead = (title) => {
    if (title !== RUN_LOCK_TAB) return;
    tool.onRead = null;
    // The fake copies the tab right after this, before anything `then` awaits.
    void Promise.resolve().then(then);
  };
}

/** Has Google not answer reads of one tab, with an error as long as its own and of no kind the app knows. */
function tabUnreadable(sheets: FakeSheets, tab: string): void {
  sheets.onRead = (title) => {
    if (title === tab) throw new Error(googleDown(tab).message);
  };
}

/** Support's run of the CLI on `mac`, in its first step, refreshed just now. */
async function plantSupportRun(
  ports: FakePorts,
  toolId: string,
  finance: SheetsPorts,
  mac: typeof THIS_MAC,
): Promise<void> {
  const tool = ports.sheet(toolId);
  const tab = (await tool.listTabs()).find((t) => t.title === RUN_LOCK_TAB)!;
  const at = readRecord((await tool.readCells(tab.title)).map((row) => row.map((c) => c.text)));
  const tabs = await monthTabs(finance);
  const record = claim(
    {
      ...SUPPORTS_CLI,
      what: "Mark rows that need no receipt",
      ...mac,
    },
    { now: ports.clock.now(), offsetMinutes: 0, hex: "5a1e01" },
  );
  await tool.writeCells(
    tab.sheetId,
    recordWrites({ ...record, step: `1 of ${tabs.length}: Marking ${tabs[0]!.title}` }, at),
  );
}

/** The one saved before reports said which tool spreadsheet they are from. */
const NO_TOOL_NAMED = "20261014-101500-5a1e04";

/** Made-up reports of the days before the demo's own: when each was made, what went wrong and the admin's words. */
const EARLIER_REPORTS: readonly [id: string, made: string, code: ProblemCode, words: string][] = [
  ["20261030-091204-5a1e07", "2026-10-30T09:12:04Z", "google-unreachable", "The train had no signal."],
  ["20261028-164530-5a1e06", "2026-10-28T16:45:30Z", "step-failed", "It stopped twice in a row."],
  // As if someone had typed in the file since: no account has the number.
  ["20261021-080951-5a1e05", "2026-10-21T08:09:51Z", "step-failed", "The transfer to DE00 1234 5678 9012 3456 78."],
  [NO_TOOL_NAMED, "2026-10-14T10:15:00Z", "google-busy", "It said to wait."],
];

async function plantReports(files: FakeReportFiles, toolId: string): Promise<void> {
  for (const [name, made, code, words] of EARLIER_REPORTS) {
    const id = parseRunId(name)!;
    const { report, error, tool } = reportFileNames(id);
    if (name !== NO_TOOL_NAMED) await files.save(tool, toolFileText(reportName(id), toolFingerprint(toolId)));
    const input = { id, made: { now: new Date(made), offsetMinutes: 0 }, version: VERSION, node: process.version };
    const text = buildReport({ ...input, os: "27.0.0", sheet: "test copy", code, errorFile: "beside", words }, [], {
      runs: [],
    });
    await files.save(error, `${errorFileHeader(reportName(id))}\n\nError: made up\n`);
    await files.save(report, text);
  }
}

/** The demo's logs beside its tool spreadsheet. */
function demoLogs(ports: FakePorts, toolId: string): LogStore {
  return new LogStore({ drive: ports.drive, openSpreadsheet: async (id) => ports.sheet(id) }, toolId);
}

/** The spreadsheet ID of the log the demo's own runs made. */
async function yearsLogId(ports: FakePorts, toolId: string): Promise<string> {
  const id = await ports.drive.findSpreadsheet(
    await demoLogs(ports, toolId).toolFolder(),
    logName(ports.now().getFullYear()),
  );
  if (id === null) throw new Error("The demo run made no log");
  return id;
}

/** This computer's offset from UTC, which the demo's own runs log. */
const offsetAt = (time: Date): number => -time.getTimezoneOffset();

/** Adds rows of one app run to the end of the year's log, as if the admin had just started it. */
async function plantRun(ports: FakePorts, toolId: string, run: string, rows: readonly Partial<LogEntry>[]) {
  const now = ports.now();
  const log = (await demoLogs(ports, toolId).find(now.getFullYear()))!;
  const base: LogEntry = {
    time: now,
    offsetMinutes: offsetAt(now),
    run,
    person: `The admin (${DEMO_ADMIN_EMAIL})`,
    why: "Mark rows that need no receipt",
    change: "",
    kind: "run started",
    where: "Tool spreadsheet",
    via: "app",
    version: VERSION,
  };
  await log.append(rows.map((row) => buildLogRow({ ...base, ...row })));
}

/** A bank line marked as needing no receipt, as the app logs it. */
const MARKED = {
  kind: "cell",
  where: "Finance sheet",
  tab: "(10) October 2026",
  row: 2,
  column: "Receipt",
  oldExact: { kind: "empty" },
  newValue: "N/A",
  newExact: { kind: "text", text: "N/A" },
} satisfies Partial<LogEntry>;

/** A long legal name, and a long reason with no space to break at: they must wrap beside their labels when stacked. */
const LONG_VENDOR = "Muster Buchhandlung und Antiquariat am Musterplatz Handelsgesellschaft mbH & Co. KG";
const LONG_WHY = "Musterbeispielveranstaltungsteilnahmegebührenrückerstattungsbescheinigungsnachweis";

/** Six made-up bank lines that need no receipt: the reason, and the row in words. */
const STOPPED_AFTER: readonly [why: string, rowIs: string][] = [
  ["bank fee", "02.10.2026 · Musterbank · €3.10"],
  ["cash withdrawal", "06.10.2026 · Musterbank Geldautomat · €70.00"],
  ["bank fee", "08.10.2026 · Musterbank · €1.50"],
  ["payment in", "13.10.2026 · Muster Hochschule · €240.00"],
  ["cash withdrawal", "19.10.2026 · Musterbank Geldautomat · €60.00"],
  [LONG_WHY, `22.10.2026 · ${LONG_VENDOR} · €17.80`],
];

/** A run of the app's that marked six made-up rows, then stopped: it has no `run finished` row. */
async function plantStoppedRun(ports: FakePorts, toolId: string): Promise<void> {
  const run = newRunId(ports.now(), offsetAt(ports.now()), "5a1e02");
  const marked = STOPPED_AFTER.map(([why, rowIs], i) => ({
    ...MARKED,
    change: changeId(run, i + 1),
    why: `No receipt needed: ${why}`,
    rowIs,
  }));
  await plantRun(ports, toolId, run, [{}, ...marked]);
}

/** An undo that took back the last run's first change, and broke off in its second. */
async function plantUndo(ports: FakePorts, toolId: string): Promise<void> {
  const year = ports.now().getFullYear();
  const rows = parseLog(await (await demoLogs(ports, toolId).find(year))!.read(), year);
  const [undone, inPart] = lastRun(groupLog(rows))!.changes;
  const run = newRunId(ports.now(), offsetAt(ports.now()), "5a1e03");
  const why = "Undo one change";
  const takesBack = (change: LogChange, n: number) => {
    const { rowIs, tab } = change.rows[0]!;
    return { ...MARKED, change: changeId(run, n), why, tab, rowIs, undoes: change.id };
  };
  const { id } = undone!;
  await plantRun(ports, toolId, run, [
    { why },
    takesBack(undone!, 1),
    { kind: "undo", where: "Tool spreadsheet", why: UNDONE_WHOLE, change: changeId(run, 1), undoes: id },
    takesBack(inPart!, 2),
    { kind: "run finished", why: "Undid 1 change; 1 only in part" },
  ]);
}

/** Made-up bank fees beside the demo's own marks: with them an undo has more than one step, so it can be stopped. */
const MORE_FEES: readonly [date: string, vendor: string, amount: string][] = [
  ["12.10.2026", "Musterbank", "€1.50"],
  ["19.10.2026", "Musterbank", "€2.40"],
  ["26.10.2026", "Musterbank", "€3.10"],
];

/** Adds the fees under the newest month's first marked row, as copies of it. */
function addFees(finance: FakeSheets, title: string): void {
  const { grid } = finance.tab(title);
  const texts = grid.map((r) => r.map((c) => c.text));
  const { Date: date, Vendor: vendor, Amount: amount } = findHeader(texts, ["Date", "Vendor", "Amount"]).columns;
  const at = grid.findIndex((r) => r[receiptColumn(finance, title)]?.text === "N/A");
  const fees = MORE_FEES.map(([on, who, cost]) =>
    grid[at]!.map((c, col) =>
      col === date ? cell(on) : col === vendor ? cell(who) : col === amount ? cell(cost) : { ...c },
    ),
  );
  grid.splice(at + 1, 0, ...fees);
}

/** Support on the command line, as the log and the run lock name them. */
const SUPPORTS_CLI = { person: "Support (support@example.org)", via: "CLI receipts-inbox" };

/** Unmarks every row marked N/A, then marks them again through the write path, as the app's own run does and logs it. */
async function markAgain(
  ports: FakePorts,
  toolId: string,
  financeId: string,
  by = { person: `The admin (${DEMO_ADMIN_EMAIL})`, via: "app" },
): Promise<void> {
  const finance = ports.sheet(financeId);
  const months = await monthTabs(finance);
  addFees(finance, months.at(-1)!.title);
  for (const { title } of months) unmark(finance, title);
  const why = "Mark rows that need no receipt";
  const logged = withLog(ports, {
    run: newRunId(ports.now(), offsetAt(ports.now()), "5a1e04"),
    ...by,
    version: VERSION,
    why,
    holdsLock: true,
    toolSpreadsheet: { id: toolId, isProduction: false, label: "the demo tool spreadsheet" },
  });
  await logged.start();
  const sheets = await logged.openSheets({ id: financeId, isProduction: false, label: "the demo test copy" });
  let marked = 0;
  for (const tab of await monthTabs(sheets))
    marked += (await markNoReceiptTab(sheets, tab, { dryRun: false, keys: logged })).length;
  await logged.finish(`Marked ${marked} rows`);
}

/** Types over the first N/A mark there is, as a person would in the sheet. */
async function typeOverAMark(finance: FakeSheets): Promise<void> {
  for (const { title } of await monthTabs(finance)) {
    const { grid } = finance.tab(title);
    const row = grid.find((r) => r[receiptColumn(finance, title)]?.text === "N/A");
    if (row === undefined) continue;
    row[receiptColumn(finance, title)] = cell("Paper receipt in the folder");
    return;
  }
}

function receiptColumn(finance: FakeSheets, title: string): number {
  const texts = finance.tab(title).grid.map((r) => r.map((c) => c.text));
  return findHeader(texts, ["Receipt"]).columns.Receipt!;
}

/** Clears a month's N/A marks. */
function unmark(finance: FakeSheets, title: string): void {
  const col = receiptColumn(finance, title);
  for (const row of finance.tab(title).grid) if (row[col]?.text === "N/A") row[col] = cell("");
}

/** Makes the demo's Drive find no log, as before any run was logged. */
function hideLogs(drive: FakePorts["drive"]): void {
  const find = drive.findSpreadsheet.bind(drive);
  drive.findSpreadsheet = async (folder, name) => (name.startsWith("Log ") ? null : find(folder, name));
}

/**
 * The finance sheet for a run that fails halfway: its first month has rows to mark again, and Google can't be reached
 * for its second, which throws what `failure` gives. The months screen reads the tabs all at once, so it still can.
 */
async function failingInSecondMonth(
  finance: FakeSheets,
  sheets: SheetsPorts,
  failure: () => Error,
): Promise<SheetsPorts> {
  const [first, second] = await monthTabs(finance);
  unmark(finance, first!.title);
  return {
    ...sheets,
    readCells: async (title, range) => {
      if (title !== second!.title) return sheets.readCells(title, range);
      throw failure();
    },
  };
}

/** A spreadsheet whose tabs can be read at once a single time, as if Google stopped answering just after. */
function readableOnce(sheets: SheetsPorts, id: string): SheetsPorts {
  let read = false;
  return {
    ...sheets,
    readTabs: async (titles) => {
      if (read) throw googleDown(id);
      read = true;
      return sheets.readTabs(titles);
    },
  };
}

/** A spreadsheet whose next write fails, with nothing written, and no other. */
function failingOnce(
  sheets: SheetsPorts,
  id: string,
  isIt: (requests: Parameters<SheetsPorts["batchUpdate"]>[0]) => boolean = () => true,
): SheetsPorts {
  let failed = false;
  const failOnce = (): void => {
    if (failed) return;
    failed = true;
    throw googleDown(id);
  };
  return {
    ...sheets,
    writeCells: async (sheetId, writes) => {
      failOnce();
      return sheets.writeCells(sheetId, writes);
    },
    batchUpdate: async (requests) => {
      if (isIt(requests)) failOnce();
      return sheets.batchUpdate(requests);
    },
  };
}

/** What Playwright says when its Chromium isn't there, with a made-up folder: a shot would show it if a screen did. */
const NO_CHROMIUM =
  "Executable doesn't exist at " +
  "/sandbox/browsers/chromium-0000/chrome-mac/Chromium.app/Contents/MacOS/Chromium\n" +
  "Looks like Playwright was just installed or updated.\nPlease run the following command to download new browsers:\n" +
  "    npx playwright install";

/** What it says when a page can't load without internet, with a made-up address. */
const NO_INTERNET = "net::ERR_INTERNET_DISCONNECTED at https://amazon.example/sandbox/order-history";

/** A spreadsheet when its reads fail, with an error as long as Google's own and of no kind the app knows. */
function unreadable(sheets: SheetsPorts, id: string): SheetsPorts {
  const down = async () => {
    throw new Error(googleDown(id).message);
  };
  return { ...sheets, readCells: down, readTabs: down };
}

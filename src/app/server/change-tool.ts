// Whether this Mac may go over to another tool spreadsheet. The run lock, the log and the import record stay behind in the
// one it leaves, and two tool spreadsheets can name the same finance sheet. So it stays while a run is going there, on any
// Mac, and while an import there hasn't finished: from the other spreadsheet nobody would see either. It only reads.
//
// Nobody may be stuck there. An account that can't see the spreadsheet, its drive or its finance sheet can neither work
// there nor finish anything, so it may leave. Every other refusal passes by itself, or says what support has to do.

import { APP_NAME } from "../../shared/app-name";
import { SharedDriveNotSeenError } from "../../shared/google-errors";
import { codeOf } from "../../shared/problem-report/classify";
import type { ProblemCode } from "../../shared/problem-report/codes";
import { MAX_CAUSES } from "../../shared/problem-report/frames";
import { leftToFinish, RecordNotRead } from "./finish-import-run";
import { settingNamesIn } from "./problems";
import type { ProgramRead } from "./program-source";
import type { AppContext } from "./routes";
import { otherRun, runHoldingLock } from "./runs";
import { ownWords } from "./told";
import { namingTwoLogs } from "./tool-drive";
import { CHECK_WRITE, readOnlyPorts } from "./work-ports";

export const KEEP_TOOL = {
  inUse: "Something is still going in the app. Wait for it to finish, then try again.",
  unfinished:
    "An earlier import may not have finished, and its record is in the tool spreadsheet this Mac uses now. Nothing was changed. Open Bank Import, choose the bank's file again and finish that import first.",
  /** After why the app can't finish an import. */
  byHand:
    "For support: The finance sheet and the Import ledger tab of the tool spreadsheet must both have every row of that import, each ledger line with that import's time under Imported at. Then try again.",
  edited:
    "The app can't read the run lock, the log or the import record of the tool spreadsheet this Mac uses now. Nothing was changed. For support: Bring back what somebody edited there, with Version history in Google Sheets, then try again.",
  signedOut: `The app isn't signed in to Google any more. Click Quit, open ${APP_NAME} again and sign in, then try again.`,
  /** For the run lock and the import record alike, so it says neither. */
  unknown: "The app couldn't check the tool spreadsheet this Mac uses now. Nothing was changed. Try again in a moment.",
} as const;

/** What to say for an error that isn't about what this account may see. Any other kind stays until somebody mends it. */
const REFUSED: { [K in ProblemCode]?: string } = {
  "google-busy": KEEP_TOOL.unknown,
  "google-unreachable": KEEP_TOOL.unknown,
  "google-signed-out": KEEP_TOOL.signedOut,
};

/** Why this Mac has to stay with its tool spreadsheet for now, in a sentence, or null. */
export async function whyKeepTool(ctx: AppContext): Promise<string | null> {
  const inUse = (): string | null => (ctx.lifetime.inUse() ? KEEP_TOOL.inUse : null);
  // Asked again once Google has answered: a run or a click can have started meanwhile, in another window.
  return inUse() ?? (await whyKeepSpreadsheet(ctx)) ?? inUse();
}

/** The same, as far as the tool spreadsheet can say. */
async function whyKeepSpreadsheet(ctx: AppContext): Promise<string | null> {
  const { opts, settings, runDeps, dropPorts, problems } = ctx;
  const read = await settings.read({ fresh: true });
  const { program } = read;
  const deps = runDeps(program);
  const { host } = opts.thisMac;
  try {
    if ((await runHoldingLock(deps, host)) !== null) return (await otherRun(deps, host)) ?? KEEP_TOOL.unknown;
    const work = { ports: readOnlyPorts(deps.unlogged, CHECK_WRITE), program, targets: deps.targets() };
    const left = await namingTwoLogs(deps.unlogged, () => leftToFinish(work));
    if (left === null) return null;
    if (left === "in the app") return KEEP_TOOL.unfinished;
    return driveToFix(read) ?? (left.recordUnread ? KEEP_TOOL.edited : `${left.why} ${KEEP_TOOL.byHand}`);
  } catch (err) {
    dropPorts(program);
    // An import record that can't be read may have an import to finish, whatever the reason, so this Mac stays.
    if (cantSee(err) && !(err instanceof RecordNotRead)) return driveToFix(read);
    opts.log(`Changing the tool spreadsheet: ${problems.errorLine(err)}`);
    return REFUSED[codeOf(err, "failed").code] ?? ownWords(err) ?? KEEP_TOOL.edited;
  }
}

/** Settings that name no drive, or not the tool spreadsheet's: then it's the setting that hides the log, not the account. */
function driveToFix({ toFix = [], problem }: ProgramRead): string | null {
  return settingNamesIn(toFix).includes("Shared drive") ? problem : null;
}

/** Whether Google says that a file or a drive isn't there, or not for this account. */
function cantSee(err: unknown): boolean {
  if (codeOf(err, "failed").code === "google-no-access") return true;
  let at = err;
  for (let depth = 0; depth < MAX_CAUSES; depth++) {
    if (at instanceof SharedDriveNotSeenError) return true;
    at = (at as { cause?: unknown } | null | undefined)?.cause;
  }
  return false;
}

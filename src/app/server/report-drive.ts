// Saves a problem report in Google Drive, in the Problem reports folder of the Tool folder, when the admin clicks Send to
// Support or Send Again, and at no other time. start.ts gives it to the app, and a test lists what else names this file.
//
// It writes through the write path, so the folder and each file have a log row before they are made: one Change, under an
// ID of the send's own, never the report's, which can be from the year before. It is neither a run nor one of the
// admin's single actions, which a run or a setting to fix refuses: a report is most needed just then, and it changes no
// record a run works on. So it takes no lock and waits for none. What must hold instead:
// - Settings could be read just now, and that read reached the tool spreadsheet the app was given. A wrong one would put
//   the report, and its log rows, in somebody else's folder. On a drive that isn't the spreadsheet's own, the year's log
//   would look missing (tool-drive.ts), so while Settings have a problem the drive is checked here too.
// - It never makes a year's log, not even when the year turns part-way. With no lock, a run or another Mac could be
//   making the same one, and with two no run can start. The next run makes it, and the report waits on this Mac.
//
// Nothing is tried again here. A try whose answer was lost may still have made its folder or a file, so both are looked
// for by name first, and a file's name is the report's own ID. One that Google never answered can land later still, so
// the next try gives Drive the same ID: Drive makes only one of an ID. When it refuses, what has the ID is looked at, and
// counts only where it was put and out of the trash. Two Macs can make the folder at once: the oldest is used from then
// on, and a file is looked for in each. In one app, a send waits for the one before it, a minute at most.

import { randomBytes } from "node:crypto";
import { GivenIds } from "../../shared/given-ids";
import { PlainError } from "../../shared/plain-error";
import { codeOf } from "../../shared/problem-report/classify";
import { REPORT_SENT_WHY } from "../../shared/problem-report/report";
import { newRunId } from "../../shared/run-lock/record";
import { NoLogYetError, whyNoLog } from "../../shared/write-path/run";
import type { ProgramRead } from "./program-source";
import type { AppContext } from "./routes";
import type { ReportFile, SaveInDrive } from "./send-report";
import { told } from "./told";
import { within } from "./within";
import { sentences } from "./work-ports";

export const REPORTS_FOLDER = "Problem reports";
/**
 * How long a send waits for it: on the real Google Drive an ordinary send takes about ten seconds. With the nine seconds
 * a send can wait for Google before (routes/problems.ts), that is under the 45 the page gives it, so the page always gets
 * this module's answer.
 */
export const WAIT_FOR_DRIVE_MS = 25_000;
/** How long the next send, and Quit, wait for one that Google doesn't answer. */
export const STUCK_AFTER_MS = 60_000;

export const WHEN_ONLINE = "Send it again when you're online.";
export const IN_A_MINUTE = "Send it again in a minute.";
export const AGAIN_OR_CALL = "Send it again, and call support if it keeps happening.";
export const AFTER_NEXT_RUN = "Send it again after the next run, which makes this year's log.";
export const TOO_SLOW = "Google took too long to answer.";
export const DRIVE_FAILED = "Something went wrong while the app saved it in Google Drive.";

type DriveApp = Pick<
  AppContext,
  "opts" | "settings" | "runDeps" | "dropPorts" | "checkSharedDrive" | "lifetime" | "problems"
>;

export function reportsInDrive(app: DriveApp): SaveInDrive {
  let last: Promise<unknown> = Promise.resolve();
  const ids = new GivenIds();
  return async (files, read) => {
    let answered = false;
    const turn = last;
    const saving = turn.then(() => save(app, ids, files, read, () => answered));
    const settled = turn.then(() => within(STUCK_AFTER_MS, saving)).catch(() => undefined);
    last = settled;
    // Longer than the answer: a write can still be on its way when the admin is told that Google took too long.
    void app.lifetime.whileSaving(() => settled);

    const failed = (reason: string, why: string): { saved: false; why: string } => {
      // The real ports keep a failed sign-in, so the next request signs in again.
      app.dropPorts(read?.program ?? app.settings.latest());
      app.opts.log(`Problem report not saved in Google Drive: ${reason}`);
      return { saved: false, why };
    };
    try {
      const done = await within(
        WAIT_FOR_DRIVE_MS,
        saving.then(() => true),
      );
      return done === null ? failed("Google took too long", `${TOO_SLOW} ${IN_A_MINUTE}`) : { saved: true };
    } catch (err) {
      return failed(app.problems.errorLine(err), whyNot(err));
    } finally {
      answered = true;
    }
  };
}

/** What stopped it, and what the admin does next. Never the error's text, unless the app wrote it for a screen. */
function whyNot(err: unknown): string {
  if (err instanceof NoLogYetError) return AFTER_NEXT_RUN;
  const { code } = codeOf(err, "failed");
  if (code === "google-unreachable") return WHEN_ONLINE;
  return sentences(told(err, DRIVE_FAILED), code === "google-busy" ? IN_A_MINUTE : AGAIN_OR_CALL);
}

/**
 * `answered`: the admin has been told that it isn't in Drive. Nothing is begun after that, but a write already on its way
 * goes on, so a file can still land. The report stays on the list, and Send Again finds what landed.
 */
async function save(
  app: DriveApp,
  ids: GivenIds,
  files: readonly ReportFile[],
  read: ProgramRead | null,
  answered: () => boolean,
): Promise<void> {
  const goOn = (): void => {
    if (answered()) throw new PlainError(TOO_SLOW);
  };
  goOn();
  // What an earlier read said may no longer hold, and this writes beside the spreadsheet it named.
  if (read === null) throw new PlainError(TOO_SLOW);
  if (read.tool.state !== "seen") throw read.error ?? new PlainError(read.problem ?? DRIVE_FAILED);
  const { program } = read;
  const deps = app.runDeps(program);
  // In My Drive mode Settings name no drive to check, as ProgramSource has it.
  if (read.problem !== null && program.myDriveFolderName === undefined) {
    const toFix = await app.checkSharedDrive(program, deps.targets().tool);
    if (toFix !== null) throw new PlainError(toFix);
  }
  const [{ person }, log] = await Promise.all([deps.claimant(), deps.findLog()]);
  if (log.log === null) throw await whyNoLog(log.store, log.year);

  const now = deps.unlogged.now();
  const runId = newRunId(now, -now.getTimezoneOffset(), randomBytes(3).toString("hex"));
  const ports = deps.logged({ runId, person, why: REPORT_SENT_WHY, holdsLock: false, log, makesLog: false });
  const [drive, toolFolder] = await Promise.all([ports.openDrive(), log.store.toolFolder()]);
  const folders = await drive.findFolders(toolFolder, REPORTS_FOLDER);
  if (folders.length > 0) ids.seen(toolFolder);
  const there = new Set((await Promise.all(folders.map((id) => drive.listFileNames(id)))).flat());
  for (const name of there) ids.seen(name);
  const missing = files.filter((f) => !there.has(f.name));
  if (missing.length === 0) return;
  await ports.change(REPORT_SENT_WHY, async () => {
    const folderId =
      folders[0] ??
      (await ids.make(drive, goOn, {
        key: toolFolder,
        name: REPORTS_FOLDER,
        parent: toolFolder,
        make: (id) => drive.createFolder(toolFolder, REPORTS_FOLDER, id),
      }));
    for (const { name, text } of missing) {
      const bytes = Buffer.from(text, "utf8");
      const make = (id: string) => drive.upload({ id, folderId, name, mimeType: "text/plain", bytes });
      await ids.make(drive, goOn, { key: name, name, parent: folderId, make });
    }
  });
}

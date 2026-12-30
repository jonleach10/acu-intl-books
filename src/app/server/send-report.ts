// Send to Support: keeps the report the admin previewed on this Mac, with its error's text in a second file, has both
// saved in Google Drive when the app was given a way to (`SaveInDrive`), and gives an email draft for the admin to send.
// The app sends no email. Send Again has a report kept here saved in Drive later. Real values stay in the error's file:
// the report passes the gate again each time, the draft says only fixed words, and support's log gets a failure's code
// alone. The routes in routes/problems.ts only call this module.
//
// Support can move this Mac to another tool spreadsheet. A report goes in Drive only while the app is on the one it is
// from, since the error's file can hold that program's values: a file beside it on this Mac says which that is. One
// without that file, saved before there was any, may be from another, so it doesn't go either.

import { createHash } from "node:crypto";
import type { ReportSent, SupportView } from "../api";
import { PROBLEM_CODES, PROBLEM_WORDS, type ProblemCode } from "../../shared/problem-report/codes";
import { checkReport } from "../../shared/problem-report/gate";
import {
  parseRunId,
  type ReportCatalogue,
  reportFileNames,
  reportIdIn,
  reportName,
  type RunId,
  withoutErrorFile,
} from "../../shared/problem-report/report";
import { VERSION } from "../../shared/version";
import type { AppProblems } from "./problems";
import type { ProgramRead } from "./program-source";
import { errorCode, NOT_OWNED, type ReportFiles } from "./report-files";
import { sentences } from "./work-ports";

/** One of a report's files, by the name it has on this Mac and in Drive. */
export interface ReportFile {
  name: string;
  text: string;
}

/**
 * Saves a report's files in Google Drive, in this order, leaving out any that is there already. It never throws: `why`
 * says in whole sentences what stopped it and what the admin does next. `settings` is what Settings say just now, or null
 * when Google didn't answer in time: then nothing is saved there.
 */
export type SaveInDrive = (
  files: readonly ReportFile[],
  settings: ProgramRead | null,
) => Promise<{ saved: true } | { saved: false; why: string }>;

export interface SendDeps {
  problems: AppProblems;
  /** This Mac's folder for reports; null when the app was given none. */
  files: ReportFiles | null;
  /** Null: reports stay on this Mac, and there's no Send Again. */
  drive: SaveInDrive | null;
  /** The values a report must never hold (denyList), as they are now: asked only for a report the app still has. */
  deny: () => Promise<readonly string[]>;
  /** The kinds of run a report may name. */
  catalogue: ReportCatalogue;
  /**
   * Settings read again, or null when they couldn't be in time, and support's email, as someone typed it, from the last
   * read that reached them. Asked once the report is on this Mac.
   */
  settingsNow: () => Promise<{ read: ProgramRead | null; supportEmail: string | null }>;
  /** The tool spreadsheet of that read, the one `drive` would save beside (AppContext.toolOf). */
  toolOf: (read: ProgramRead | null) => string | null;
  /** The server's line for support: a rule or a code, never a value. */
  log: (line: string) => void;
}

export type SendAnswer = { status: 200; sent: ReportSent } | { status: 404 | 422 | 500; error: string };

export const PREVIEW_GONE = "That report isn't ready to send any more. Look at it again, then send it.";
export const PREVIEW_AGAIN = "Something in the report can't be sent. Look at the report again, then send it.";
export const NOT_SAVED = "The report couldn't be saved on this Mac. Try again, and call support if it keeps happening.";
export const NO_ROOM = "This Mac's disk is full, so the report couldn't be saved. Free up some space, then try again.";
export const NOT_OUR_FOLDER =
  "The report couldn't be saved, because the folder for reports on this Mac isn't the app's own. Call support.";
const NO_ADDRESS = "There's no email address for support that the app can use, so tell support the report's name.";
export const SAVED_WITH_DRAFT =
  "The report is saved on this Mac only. Open the email draft and send it, so support knows about the report.";
export const SAVED_NO_DRAFT = `The report is saved on this Mac only. ${NO_ADDRESS}`;
export const IN_DRIVE = "The report is saved for support in Google Drive.";
export const IN_DRIVE_WITH_DRAFT = `${IN_DRIVE} Open the email draft and send it, so support knows about the report.`;
export const IN_DRIVE_NO_DRAFT = `${IN_DRIVE} ${NO_ADDRESS}`;
/** Before the reason why it isn't in Drive. */
export const ON_THIS_MAC = "The report is saved on this Mac.";
export const REPORT_GONE = "That report isn't on this Mac any more.";
export const UNREADABLE = "The app couldn't read it. Send it again, and call support if it keeps happening.";
export const NOT_FOR_DRIVE = "Something in it can't go in Google Drive. Tell support the report's name.";
export const FROM_ANOTHER_TOOL =
  "It may be from another tool spreadsheet, so it can't go in Google Drive. Tell support the report's name.";

/**
 * What the error's file starts with. When saving stops between the two files, and the preview is gone before Send is
 * pressed again, that file stays with no report, and this says so.
 */
export const errorFileHeader = (report: string): string =>
  `This is the error's text for ${report}. If that report isn't in this folder, saving it didn't finish, or someone moved it.`;

/** What the file on this Mac holds that takes a report off the list. */
export const sentFileText = (report: string): string => `${report} is saved in Google Drive too.\n`;

/** A tool spreadsheet's name in these files: made from its ID, which can't be told from it. */
export const toolFingerprint = (id: string): string => createHash("sha256").update(id).digest("hex");

/** What the file on this Mac holds that says which tool spreadsheet a report is from. */
export const toolFileText = (report: string, tool: string): string =>
  `${report} is from the tool spreadsheet with this fingerprint: ${tool}\n`;

/** What the admin reads for a save that failed with this code. */
function saveFailed(code: string | null): string {
  if (code === "ENOSPC" || code === "EDQUOT") return NO_ROOM;
  return code === "ENOTDIR" || code === NOT_OWNED ? NOT_OUR_FOLDER : NOT_SAVED;
}

/**
 * Saves a previewed report. The report goes last, so one that is there never lacks a file it names, or the one that says
 * which tool spreadsheet it is from. A send that failed, or is pressed again, may be repeated while the preview is kept:
 * the same files are kept once.
 */
export async function sendReport(deps: SendDeps, previewId: string): Promise<SendAnswer> {
  const kept = deps.problems.preview(previewId);
  if (kept === null) return { status: 404, error: PREVIEW_GONE };

  // Settings may name more now than when the report was made. A new preview takes that out, or says what to change.
  const gate = checkReport(kept.text, await deps.deny(), deps.catalogue);
  if (!gate.ok) {
    deps.log(`Problem report not saved: the gate refused line ${gate.line} by its ${gate.rule} rule`);
    return { status: 422, error: PREVIEW_AGAIN };
  }

  if (deps.files === null) {
    deps.log("Problem report not saved: this app was given no folder for reports");
    return { status: 500, error: NOT_SAVED };
  }
  const names = reportFileNames(kept.id);
  const files: ReportFile[] = [
    ...(kept.errorText === null
      ? []
      : [{ name: names.error, text: `${errorFileHeader(reportName(kept.id))}\n\n${kept.errorText}` }]),
    { name: names.report, text: kept.text },
  ];
  // Only Send Again asks for it.
  const from =
    deps.drive === null || kept.tool === null
      ? []
      : [{ name: names.tool, text: toolFileText(reportName(kept.id), kept.tool) }];
  try {
    for (const { name, text } of [...from, ...files]) await deps.files.save(name, text);
  } catch (err) {
    const code = errorCode(err);
    deps.log(`Problem report not saved on this Mac (${code ?? "no code"})`);
    return { status: 500, error: saveFailed(code) };
  }
  const settings = await deps.settingsNow();
  // With none noted, Send Again would refuse it, so it isn't offered here either.
  const fromHere = kept.tool !== null && kept.tool === deps.toolOf(settings.read);
  const report = { id: kept.id, code: kept.code, files, fromHere };
  return { status: 200, sent: await onThisMac(deps, deps.files, report, settings) };
}

/**
 * Send Again: saves a report kept on this Mac in Drive, as it was saved here. It passes the gate again first, since
 * Settings may name more now, and someone may have changed the file. When its error's file is gone from this Mac, the
 * report goes without the line that names it. One that isn't known to be from the tool spreadsheet in use is refused.
 */
export async function sendAgain(deps: SendDeps, name: string): Promise<SendAnswer> {
  const id = reportIdIn(name);
  if (id === null || deps.files === null) return { status: 404, error: REPORT_GONE };
  const names = reportFileNames(id);
  const notSent = (why: string, more: { draft: string | null; sendAgain: boolean }): SendAnswer => ({
    status: 200,
    sent: { saved: "mac-only", reportName: name, message: `${ON_THIS_MAC} ${why}`, ...more },
  });
  let text: string | null;
  let error: string | null;
  let from: string | null;
  try {
    text = await deps.files.read(names.report);
    error = await deps.files.read(names.error);
    from = await deps.files.read(names.tool);
  } catch (err) {
    deps.log(`Problem report on this Mac couldn't be read (${errorCode(err) ?? "no code"})`);
    return notSent(UNREADABLE, { draft: null, sendAgain: true });
  }
  if (text === null) return { status: 404, error: REPORT_GONE };

  // Settings first: just after a restart, nothing else has read the names the gate looks for.
  const settings = await deps.settingsNow();
  const gate = checkReport(text, await deps.deny(), deps.catalogue);
  const code = codeIn(text);
  if (!gate.ok || code === null) {
    const rule = gate.ok ? "no code" : `the gate refused line ${gate.line} by its ${gate.rule} rule`;
    deps.log(`Problem report not sent again: ${rule}`);
    const { supportEmail: email } = settings;
    const draft = code === null ? null : supportDraft({ email, id, code, version: VERSION, saved: "mac-only" });
    // The next press would be refused the same way.
    return notSent(NOT_FOR_DRIVE, { draft, sendAgain: false });
  }
  const files =
    error === null
      ? [{ name: names.report, text: withoutErrorFile(text) }]
      : [
          { name: names.error, text: error },
          { name: names.report, text },
        ];
  const fromHere = isFrom(deps.toolOf(settings.read), name, from);
  return { status: 200, sent: await onThisMac(deps, deps.files, { id, code, files, fromHere }, settings) };
}

/** Whether a report's file says that it is from this tool spreadsheet. */
function isFrom(tool: string | null, report: string, said: string | null): boolean {
  return tool !== null && said === toolFileText(report, tool);
}

/** What went wrong in a report's text: the first code with those words. The report's draft says no more than they do. */
function codeIn(text: string): ProblemCode | null {
  const said = /^What went wrong: (.+)$/m.exec(text)?.[1];
  return PROBLEM_CODES.find((code) => PROBLEM_WORDS[code].stuck === said) ?? null;
}

/**
 * The answer for a report whose files are on this Mac, once Drive has been tried. `fromHere`: it is from the tool
 * spreadsheet in use. Drive isn't tried for any other.
 */
async function onThisMac(
  deps: SendDeps,
  macFiles: ReportFiles,
  report: { id: RunId; code: ProblemCode; files: readonly ReportFile[]; fromHere: boolean },
  { read, supportEmail: email }: Awaited<ReturnType<SendDeps["settingsNow"]>>,
): Promise<ReportSent> {
  const { id, code, files } = report;
  const name = reportName(id);
  if (deps.drive !== null && !report.fromHere) {
    deps.log("Problem report not sent to Google Drive: it isn't known to be from this tool spreadsheet");
    return { saved: "mac-only", sendAgain: false, ...byEmailOnly(id, code, email) };
  }
  const answer = deps.drive === null ? null : await deps.drive(files, read);
  const saved = answer?.saved === true ? "drive" : "mac-only";
  const draft = supportDraft({ email, id, code, version: VERSION, saved });
  if (answer === null)
    return { saved, reportName: name, draft, message: draft === null ? SAVED_NO_DRAFT : SAVED_WITH_DRAFT };
  if (!answer.saved)
    return { saved, sendAgain: true, reportName: name, draft, message: sentences(ON_THIS_MAC, answer.why) };
  try {
    await macFiles.save(reportFileNames(id).sent, sentFileText(name));
  } catch (err) {
    // It stays on the list, and Send Again finds it in Drive.
    deps.log(`Problem report in Google Drive, but still listed on this Mac (${errorCode(err) ?? "no code"})`);
  }
  return { saved, reportName: name, draft, message: draft === null ? IN_DRIVE_NO_DRAFT : IN_DRIVE_WITH_DRAFT };
}

/** The names of the reports on this Mac alone, newest first: a report's ID starts with its date and time. */
export async function unsentReports(files: ReportFiles | null, log: (line: string) => void): Promise<string[]> {
  if (files === null) return [];
  let names: Set<string>;
  try {
    names = new Set(await files.names());
  } catch (err) {
    log(`Problem reports on this Mac couldn't be listed (${errorCode(err) ?? "no code"})`);
    return [];
  }
  return [...names]
    .map((name) => parseRunId(name.replace(/\.txt$/, "")))
    .filter((id) => id !== null)
    .filter((id) => !names.has(reportFileNames(id).sent))
    .sort()
    .reverse()
    .map(reportName);
}

type EmailOnly = NonNullable<SupportView["emailOnly"]>[number];

/** What the admin is told of a report that isn't from the tool spreadsheet in use. */
function byEmailOnly(id: RunId, code: ProblemCode | null, email: string | null): EmailOnly {
  const draft = code === null ? null : supportDraft({ email, id, code, version: VERSION, saved: "mac-only" });
  return { reportName: reportName(id), draft, message: `${ON_THIS_MAC} ${FROM_ANOTHER_TOOL}` };
}

/**
 * Those of the unsent reports that Send Again would refuse, for the page to say so first. One that can't be read is left
 * out: Send Again says that.
 */
export async function emailOnlyReports(
  files: ReportFiles,
  unsent: readonly string[],
  on: { tool: string | null; email: string | null },
): Promise<EmailOnly[]> {
  const only: EmailOnly[] = [];
  for (const name of unsent) {
    const id = reportIdIn(name)!;
    const names = reportFileNames(id);
    try {
      if (isFrom(on.tool, name, await files.read(names.tool))) continue;
      only.push(byEmailOnly(id, codeIn((await files.read(names.report)) ?? ""), on.email));
    } catch {
      continue;
    }
  }
  return only;
}

/**
 * One plain address, the only kind a draft goes to. In a mailto: link a `?` or `&` adds a header such as bcc, and a
 * comma, a semicolon or an encoded character can add an address. Settings take any text with one @, so an address with
 * any of them gets no draft.
 */
const PLAIN_ADDRESS = /^[A-Za-z0-9._+'-]{1,64}@(?:[A-Za-z0-9-]{1,63}\.){1,8}[A-Za-z]{2,63}$/;

const WHERE_IT_IS: Readonly<Record<ReportSent["saved"], string>> = {
  drive: "The report is in Google Drive, in the Tool folder's Problem reports folder.",
  "mac-only": "The report is on my Mac only, in the app's problem-reports folder.",
};

/**
 * The mailto: link the screen opens in the admin's mail app, or null with no address it can use. The report's name,
 * what went wrong in the code's fixed words, where the report is and the app's version, and nothing else: not the
 * error's file either. The admin sends it, so it says "my Mac".
 */
export function supportDraft(of: {
  email: string | null;
  id: RunId;
  code: ProblemCode;
  version: string;
  saved: ReportSent["saved"];
}): string | null {
  if (of.email === null || !PLAIN_ADDRESS.test(of.email)) return null;
  const to = of.email.split("@").map(encodeURIComponent).join("@");
  const body = [PROBLEM_WORDS[of.code].stuck, WHERE_IT_IS[of.saved], `App version: ${of.version}`].join("\r\n");
  return `mailto:${to}?subject=${encodeURIComponent(reportName(of.id))}&body=${encodeURIComponent(body)}`;
}

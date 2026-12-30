// Finish the last import: the run for a bank import that stopped with its rows in the finance sheet and their lines not in
// the import record, so that the next one is refused. What to do is the importer's (finish-import.ts); here are its reads,
// the words for the screen, and the run. Its preview writes nothing and takes no lock. The run plans again under the lock,
// and goes on only while the digest is the one the admin confirmed. Only its own route starts it (routes/finish-import.ts).

import { FileTooLargeError } from "../../shared/drive-bytes";
import { AuthError, isRateLimited, refusedByGoogle, SameFolderNameError } from "../../shared/google-errors";
import { PlainError } from "../../shared/plain-error";
import type { Program } from "../../shared/program";
import { formatDateFor, formatMoneyFor } from "../../shared/program-format";
import { loadRules } from "../../shared/rules/load";
import { SETTINGS_TAB } from "../../shared/settings";
import { parseMonthTab } from "../../shared/tabs";
import {
  everyImportFinished,
  type FinishPart,
  type FinishPlan,
  type FinishPorts,
  type FinishRefusal,
  finishImport,
  planFinish,
} from "../../tools/import-bank-statement/finish-import";
import { filesKept } from "../../tools/import-bank-statement/keep-export";
import { LEDGER_TAB, RecordNotRead } from "../../tools/import-bank-statement/run";
import type { FinishPreview } from "../api";
import { MAX_FILE_BYTES, readLogs, readUtf8 } from "./import-preview";
import { logReader } from "./log-reader";
import { monthAndYear, plural } from "./month-words";
import { otherCreditsCategoryIn } from "./rules";
import type { RunKindDef } from "./runs";
import { toldWhy } from "./told";
import type { CheckAnswer, ReadPorts, Targets } from "./work-ports";

/** For change-tool.ts, which asks what is left. */
export { RecordNotRead };

export const FINISH_UNREAD = "Couldn't look at the last import. Try again, and call support if it keeps happening.";
export const NOTHING_TO_FINISH = "Every import so far is finished, so there's nothing to do.";
export const FINISH_CHANGED =
  "Something changed since the app looked at the last import. Check what it shows now, then finish the import.";

/** Why the app can't finish an import by itself. Nothing was written in any of them. */
export const CANT_FINISH: Record<FinishRefusal, string> = {
  "record-not-ready": "The import record isn't ready, so the last import can't be finished. Call support.",
  "rows-unsure":
    "The app can't tell for certain whether the last import's rows are in the finance sheet. Nothing was changed. Call support.",
  "record-differs":
    "The import record has only some of the last import's rows, or too many. Nothing was changed. Call support.",
  "sheet-not-open":
    "The app can't tell for certain that the open finance sheet is the one the last import was for. It may be another year's, or one of its month tabs may be renamed or gone. Nothing was changed. Call support.",
  "folder-unread":
    "The app can't read the Bank statements folder in Drive, or there are two of that name. Nothing was changed. Call support.",
  "file-not-found":
    "The app can't tell for certain which file in Bank statements the last import read, or that file is gone. Nothing was changed. Call support.",
  "file-changed":
    "The last import's file in Bank statements may have been changed or renamed in Drive since it was added there. Nothing was changed. Call support.",
  "file-differs":
    "The last import's rows don't match its file in Bank statements and the vendor rules as they are now. Nothing was changed. Call support.",
  "line-in-record":
    "The import record already has a row like one of the last import's, added by another import. Nothing was changed. Call support.",
};

/**
 * What a run that couldn't finish the import says. Starting it again is safe in each, and choosing the bank's file is the
 * way there: its preview is refused while something is left to finish.
 */
export const FINISH_FAILED = {
  changed:
    "Something changed while the run was starting, so nothing was added. Choose the bank's file again to see what is left to finish.",
  lockLost:
    "This Mac may have lost the run lock, so the last import isn't finished. Choose the bank's file again to finish it.",
  unknown:
    "It isn't known whether the last import is finished. Choose the bank's file again: the app then shows what is left to finish, and adds nothing twice. Call support if it keeps happening.",
  wrong:
    "The app finished the last import, but the check afterwards found that something still isn't as it should be. Call support.",
} as const;

export interface FinishParams {
  /** The digest of the preview the admin confirmed. */
  digest: string;
}

/** Where a finish reads. */
export interface FinishWork {
  ports: ReadPorts;
  program: Program;
  targets: Targets;
}

async function reads({ ports, program, targets }: FinishWork): Promise<FinishPorts> {
  // Once for the logs and the bank files together: each opening is a call to Google.
  let opened: ReturnType<ReadPorts["openDrive"]> | null = null;
  const openDrive = () => (opened ??= ports.openDrive());
  const openSheets: ReadPorts["openSheets"] = (target) => ports.openSheets(target);
  const logs = logReader({ openDrive, openSheets }, program, { production: targets.tool.isProduction })!;
  const tool = await ports.openSheets(targets.tool);
  return {
    financeSheets: await Promise.all(
      targets.financeSheets.map(async ({ year, target }) => ({ year, sheets: await ports.openSheets(target) })),
    ),
    tool,
    readLogs: (years) => readLogs(logs, years),
    // Rules that need fixing name no vendor for certain, so only a row under the bank's own name is matched then.
    aliases: async () => {
      const otherCredits = otherCreditsCategoryIn(await tool.readCells(SETTINGS_TAB));
      const rules = await loadRules(tool, { otherCreditsCategory: otherCredits ?? "" });
      return rules.ok ? rules.book.table : { vendors: [], credits: [], creditDefault: "" };
    },
    keptExports: async (years) => {
      const drive = await openDrive();
      const ids: string[] = [];
      try {
        for (const year of years) {
          const files = await filesKept(drive, { program, target: targets.drive(), year });
          // A Google Sheet made from a bank file has no checksum, and Drive can't send it as a file.
          ids.push(...files.filter((f) => f.md5Checksum !== undefined).map((f) => f.id));
        }
        return ids;
      } catch (err) {
        if (err instanceof AuthError) throw err;
        if (err instanceof SameFolderNameError || (refusedByGoogle(err) && !isRateLimited(err))) return null;
        throw err;
      }
    },
    readExport: async (fileId) => {
      const drive = await openDrive();
      try {
        const bytes = await drive.readBytes(fileId, MAX_FILE_BYTES);
        // Asked after the bytes, so that a change while they came shows.
        const { createdTime, modifiedTime } = await drive.getFile(fileId);
        return { text: readUtf8(bytes), createdTime, modifiedTime };
      } catch (err) {
        if (err instanceof FileTooLargeError || (err as { status?: unknown } | null)?.status === 404) return null;
        throw err;
      }
    },
  };
}

/** The plan, for the screen: a read that fails says why, and to try again. */
async function plan(work: FinishWork): Promise<FinishPlan> {
  try {
    return await planFinish(await reads(work), { program: work.program, now: work.ports.now() });
  } catch (err) {
    throw new PlainError(toldWhy(err, FINISH_UNREAD), { cause: err });
  }
}

/**
 * What is left of an import that stopped, or null when every one finished: whether the app can finish it, or why not.
 * `recordUnread`: the record or the log can't be gone by, so it isn't known. It only reads, and the finance sheet only
 * when something is left. Throws `RecordNotRead` when the record couldn't be read.
 */
export async function leftToFinish(
  work: FinishWork,
): Promise<null | "in the app" | { why: string; recordUnread: boolean }> {
  const from = await reads(work);
  const now = work.ports.now();
  if (await everyImportFinished(from, now)) return null;
  const planned = await planFinish(from, { program: work.program, now });
  if (planned.kind === "nothing") return null;
  if (planned.kind === "ready") return "in the app";
  return { why: refusalWords(planned), recordUnread: planned.refusal === "record-not-ready" };
}

/**
 * What finishing would do now. `otherRun` gives the sentence naming the run that is going, or null: an import that is
 * going looks like one that stopped, until its rows are in the record too.
 */
export async function finishPreview(work: FinishWork, otherRun: () => Promise<string | null>): Promise<FinishPreview> {
  const planned = await plan(work);
  const going = planned.kind === "nothing" ? null : await otherRun();
  return going === null ? shown(planned, work.program) : { state: "going", message: going };
}

function shown(planned: FinishPlan, program: Program): FinishPreview {
  if (planned.kind === "nothing") return { state: "nothing", message: NOTHING_TO_FINISH };
  if (planned.kind === "refused") return { state: "refused", message: refusalWords(planned) };
  const { imports, digest } = planned;
  return {
    state: "ready",
    imports: imports.map(({ source, importedAt, parts }) => {
      const at = new Date(importedAt);
      const day = { year: at.getFullYear(), month: at.getMonth() + 1, day: at.getDate() };
      return {
        file: source,
        date: formatDateFor(program, day),
        months: parts.map((part) => ({
          name: monthAndYear(parseMonthTab(part.tab)!),
          rows: part.rows,
          importAgain: part.outcome === "never landed",
          effect: effectOf(part, false),
          toImport: part.toImport.map(({ date, cents }) => ({
            date: formatDateFor(program, date),
            amount: formatMoneyFor(program, cents),
          })),
        })),
      };
    }),
    digest,
  };
}

/** The refusal, with the months and numbers of rows support is to look for. No row's values. */
function refusalWords({ refusal, look = [] }: Extract<FinishPlan, { kind: "refused" }>): string {
  if (look.length === 0) return CANT_FINISH[refusal];
  const each = look.map(({ tab, rows }) => `${rows} in ${monthAndYear(parseMonthTab(tab)!)}`);
  const list = each.length < 2 ? each[0]! : `${each.slice(0, -1).join(", ")} and ${each.at(-1)!}`;
  return `${CANT_FINISH[refusal]} Rows to look for: ${list}.`;
}

/** What finishing does for a month, or `done`: what it did. */
function effectOf({ rows, outcome }: FinishPart, done = false): string {
  if (outcome === "never landed") {
    const none = rows === 1 ? "Its row never reached the sheet." : `None of its ${rows} rows reached the sheet.`;
    return `${none} Import the file again to add ${rows === 1 ? "it" : "them"}.`;
  }
  const [are, them, were] = rows === 1 ? ["row is", "it", "was"] : [`${rows} rows are`, "them", "were"];
  return done
    ? `Its ${are} in the sheet, and ${were} added to the import record.`
    : `Its ${are} in the sheet. Finishing adds ${them} to the import record.`;
}

export const FINISH_LAST_IMPORT: RunKindDef<FinishParams, { digest: string }> = {
  what: "Finish the last import",
  usesAmazon: false,
  takesParams: true,
  summarise: [LEDGER_TAB],
  check: async (work) => {
    const planned = await plan(work);
    const preview = shown(planned, work.program);
    if (preview.state !== "ready") return refuse(preview.message, preview);
    return preview.digest === work.params.digest ? { go: { digest: preview.digest } } : refuse(FINISH_CHANGED, preview);
  },
  steps: async ({ ports, program, targets, keys, lockLost, checked }) => {
    const work = { ports, program, targets };
    return [
      {
        name: "Finishing the last import",
        run: async (ctx) => {
          let ended;
          try {
            const into = {
              ...(await reads(work)),
              tool: await ports.openSheets(targets.tool),
              keys,
              logNoLines: (tab: string, why: string) => ports.logNoLines(tab, why),
              shouldStop: lockLost,
              onDone: (part: FinishPart) => {
                const { tab, rows, outcome } = part;
                ctx.count(outcome === "never landed" ? "importAgain" : "recorded", rows);
                ctx.line(`${tab}: ${effectOf(part, true)}`);
              },
            };
            ended = await finishImport(into, { program, now: ports.now(), digest: checked.digest });
          } catch (err) {
            throw new PlainError(FINISH_FAILED.unknown, { cause: err });
          }
          if (ended !== "done") throw new PlainError(FINISH_FAILED[ended === "changed" ? "changed" : "lockLost"]);
        },
      },
      {
        name: "Checking the import record",
        run: async () => {
          let left;
          try {
            left = await plan(work);
          } catch (err) {
            throw new PlainError(FINISH_FAILED.unknown, { cause: err });
          }
          if (left.kind !== "nothing") throw new PlainError(FINISH_FAILED.wrong);
        },
      },
    ];
  },
  finished: ({ recorded = 0, importAgain = 0 }) =>
    [
      ...(recorded > 0 ? [`Added ${plural(recorded, "row")} to the import record`] : []),
      ...(importAgain > 0 ? [`${plural(importAgain, "row")} never reached the sheet: import the file again`] : []),
    ].join("; "),
};

/** The preview goes back with every refusal, so the screen shows what there is to finish now. */
function refuse(error: string, preview: FinishPreview): CheckAnswer<never> {
  return { refuse: { status: 409, body: { error, preview } } };
}

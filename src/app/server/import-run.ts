// The run that imports the bank's file. Its check plans the import again, under the run lock, and goes on only when that is
// what the admin confirmed: the digest covers the file, the rows to add, the notes and the import record. Its steps keep
// the file in Drive, then for each year with new rows, oldest first, add them and mark the ones that need no receipt; a
// file that can't be kept adds no row, one with no new rows is only kept, and a year that fails stops the ones after it.
// The importer is the command line's (importFromApp), and asks once more, just before it writes a year, whether the lock
// is still held and the plan for that year still the confirmed one. What can go wrong from there on is worded here, and
// what stops an import before it is import-preview.ts's.

import { PlainError } from "../../shared/plain-error";
import type { Program } from "../../shared/program";
import { KEEP_FAILED, keepExport } from "../../tools/import-bank-statement/keep-export";
import { type ImportedRow, type ImportResult, importFromApp, LEDGER_TAB } from "../../tools/import-bank-statement/run";
import { markNoReceiptTab, monthTabs } from "../../tools/receipts-inbox/no-receipt";
import type { ImportPreview } from "../api";
import {
  type BankFile,
  digestOf,
  isWithdrawalOf,
  mayBeDuplicateIn,
  type PlannedImport,
  planImport,
  readLogs,
  refusal,
  tabsInWords,
  type YearPart,
} from "./import-preview";
import { cashLinesWith } from "./import-cash-lines";
import { type LogReader, logReader } from "./log-reader";
import { plural } from "./month-words";
import type { KindStep, RunKindDef, StepsWork } from "./runs";
import { told } from "./told";
import type { CheckAnswer, ReadPorts, Targets, WritePorts } from "./work-ports";

/** The file, and the digest of the preview the admin confirmed. */
export interface ImportParams {
  file: BankFile;
  digest: string;
}

export const IMPORT_CHANGED = "The sheet changed after the preview. Check the new preview, then import again.";
/** The same for a file with no row left to add, which can still be kept. */
export const KEEP_CHANGED = "The sheet changed after the preview.";

/**
 * What to do about an import that may have stopped between its two writes. It promises no button: the app may not be able
 * to finish this one, as when somebody typed a line in its month, or it may have nothing to finish. Which it is, only
 * choosing the file again tells.
 */
const CHOOSE_AGAIN =
  "Choose the file again: the app then shows Finish the Last Import, a new preview, or why you need support.";

/** The sentences of a failed import. `ofYear` is " for 2027", or nothing where they speak of every row it had to add. */
const importFailed = (ofYear: string) => ({
  notStarted: `The app couldn't read what it needs, so no row${ofYear} was added. Import the file again, and call support if it keeps happening.`,
  lockLost: `This Mac may have lost the run lock before the rows${ofYear} were added, so it added none. Choose the file again: its preview shows what is in the sheet.`,
  changed: `Something changed after the preview, so no row${ofYear} was added. Choose the file again and check the new preview.`,
  refused: `The rows${ofYear} couldn't be added, so none of them is in the sheet. Import the file again, and call support if it keeps happening.`,
  unknown: `It isn't known whether the rows${ofYear} were added. Choose the file again: its preview shows which rows are in the sheet.`,
  refusedAndBlocked: `The rows${ofYear} couldn't be added, so none of them is in the sheet. ${CHOOSE_AGAIN}`,
  unknownAndBlocked: `It isn't known whether the rows${ofYear} were added. ${CHOOSE_AGAIN}`,
  recordUnsure: `The rows${ofYear} are in the finance sheet, but the import record may not have them. ${CHOOSE_AGAIN}`,
  unchecked: `The rows${ofYear} were added, but the app couldn't check them, and hasn't marked the ones that need no receipt. Look at them in the finance sheet, then start Mark rows that need no receipt.`,
  mayBeTwice: `The rows${ofYear} were added, but this Mac may have lost the run lock while it added them, so another run may have added them too. Look for rows that are in twice, and call support.`,
  wrong: `The rows${ofYear} were added, but the check afterwards found something in the finance sheet or the import record that isn't as it should be. Call support.`,
  unmarked: `The rows${ofYear} were added, but the ones that need no receipt may not all be marked. Start Mark rows that need no receipt to do the rest.`,
});

/** What a failed import says. Each holds in every case it is shown for: support and the admin go by it. */
export const IMPORT_FAILED = importFailed("");

/** Why a year's rows weren't added, or weren't all dealt with: a sentence above, or the preview's words for a refusal. */
type Failure = keyof typeof IMPORT_FAILED | { refusal: string };

/** These leave none of the year's rows in. So does a refusal. */
const NONE_IN: ReadonlySet<Failure> = new Set<Failure>([
  "notStarted",
  "lockLost",
  "changed",
  "refused",
  "refusedAndBlocked",
]);

/**
 * What an import says that failed at the year `parts[i]`. With new rows in several years it says what became of each: the
 * ones before it are in, and no row of the ones after it is. While none is in at all, it names no year.
 */
function failedAt(parts: readonly YearPart[], i: number, failure: Failure): string {
  const [before, after] = [parts.slice(0, i), parts.slice(i + 1)].map((p) => p.map(({ year }) => year).join(" and "));
  const noneIn = typeof failure !== "string" || NONE_IN.has(failure);
  if (!before && (!after || noneIn)) return typeof failure === "string" ? IMPORT_FAILED[failure] : failure.refusal;
  const { year } = parts[i]!;
  return [
    ...(before ? [`The rows for ${before} are in the finance sheet.`] : []),
    typeof failure === "string"
      ? importFailed(` for ${year}`)[failure]
      : `No row for ${year} was added. ${failure.refusal}`,
    // The run that may have had the lock meanwhile may have added them, from the same file.
    ...(after
      ? [failure === "mayBeTwice" ? `This Mac added no row for ${after}.` : `No row for ${after} was added.`]
      : []),
    // The other sentences say it themselves.
    ...(after && !noneIn ? ["Import the file again afterwards."] : []),
  ].join(" ");
}

/** What the step that adds cash withdrawals to the Cash tab goes by. */
export interface CashLinesWork extends Pick<StepsWork<unknown, unknown>, "ports" | "program" | "targets" | "lockLost"> {
  /** Whether the run has a cash withdrawal to import. */
  hasWithdrawal: boolean;
  /** The rows the run has added, once it has. */
  imported: () => readonly AddedRow[];
}

/** `mayBeDuplicate`: the preview's notes named it, so the sheet may have the payment twice now. */
export type AddedRow = ImportedRow & { mayBeDuplicate: boolean };

/** That step, or none when the file has no cash withdrawal. It never fails the run. */
export type CashLinesSteps = (work: CashLinesWork) => KindStep[];

/** For an import that is made without the step (import-cash-lines.ts). The app's own has it: a one-way door that a test holds. */
const NO_CASH_LINES: CashLinesSteps = () => [];

/** For a run that takes the step: its previews say what it adds (RunKindDef). */
const cashLinesSaid = (cashLines: CashLinesSteps): { addsCashLines?: true } =>
  cashLines === NO_CASH_LINES ? {} : { addsCashLines: true };

/** The import into every open finance sheet. `cashLines` comes after all the import's own steps. */
export const importBankFile = (cashLines: CashLinesSteps = NO_CASH_LINES): RunKindDef<ImportParams, PlannedImport> => ({
  what: "Import the bank file",
  usesAmazon: false,
  takesParams: true,
  summarise: [LEDGER_TAB],
  ...cashLinesSaid(cashLines),
  check: async ({ ports, program, targets, params }) => {
    const planned = await planImport(
      {
        ports,
        program,
        financeSheets: targets.financeSheets,
        tool: targets.tool,
        drive: targets.drive,
        logs: logsOf(ports, program, targets),
        // The run that is going is this one.
        otherRun: async () => null,
        ...cashLinesSaid(cashLines),
      },
      params.file,
    );
    if (!("preview" in planned)) return refuse(planned.message, planned);
    const { preview } = planned;
    if (preview.digest !== params.digest)
      return refuse(preview.nothing === null ? IMPORT_CHANGED : KEEP_CHANGED, preview);
    // A file with no new rows can still be one to keep, unless it is kept already or has no booked row to go by.
    return preview.nothing !== null && preview.kept !== false ? refuse(preview.nothing, preview) : { go: planned };
  },
  steps: async ({ ports, program, targets, keys, lockLost, params, checked }) => {
    const { parts, text, aliases } = checked;
    // One instant for the file and every year's rows: the log ties them together by it.
    const now = ports.now();
    let file = "";
    const keepTheFile: KindStep = {
      name: "Keeping the file in Bank statements",
      run: async (ctx) => {
        try {
          const drive = await ports.openDrive();
          const opts = { file: params.file, program, target: targets.drive(), now };
          const { kept, line } = await keepExport({ drive, keys, shouldStop: lockLost }, opts);
          ctx.count("kept", kept);
          ctx.line(line);
          file = `The bank file is kept in ${program.bankStatementsFolder}.`;
          if (checked.preview.counts.new === 0) ctx.result(`${file} It had no new rows.`);
        } catch (err) {
          throw err instanceof PlainError ? err : new PlainError(KEEP_FAILED.failed, { cause: err });
        }
      },
    };

    // What the whole run says at its end.
    const added: ImportResult["perTab"] = [];
    const rowsIn: AddedRow[] = [];
    let marked = 0;
    const several = parts.length > 1;
    const yearSteps = ({ year, target, digest }: YearPart, i: number): KindStep[] => {
      const failed = (failure: Failure, cause: unknown) => {
        // Trying again doesn't help an app that has to be signed in first, so a read that failed says why, if it can.
        const why = failure === "notStarted" ? told(cause, "") : "";
        return new PlainError(`${why} ${failedAt(parts, i, failure)}`.trim(), { cause });
      };
      // This year's alone: a year that couldn't be read mustn't be told as one whose rows were added.
      let touched: ReadonlySet<string> | null = null;
      return [
        {
          name: several ? `Adding the rows for ${year}` : "Adding the rows",
          run: async (ctx) => {
            let mayBeTwice = false;
            try {
              // The logs are read again for each year, so that the second one sees what the first one did.
              const logs = logsOf(ports, program, targets);
              const others = targets.financeSheets.filter((s) => s.target.id !== target.id);
              const into = {
                sheets: await ports.openSheets(target),
                tool: {
                  sheets: await ports.openSheets(targets.tool),
                  otherFinanceSheets: await Promise.all(others.map((s) => ports.openSheets(s.target))),
                  readLogs: (years: readonly number[]) => readLogs(logs, years),
                },
                keys,
                shouldStop: lockLost,
                confirm: (planned: ImportResult) => digestOf(planned, params.file, program, year) === digest,
                // Told here, not from the result: a read that fails after this gives none.
                onAdded: (result: ImportResult) => {
                  const { perTab, imported } = result;
                  touched = new Set(perTab.map((t) => t.tab));
                  added.push(...perTab);
                  const mayBeDuplicate = mayBeDuplicateIn(result);
                  rowsIn.push(...imported.map((row) => ({ ...row, mayBeDuplicate: mayBeDuplicate(row) })));
                  // Asleep between the question above and the write, this Mac may have added rows that another one had.
                  mayBeTwice = lockLost();
                  ctx.count("months", perTab.length);
                  for (const { tab, rows, isNew } of perTab) {
                    ctx.count("imported", rows);
                    ctx.line(`${tab}: ${plural(rows, "row")} added${isNew ? ", in a new tab" : ""}`);
                  }
                },
              };
              const opts = { fileName: params.file.name, text, aliases, program, year: year ?? undefined, target, now };
              const result = await importFromApp(into, opts);
              // An earlier year's rows are in, so nothing is said of importing them another way.
              const shown = i === 0 ? result : { ...result, dateRange: null };
              const wrong = mayBeTwice
                ? "mayBeTwice"
                : whatWentWrong(shown, program, targets.financeSheets.length > 1 ? year : null);
              if (wrong !== null) throw failed(wrong, result.failure?.error);
            } catch (err) {
              if (err instanceof PlainError) throw err;
              throw failed(touched === null ? "notStarted" : mayBeTwice ? "mayBeTwice" : "unchecked", err);
            }
          },
        },
        {
          name: several ? `Marking ${year}'s rows that need no receipt` : "Marking rows that need no receipt",
          run: async (ctx) => {
            try {
              const sheets = await ports.openSheets(target);
              for (const tab of await monthTabs(sheets)) {
                if (!touched?.has(tab.title)) continue;
                const marks = await markNoReceiptTab(sheets, tab, { dryRun: false, keys });
                marked += marks.length;
                ctx.count("marked", marks.length);
                ctx.line(`${tab.title}: ${plural(marks.length, "row")} marked`);
              }
            } catch (err) {
              throw failed("unmarked", err);
            }
            const rows = added.reduce((n, t) => n + t.rows, 0);
            const said = marked === 0 ? "" : ` Marked ${plural(marked, "row")} as needing no receipt.`;
            // The run tells only the last one.
            ctx.result(`Imported ${plural(rows, "row")} into ${tabsInWords(added)}. ${file}${said}`);
          },
        },
      ];
    };
    const hasWithdrawal = checked.preview.rows.some(isWithdrawalOf(program));
    return [
      keepTheFile,
      ...parts.flatMap(yearSteps),
      ...cashLines({ ports, program, targets, lockLost, hasWithdrawal, imported: () => rowsIn }),
    ];
  },
  finished: ({ kept = 0, imported = 0, months = 0, marked = 0, cashLines = 0 }) => {
    const file = kept > 0 ? "Kept the file" : "The file was kept before";
    const cash = cashLinesAdded(cashLines);
    if (imported === 0) return `${file}; it had no new rows${cash}`;
    return `${file}; imported ${plural(imported, "row")} into ${plural(months, "month")}; marked ${plural(marked, "row")}${cash}`;
  },
});

// The Cash page has its card (cash-card.ts), so what this leaves out waits there.
export const IMPORT_BANK_FILE = importBankFile(cashLinesWith(true));

/** The end of the run's `finished`: nothing when the step added no line. */
const cashLinesAdded = (n: number): string => (n === 0 ? "" : `; added ${plural(n, "line")} to the Cash tab`);

function logsOf(ports: ReadPorts | WritePorts, program: Parameters<typeof logReader>[1], targets: Targets): LogReader {
  return logReader(ports, program, { production: targets.tool.isProduction })!;
}

/** The preview goes back with every refusal, so the screen shows the file as it is now. */
function refuse(error: string, preview: ImportPreview): CheckAnswer<never> {
  return { refuse: { status: 409, body: { error, preview } } };
}

/** What went wrong with a year's import, or with its check afterwards; null when all is well. */
function whatWentWrong(result: ImportResult, program: Program, year: number | null): Failure | null {
  switch (result.refusal) {
    case undefined:
      if (!result.written) return "changed"; // Nothing new any more.
      return result.problems.length > 0 ? "wrong" : null;
    case "stopped":
      return "lockLost";
    case "not-confirmed":
      return "changed";
    case "write-failed": {
      const { state, blocksNext } = result.failure!;
      if (state === "not applied") return blocksNext ? "refusedAndBlocked" : "refused";
      return blocksNext ? "unknownAndBlocked" : "unknown";
    }
    case "record-write-failed":
      return "recordUnsure";
    default:
      return { refusal: refusal(result, program, year).message };
  }
}

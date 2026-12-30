// Part of step 12: an import that stops half-way, and the run that finishes it, by the addresses the Bank Import
// screen uses.

import type { FinishPreview, FinishRefused, ImportPreview, ImportRefused } from "../../app/api";
import { createApp } from "../../app/server/app";
import type { Program } from "../../shared/program";
import { MarkdownReport } from "../../shared/report";
import { parseMonthTab } from "../../shared/tabs";
import { LEDGER_TAB } from "../../tools/import-bank-statement/run";
import { type BankExport, nextFile } from "../demo-data/bank-csv";
import type { FakePorts } from "../fakes/ports";
import type { FakeSheets } from "../fakes/sheets";
import { copyOf, HOST, readEvents, sandboxOptions, TOKEN } from "./app";

export interface AppFinishImportSeam {
  /** What was done, and what came of it. */
  steps: { did: string; result: string }[];
  /** True when every part came out as it should. */
  ok: boolean;
  report: MarkdownReport;
}

/**
 * On two copies of the demo as step 12 leaves it, each with the import record in the tool spreadsheet, as after go-live.
 * The bank's next file is imported and Google stops answering: on the first copy after the rows are in, on the second
 * before. The next import is refused, the last one is finished, and the same file is imported again. Then the sheet and the
 * record have each of its rows once.
 */
export async function driveAppFinishImport(
  withTool: Program & { testToolSpreadsheetId: string },
  from: FakePorts,
  financeSheetId: string,
  bank: BankExport,
  opts: { today: string },
): Promise<AppFinishImportSeam> {
  const steps: AppFinishImportSeam["steps"] = [];
  let ok = true;
  const told = (did: string, result: string, wanted: string): void => {
    steps.push({ did, result });
    ok &&= result === wanted;
  };
  const text = nextFile(bank, from.now());

  for (const stopped of ["after its rows", "before its rows"] as const) {
    const ports = copyOf(withTool, from);
    const [finance, tool] = [ports.sheet(financeSheetId), ports.sheet(withTool.testToolSpreadsheetId)];
    recordToTool(finance, tool);
    const had = [rowsOf(finance), linesOf(tool)] as const;
    const since = () => `${rowsOf(finance) - had[0]} new rows, ${linesOf(tool) - had[1]} new record lines`;

    const app = appOf(withTool, ports);
    const rowsAreIn = stopped === "after its rows";
    failOnce(rowsAreIn ? tool : finance);
    told(
      `Import the bank's next file; it stops ${stopped} are in`,
      `${await app.importIt(text)}; ${since()}`,
      `failed; ${rowsAreIn ? 2 : 0} new rows, 0 new record lines`,
    );
    told("Import it again", await app.importIt(text), "refused (409): earlier-import-unfinished");
    told(
      "Finish the last import",
      `${await app.finishIt()}; ${since()}`,
      rowsAreIn
        ? "finished, 2 rows recorded, 0 to import again; 2 new rows, 2 new record lines"
        : "finished, 0 rows recorded, 2 to import again; 0 new rows, 0 new record lines",
    );
    told(
      "Import the same file once more",
      `${await app.importIt(text)}; ${since()}`,
      `${rowsAreIn ? "refused (409): nothing new" : "finished"}; 2 new rows, 2 new record lines`,
    );
  }

  const report = new MarkdownReport()
    .heading(1, "Sandbox: finishing an import that stopped")
    .paragraph(
      `${opts.today}. The app, on two copies of the demo as it is after step 12's run, with the import record in the tool spreadsheet.`,
    )
    .table(
      ["What", "Result"],
      steps.map((s) => [s.did, s.result]),
    )
    .paragraph(`Finished as it should be: ${ok ? "yes" : "NO"}.`);
  return { steps, ok, report };
}

const filled = (rows: FakeSheets["tabs"][number]["grid"]): number =>
  rows.filter((r) => r.some((c) => c.text !== "")).length;
const rowsOf = (sheets: FakeSheets): number =>
  // Without each month tab's header.
  sheets.tabs.filter((t) => parseMonthTab(t.title)).reduce((n, t) => n + filled(t.grid) - 1, 0);
const linesOf = (sheets: FakeSheets): number => filled(sheets.tab(LEDGER_TAB).grid);

/** Moves the import record to the tool spreadsheet, where it is after go-live. */
export function recordToTool(finance: FakeSheets, tool: FakeSheets): void {
  // With an ID of its own: a copied sheet's next one is taken already.
  tool.tabs.push({ ...finance.tab(LEDGER_TAB), sheetId: Math.max(...tool.tabs.map((t) => t.sheetId)) + 1 });
  finance.tabs = finance.tabs.filter((t) => t.title !== LEDGER_TAB);
}

/** The next batch to these sheets gets no answer, and never landed. */
export function failOnce(sheets: FakeSheets): void {
  const batchUpdate = sheets.batchUpdate.bind(sheets);
  sheets.batchUpdate = async () => {
    sheets.batchUpdate = batchUpdate;
    throw new Error("Google stopped answering");
  };
}

/** The app, and what the admin does in it. */
function appOf(program: Program, ports: FakePorts) {
  // Its own lines are kept out of the run's log: one for a run that failed names its problem by a random ID.
  const app = createApp(sandboxOptions(program, ports, () => {}));

  const headers = async () => {
    const launch = await app.request(`/?token=${TOKEN}`, { headers: { host: HOST } });
    const cookie = (launch.headers.get("set-cookie") ?? "").split(";")[0]!;
    return { host: HOST, origin: `http://${HOST}`, cookie };
  };
  const send = async (path: string, text: string, digest?: string) => {
    const body = new FormData();
    body.set("file", new File([text], "Export.csv", { type: "text/csv" }));
    if (digest !== undefined) body.set("digest", digest);
    return app.request(path, { method: "POST", headers: await headers(), body });
  };
  const end = async (runId: string) => {
    const res = await app.request(`/api/runs/${runId}/events`, { headers: await headers() });
    const done = readEvents(await res.text()).find((e) => e.type === "done");
    return done?.type === "done" ? done : { outcome: "no end", counts: {} as Record<string, number> };
  };

  return {
    /** How the import of the file ended, or why it was refused. */
    importIt: async (text: string): Promise<string> => {
      const shown = (await (await send("/api/import/preview", text)).json()) as ImportPreview;
      const started = await send("/api/import", text, shown.state === "ready" ? shown.digest : "");
      if (started.status === 202) return (await end(((await started.json()) as { runId: string }).runId)).outcome;
      const { preview } = (await started.json()) as ImportRefused;
      return `refused (${started.status}): ${preview?.state === "refused" ? preview.kind : "nothing new"}`;
    },
    /** How finishing the last import ended, once its preview was confirmed. */
    finishIt: async (): Promise<string> => {
      const looked = await app.request("/api/import/unfinished", { headers: await headers() });
      const shown = (await looked.json()) as FinishPreview;
      if (shown.state !== "ready") return `${shown.state}: ${shown.message}`;
      const started = await app.request("/api/import/finish", {
        method: "POST",
        headers: { ...(await headers()), "Content-Type": "application/json" },
        body: JSON.stringify({ digest: shown.digest }),
      });
      if (started.status !== 202)
        return `refused (${started.status}): ${((await started.json()) as FinishRefused).error}`;
      const { outcome, counts } = await end(((await started.json()) as { runId: string }).runId);
      return `${outcome}, ${counts.recorded ?? 0} rows recorded, ${counts.importAgain ?? 0} to import again`;
    },
  };
}

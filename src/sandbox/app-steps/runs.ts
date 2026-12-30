// Step 12: a writing run in the app, under the run lock.

import type { LockView } from "../../app/api";
import type { SpreadsheetTarget } from "../../shared/config";
import type { Ports } from "../../shared/ports";
import type { Program } from "../../shared/program";
import { MarkdownReport } from "../../shared/report";
import { readLockRecord } from "../../shared/run-lock/lock";
import type { FakeSheets } from "../fakes/sheets";
import { HOST, readEvents, sandboxApp, TOKEN } from "./app";

export interface AppRunSeam {
  status: number;
  /** The run's steps, one per month tab, and how it ended. */
  steps: number;
  outcome: string;
  marked: number;
  /** The preview before the run: its answer, the rows it would mark, and the cells it wrote, always 0. */
  preview: { status: number; marked: number; cellsWritten: number };
  /** True when the Run lock record is clear after the run. */
  lockClear: boolean;
  /** The preview's progress lines, then the run's, as their events carried them. */
  lines: string[];
  report: MarkdownReport;
}

/**
 * Previews "Mark rows that need no receipt" in the app, then starts it, reading each one's events to the end,
 * on the program with the test copy's tool spreadsheet step 2 set up. Step 8 has already marked the rows, so
 * the preview would mark none and the run marks none: a second run after a first changes nothing.
 * Afterwards the lock is clear.
 */
export async function driveAppRun(
  withTool: Program & { testToolSpreadsheetId: string },
  ports: Ports,
  financeSheet: Pick<FakeSheets, "writes">,
  opts: { today: string; log: (line: string) => void },
): Promise<AppRunSeam> {
  const toolId = withTool.testToolSpreadsheetId;
  const tool = (id: string): SpreadsheetTarget => ({ id, isProduction: false, label: `test tool spreadsheet ${id}` });

  const app = sandboxApp(withTool, ports, opts.log);
  const launch = await app.request(`/?token=${TOKEN}`, { headers: { host: HOST } });
  const cookie = (launch.headers.get("set-cookie") ?? "").split(";")[0]!;
  const get = (path: string) => app.request(path, { headers: { host: HOST, cookie } });
  const lockState = async (): Promise<string> => ((await (await get("/api/lock")).json()) as LockView).state;

  /** Starts the run, or its preview, and reads its events to the end. */
  const runToEnd = async (body: { kind: "mark-no-receipt"; preview?: true }) => {
    const started = await app.request("/api/runs", {
      method: "POST",
      headers: { host: HOST, cookie, origin: `http://${HOST}`, "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    if (started.status !== 202) throw new Error(`POST /api/runs answered ${started.status}: ${await started.text()}`);
    const { runId } = (await started.json()) as { runId: string };
    const events = readEvents(await (await get(`/api/runs/${runId}/events`)).text());
    const done = events.find((e) => e.type === "done");
    if (!done) throw new Error("The app's run ended without a done event");
    return { status: started.status, events, done };
  };

  const before = await lockState();
  const cellsBeforePreview = cellsWritten(financeSheet);
  const previewed = await runToEnd({ kind: "mark-no-receipt", preview: true });
  const preview = {
    status: previewed.status,
    marked: previewed.done.counts.marked ?? 0,
    cellsWritten: cellsWritten(financeSheet) - cellsBeforePreview,
  };
  const previewSteps = previewed.events.filter((e) => e.type === "step").length;
  const previewLines = previewed.events.flatMap((e) => (e.type === "line" ? [e.text] : []));

  const cellsBefore = cellsWritten(financeSheet);
  const started = await runToEnd({ kind: "mark-no-receipt" });
  const { events, done } = started;
  const steps = events.filter((e) => e.type === "step").length;
  const lines = events.flatMap((e) => (e.type === "line" ? [e.text] : []));
  const after = await lockState();
  const record = await readLockRecord(await ports.openSheets(tool(toolId)));
  const lockClear = record !== null && record.run === "";
  const marked = done.counts.marked ?? 0;

  const report = new MarkdownReport()
    .heading(1, "Sandbox: a run in the app")
    .paragraph(
      `${opts.today}. The app, on the run's fake ports and the tool spreadsheet step 2 set up, previewed "Mark rows that need no receipt", then started it, and read each one's events to the end (Seam 1). Step 8 had already marked the rows, so the preview would mark none and a second run marks none.`,
    )
    .heading(2, "What happened")
    .table(
      ["What", "Result"],
      [
        ["GET /api/lock before the run", before],
        ["POST /api/runs with preview (Mark rows that need no receipt)", preview.status],
        ["Preview events", `${previewSteps} steps, ${previewed.done.outcome}, would mark ${preview.marked}`],
        ["Cells the preview wrote to the sheet", preview.cellsWritten],
        ["POST /api/runs (Mark rows that need no receipt)", started.status],
        ["Events", `${steps} steps, ${done.outcome}`],
        ["GET /api/lock after the run", after],
        ["The Run lock record after the run", lockClear ? "clear" : "held"],
        ["Cells the run wrote to the sheet", cellsWritten(financeSheet) - cellsBefore],
      ],
    )
    .heading(2, "The preview's lines")
    .bullets(previewLines)
    .heading(2, "The run's lines")
    .bullets(lines);
  return {
    status: started.status,
    steps,
    outcome: done.outcome,
    marked,
    preview,
    lockClear,
    lines: [...previewLines, ...lines],
    report,
  };
}

function cellsWritten(sheet: Pick<FakeSheets, "writes">): number {
  return sheet.writes.reduce((n, w) => n + w.writes.length, 0);
}

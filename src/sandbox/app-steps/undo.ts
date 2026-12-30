// Part of step 12: the admin undoes the last run, and one filing, in the app.

import type { UndoDone, UndoPreview } from "../../app/api";
import { LOG_TAB, logName } from "../../shared/log/format";
import { groupLog, type LogChange, parseLog } from "../../shared/log/read";
import type { Program } from "../../shared/program";
import { MarkdownReport } from "../../shared/report";
import { saysNotNeeded } from "../../shared/sheet-cells";
import { parseMonthTab } from "../../shared/tabs";
import type { FakePorts } from "../fakes/ports";
import { cell, type FakeSheets } from "../fakes/sheets";
import { copyOf, HOST, readEvents, sandboxApp, TOKEN } from "./app";

export interface AppUndoSeam {
  /** What was done, and what came of it. */
  steps: { did: string; result: string }[];
  /** True when every part came out as it should. */
  ok: boolean;
  report: MarkdownReport;
}

/** How many marked rows are cleared, for the app's run to mark again and undo to take back. */
const ROWS = 4;

/**
 * On a copy of the demo as step 12 finds it, so nothing here shows in a later step or a scene. Some rows' marks are
 * cleared by hand and the app's run marks them again; one of them is then edited by hand, and Undo Last Run is confirmed.
 * Every cell is back but the edited one. A second undo has nothing to do. Then one filing of step 8 is undone: its chip
 * goes, and its scan is back in the inbox.
 */
export async function driveAppUndo(
  withTool: Program & { testToolSpreadsheetId: string },
  from: FakePorts,
  finance: { id: string; toolFolder: string },
  opts: { today: string; log: (line: string) => void },
): Promise<AppUndoSeam> {
  const ports = copyOf(withTool, from);
  const sheet = ports.sheet(finance.id);
  const app = sandboxApp(withTool, ports, opts.log);
  const launch = await app.request(`/?token=${TOKEN}`, { headers: { host: HOST } });
  const cookie = (launch.headers.get("set-cookie") ?? "").split(";")[0]!;
  const get = async <T>(path: string): Promise<T> =>
    (await (await app.request(path, { headers: { host: HOST, cookie } })).json()) as T;
  const post = (path: string, body: object) =>
    app.request(path, {
      method: "POST",
      headers: { host: HOST, cookie, origin: `http://${HOST}`, "content-type": "application/json" },
      body: JSON.stringify(body),
    });
  /** Starts a run and reads it to its end: its outcome, and its counts. */
  const runToEnd = async (path: string, body: object): Promise<string> => {
    const started = await post(path, body);
    if (started.status !== 202) return `refused (${started.status})`;
    const { runId } = (await started.json()) as { runId: string };
    const res = await app.request(`/api/runs/${runId}/events`, { headers: { host: HOST, cookie } });
    const done = readEvents(await res.text()).find((e) => e.type === "done");
    if (done?.type !== "done") return "no done event";
    const counts = Object.entries(done.counts).filter(([, n]) => n > 0);
    return [done.outcome, ...counts.map(([what, n]) => `${n} ${what}`)].join(", ");
  };

  const steps: AppUndoSeam["steps"] = [];
  let ok = true;
  const told = (did: string, result: string, good: boolean): void => {
    steps.push({ did, result });
    ok &&= good;
  };

  const cleared = clearMarks(sheet);
  const before = textOf(sheet);
  const marked = await runToEnd("/api/runs", { kind: "mark-no-receipt" });
  told("Mark rows that need no receipt", marked, marked === `finished, ${cleared.length} marked`);

  const edited = cleared[0]!;
  sheet.tab(edited.tab).grid[edited.row]![edited.col] = cell("by hand");
  const preview = await get<UndoPreview>("/api/undo/last-run");
  told(
    "Preview Undo Last Run, with one cell edited by hand",
    `${preview.confirm}; kept ${preview.kept.length}: ${preview.kept[0]?.because}`,
    preview.undo.length === cleared.length - 1 && preview.kept.length === 1,
  );
  const undone = await runToEnd("/api/undo/last-run", { digest: preview.digest });
  told("Confirm it", undone, undone === `finished, ${cleared.length - 1} undone, 1 kept`);

  const others = (lines: ReturnType<typeof textOf>) =>
    JSON.stringify(lines.filter((line) => !isOnEdited(line, edited)));
  const after = others(textOf(sheet));
  const same = after === others(before) && sheet.cellAt(edited.tab, edited.row, edited.col).text === "by hand";
  told(
    "Compare every cell with what it was before the run",
    same ? "the same, but for the edited row" : "DIFFERENT",
    same,
  );

  const again = await get<UndoPreview>("/api/undo/last-run");
  const refused = (await post("/api/undo/last-run", { digest: again.digest })).status;
  const still = others(textOf(sheet)) === after;
  told(
    "Undo Last Run a second time",
    `${again.nothing} Refused (${refused}); the sheet ${still ? "didn't change" : "CHANGED"}`,
    again.confirm === null && refused === 422 && still,
  );

  const filing = await firstFiling(ports, finance.toolFolder, ports.now().getFullYear());
  const path = `/api/undo/changes/${filing.id}`;
  const one = await get<UndoPreview>(path);
  const answer = await post(path, { digest: one.digest });
  const done = (await answer.json()) as UndoDone;
  const back = filing.targets.every(
    (t) => t.kind !== "file" || inFolder(ports, t.id, /\[([^[\]]+)\]$/.exec(t.first.from)?.[1]),
  );
  told(
    "Undo one filing of step 8",
    `${answer.status}, ${done.summary}; its scan ${back ? "is back in the inbox" : "ISN'T back"}`,
    answer.status === 200 && done.missed.length === 0 && back,
  );

  const report = new MarkdownReport()
    .heading(1, "Sandbox: undo in the app")
    .paragraph(
      `${opts.today}. The app, on a copy of the demo as it is after step 12's clicks, so the rest of the cycle doesn't see it (Seam 1). ${ROWS} marked rows were cleared by hand first, for a run to mark again.`,
    )
    .table(
      ["What", "Result"],
      steps.map((s) => [s.did, s.result]),
    )
    .paragraph(`Undone as it should be: ${ok ? "yes" : "NO"}.`);
  return { steps, ok, report };
}

interface At {
  tab: string;
  row: number;
  col: number;
}
const at = ({ tab, row, col }: At): string => `${tab} ${row} ${col}`;

/** Every cell with something in it, on every tab. */
function textOf(sheet: FakeSheets): { at: string; shows: string }[] {
  return sheet.tabs.flatMap((t) =>
    t.grid.flatMap((r, row) =>
      r.flatMap((c, col) => {
        const shows = [c.text, ...c.chipUris, ...c.links].join("|");
        return shows === "" ? [] : [{ at: at({ tab: t.title, row, col }), shows }];
      }),
    ),
  );
}

/** Clears the Receipt mark and the note beside it on the first marked rows, as a person would; gives the Receipt cells. */
function clearMarks(sheet: FakeSheets): At[] {
  const cleared: At[] = [];
  for (const { title, grid } of sheet.tabs.filter((t) => parseMonthTab(t.title))) {
    const header = grid.findIndex((r) => r.some((c) => c.text === "Receipt"));
    const [receipt, details] = ["Receipt", "Details"].map((name) => grid[header]!.findIndex((c) => c.text === name));
    for (let row = header + 1; row < grid.length && cleared.length < ROWS; row++) {
      if (!saysNotNeeded(grid[row]![receipt!]?.text ?? "")) continue;
      grid[row]![receipt!] = cell("");
      grid[row]![details!] = cell("");
      cleared.push({ tab: title, row, col: receipt! });
    }
  }
  return cleared;
}

/** The edited cell, or the note the run wrote beside it: that row's change is kept whole, so the note stays too. */
function isOnEdited(line: { at: string }, { tab, row, col }: At): boolean {
  return [col - 1, col].some((c) => line.at === at({ tab, row, col: c }));
}

/** The first change in the log that filed a receipt: a chip on a bank line, and a file moved. */
async function firstFiling(ports: FakePorts, toolFolder: string, year: number): Promise<LogChange> {
  const id = await ports.drive.findSpreadsheet(toolFolder, logName(year));
  const rows = id === null ? [] : await ports.sheet(id).readCells(LOG_TAB);
  const { changes } = groupLog(
    parseLog(
      rows.slice(1).map((r) => r.map((c) => c.text)),
      year,
    ),
  );
  const filing = [...changes.values()].find(
    (c) =>
      c.undoneBy.length === 0 &&
      c.targets.some((t) => t.kind === "cell" && t.newest.newExact.startsWith("chip:")) &&
      c.targets.some((t) => t.kind === "file" && t.newest.kind === "file moved") &&
      c.targets.every((t) => t.kind !== "file" || t.newest.kind === "file moved"),
  );
  if (filing === undefined) throw new Error("The demo's log has no filing to undo");
  return filing;
}

function inFolder(ports: FakePorts, fileId: string, folderId: string | undefined): boolean {
  return ports.drive.files.find((f) => f.id === fileId)?.folderId === folderId;
}

// Step 11: the months screen's data with the needs-attention list and each month's bank lines, and the refusals of a request without the token or for another Host.

import type { ItemView, LineReceipt, MonthLine, MonthsView } from "../../app/api";
import type { Ports } from "../../shared/ports";
import type { Program } from "../../shared/program";
import { MarkdownReport } from "../../shared/report";
import { HOST, sandboxApp, TOKEN } from "./app";

export interface AppSeamRun {
  view: MonthsView;
  /** GET /api/months's status with the launch cookie. */
  status: number;
  /** done + waiting + needs you = bank lines, for every month and the year. */
  tilesAddUp: boolean;
  /** The needs-attention list counts the bank lines the tiles do. */
  listMatches: boolean;
  /** Each month has the bank lines its counts have, state by state. */
  linesMatch: boolean;
  report: MarkdownReport;
}

/** Whether every month's counts, and the year's tiles, add up: done + waiting + needs you = bank lines. */
export function tilesAddUp(view: MonthsView): boolean {
  const blocks = [...(view.year ? [view.year] : []), ...view.months];
  return blocks.every((b) => b.done + b.waiting + b.needsYou === b.bankLines);
}

/** Whether each month's open items on bank lines number its tiles' Waiting and Needs You: one status makes both. */
export function listMatchesTiles(view: MonthsView): boolean {
  return view.months.every((m) => {
    const on = view.items.open.filter((i) => i.line !== null && i.month?.key === m.key);
    const waiting = on.filter((i) => i.state === "waiting").length;
    return waiting === m.waiting && on.length - waiting === m.needsYou;
  });
}

/** Whether each month's bank lines number its counts, state by state. */
export function linesMatchMonths(view: MonthsView): boolean {
  return view.months.every((m) => {
    const inState = (state: string) => m.lines.filter((l) => l.state === state).length;
    return (
      m.lines.length === m.bankLines &&
      inState("done") === m.done &&
      inState("waiting") === m.waiting &&
      inState("needs-you") === m.needsYou
    );
  });
}

/** How many open items each kind has in each state, in the kinds' order. */
function byKind(items: readonly ItemView[]): [string, number, number][] {
  const kinds = new Map<string, [number, number]>();
  for (const item of [...items].sort((a, b) => (a.kind ?? Infinity) - (b.kind ?? Infinity))) {
    const counts = kinds.get(item.kindName || item.what) ?? [0, 0];
    counts[item.state === "waiting" ? 1 : 0]++;
    kinds.set(item.kindName || item.what, counts);
  }
  return [...kinds].map(([kind, [needsYou, waiting]]) => [kind, needsYou, waiting]);
}

/** Opens the app as the launcher does, reads the months screen's data, and checks the refusals. */
export async function driveApp(
  program: Program,
  ports: Ports,
  opts: { today: string; log: (line: string) => void },
): Promise<AppSeamRun> {
  const app = sandboxApp(program, ports, opts.log);
  const send = (path: string, headers: Record<string, string>) => app.request(path, { headers });

  const launch = await send(`/?token=${TOKEN}`, { host: HOST });
  const cookie = (launch.headers.get("set-cookie") ?? "").split(";")[0]!;
  const months = await send("/api/months", { host: HOST, cookie });
  if (months.status !== 200) throw new Error(`GET /api/months answered ${months.status}: ${await months.text()}`);
  const view = (await months.json()) as MonthsView;
  const noToken = await send("/api/months", { host: HOST });
  const otherHost = await send("/api/months", { host: "books.attacker.example", cookie });

  const addsUp = tilesAddUp(view);
  const matches = listMatchesTiles(view);
  const linesMatch = linesMatchMonths(view);
  const receipts = (of: MonthLine, kind: LineReceipt["kind"]) => of.lines.filter((l) => l.receipt.kind === kind).length;
  const year = view.year;
  const report = new MarkdownReport()
    .heading(1, "Sandbox: the app's months screen")
    .paragraph(
      `${opts.today}. The local app's server on the run's fake ports, sent requests in-process (Seam 1). The months screen shows what GET /api/months answers: the ${view.sheet}, read on ${view.readOn}.`,
    )
    .heading(2, "Requests")
    .table(
      ["Request", "Status"],
      [
        ["The launch link", launch.status],
        ["GET /api/months with the cookie", months.status],
        ["GET /api/months without the token", noToken.status],
        ["GET /api/months for another Host", otherHost.status],
      ],
    )
    .heading(2, "Tiles")
    .table(
      ["Tile", year?.scope ?? "No month tabs", "Note"],
      year
        ? [
            ["Bank lines", year.bankLines, year.bankLinesNote],
            ["Done", year.done, year.doneNote],
            ["Waiting", year.waiting, year.waitingNote],
            ["Needs you", year.needsYou, year.needsYouNote],
            ["Missing receipts", year.missingAmount, year.missingNote],
          ]
        : [],
    )
    .paragraph(
      `Tiles add up: ${addsUp ? "yes" : "NO"}. Done + waiting + needs you = bank lines, for each month and the year.`,
    )
    .heading(2, "Months")
    .table(
      ["Month", "State", "Bank lines", "Done", "Waiting", "Needs you", "Missing", "Notes"],
      view.months.map((m) => [
        m.name,
        m.stateLabel,
        m.bankLines,
        m.done,
        m.waiting,
        m.needsYou,
        m.missingAmount,
        m.notes.join(" "),
      ]),
    )
    .heading(2, "Each month's bank lines")
    .table(
      ["Month", "Bank lines", "Drive file", "Not a Drive file", "N/A", "No receipt"],
      view.months.map((l) => [
        l.name,
        l.lines.length,
        receipts(l, "file"),
        receipts(l, "other"),
        receipts(l, "not-needed"),
        receipts(l, "none"),
      ]),
    )
    .paragraph(`Each month's lines add up to its counts, state by state: ${linesMatch ? "yes" : "NO"}.`)
    .heading(2, "Needs attention")
    .table(["Kind", "Needs you", "Waiting"], byKind(view.items.open))
    .paragraph(`The list and the tiles count the same bank lines: ${matches ? "yes" : "NO"}.`);
  for (const note of [view.items.noMonth, view.items.missing]) if (note !== null) report.paragraph(note);
  return { view, status: months.status, tilesAddUp: addsUp, listMatches: matches, linesMatch, report };
}

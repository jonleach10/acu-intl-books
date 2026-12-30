// Part of step 12: the admin sets a bank line's Category, changes it, and undoes both.

import type { LineDetail, LineSaved, LogRunView, LogView, MonthsView, UndoPreview } from "../../app/api";
import type { Program } from "../../shared/program";
import { MarkdownReport } from "../../shared/report";
import type { FakePorts } from "../fakes/ports";
import { copyOf, HOST, sandboxApp, TOKEN } from "./app";

export interface AppLinesSeam {
  /** What the admin did, the answer, and what the line then showed. */
  steps: { did: string; status: number; shows: string }[];
  /** True when every step came out as it should. */
  ok: boolean;
  report: MarkdownReport;
}

/**
 * On a copy of the demo, so nothing here shows in a later step or a scene: the first bank line with no Category gets one,
 * then another, and the two changes are undone, the newest first. All of it goes through the app.
 */
export async function driveAppLines(
  withTool: Program,
  from: FakePorts,
  opts: { today: string; log: (line: string) => void },
): Promise<AppLinesSeam> {
  const ports = copyOf(withTool, from);
  const app = sandboxApp(withTool, ports, opts.log);
  const launch = await app.request(`/?token=${TOKEN}`, { headers: { host: HOST } });
  const cookie = (launch.headers.get("set-cookie") ?? "").split(";")[0]!;
  const get = async <T>(path: string): Promise<T> => {
    const res = await app.request(path, { headers: { host: HOST, cookie } });
    if (res.status !== 200) throw new Error(`GET ${path} answered ${res.status}: ${await res.text()}`);
    return (await res.json()) as T;
  };
  const post = async (path: string, body: unknown): Promise<Response> =>
    app.request(path, {
      method: "POST",
      headers: { host: HOST, cookie, origin: `http://${HOST}`, "content-type": "application/json" },
      body: JSON.stringify(body),
    });

  const openItems = async () => (await get<MonthsView>("/api/months")).items.open;
  const key = (await openItems()).find((i) => i.line?.noCategory && i.line.key !== null)?.line?.key;
  if (!key) throw new Error("The demo has no bank line without a Category");
  const read = () => get<LineDetail>(`/api/lines/${encodeURIComponent(key)}`);
  const [first, second] = (await read()).choices?.category.choices ?? [];
  if (first === undefined || second === undefined) throw new Error("The demo needs two Categories to choose from");

  const steps: AppLinesSeam["steps"] = [];
  let ok = true;
  const step = async (did: string, click: () => Promise<number>, category: string): Promise<void> => {
    const status = await click();
    const holds = (await read()).line.category;
    const isOpen = (await openItems()).some((i) => i.line?.key === key && i.line.noCategory);
    steps.push({ did, status, shows: `${holds === "" ? "no Category" : holds}, ${isOpen ? "open" : "not open"}` });
    ok &&= status === 200 && holds === category && isOpen === (category === "");
  };
  const set = (category: string) => async (): Promise<number> => {
    const res = await post(`/api/lines/${encodeURIComponent(key)}/category`, { category, seen: (await read()).seen });
    const { missed } = (await res.json()) as Partial<LineSaved>;
    if (missed !== undefined) throw new Error(`Setting the Category left something undone: ${missed}`);
    return res.status;
  };
  /** The log's newest change. */
  const newest = async (): Promise<string> => {
    const log = await get<LogView>("/api/log");
    if (log.state !== "ready") throw new Error("The demo's log can't be read");
    const [line] = (await get<LogRunView>(`/api/log/runs/${log.entries[0]!.id}`)).lines;
    if (line?.kind !== "change") throw new Error("The click isn't one change in the log");
    return line.id;
  };
  const undo = (change: string) => async (): Promise<number> => {
    const path = `/api/undo/changes/${change}`;
    const { digest } = await get<UndoPreview>(path);
    return (await post(path, { digest })).status;
  };

  await step(`Set the Category to ${first}`, set(first), first);
  const setting = await newest();
  await step(`Change it to ${second}`, set(second), second);
  const changing = await newest();
  await step("Undo the change", undo(changing), first);
  await step("Undo setting it", undo(setting), "");

  const report = new MarkdownReport()
    .heading(1, "Sandbox: a bank line's Category in the app")
    .paragraph(
      `${opts.today}. Through the app, on a copy of the demo as it is after step 12's clicks, so the rest of the cycle doesn't see it (Seam 1). The line is the first with no Category.`,
    )
    .table(
      ["What the admin did", "Answer", "The line then"],
      steps.map((s) => [s.did, s.status, s.shows]),
    )
    .paragraph(`Set, changed and undone as it should be: ${ok ? "yes" : "NO"}.`);
  return { steps, ok, report };
}

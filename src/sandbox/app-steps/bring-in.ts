// Part of step 12: the app's run that brings in receipts.

import { ITEMS_TAB, stateOf } from "../../shared/items/line";
import { ItemReader } from "../../shared/items/store";
import { LogStore } from "../../shared/log/store";
import type { Program } from "../../shared/program";
import { MarkdownReport } from "../../shared/report";
import { loadGmail } from "../demo-data/load";
import type { DemoGmail } from "../demo-data/types";
import { FakeMacText } from "../fakes/mac-text";
import type { FakePorts } from "../fakes/ports";
import { memoryScanDisk } from "../fakes/scan-disk";
import { checkCoverage, type Snapshot, snapshotSheet } from "../log-check";
import { HOST, readEvents, sandboxApp, TOKEN } from "./app";

export interface AppBringInSeam {
  /** What was done, and what came of it. */
  steps: { did: string; result: string }[];
  /** True when every part came out as it should. */
  ok: boolean;
  report: MarkdownReport;
}

/**
 * On a copy of the demo as it is before step 6, so its scans and emails are still new. The first run reads every PDF in the
 * inbox and puts each receipt on the needs-attention list once. The demo is a test copy, so the run only says what it would do
 * with the emails. It files nothing and moves nothing, and a second run finds nothing to do.
 */
export async function driveAppBringIn(
  withTool: Program,
  ports: FakePorts,
  demo: { gmail: DemoGmail; financeId: string; toolId: string; inboxId: string },
  opts: { today: string; log: (line: string) => void },
): Promise<AppBringInSeam> {
  loadGmail(ports.gmail, demo.gmail);
  const { drive, gmail } = ports;
  const [finance, tool] = [ports.sheet(demo.financeId), ports.sheet(demo.toolId)];
  const app = sandboxApp(withTool, ports, opts.log, {
    receiptsOnThisMac: { mac: new FakeMacText(), disk: memoryScanDisk(ports.disk) },
  });
  const launch = await app.request(`/?token=${TOKEN}`, { headers: { host: HOST } });
  const headers = {
    host: HOST,
    origin: `http://${HOST}`,
    cookie: (launch.headers.get("set-cookie") ?? "").split(";")[0]!,
    "content-type": "application/json",
  };

  const logs = new LogStore({ drive, openSpreadsheet: async (id) => ports.sheet(id) }, demo.toolId);
  const logRows = async () => (await (await logs.find(ports.now().getUTCFullYear()))?.read()) ?? [];
  /** The finance sheet, and where every file lies: what the run must not change. */
  const elsewhere = async (): Promise<string> =>
    JSON.stringify([
      [...(await snapshotSheet(finance))],
      drive.files.filter((f) => !f.name.startsWith("Log ")).map((f) => [f.id, f.name, f.folderId, f.properties]),
      [...gmail.labels],
      gmail.modified,
    ]);
  /** The Run lock tab isn't logged, by design. */
  const list = async (): Promise<Snapshot> =>
    new Map([...(await snapshotSheet(tool))].filter(([title]) => title === ITEMS_TAB));

  const run = async () => {
    const before = { list: await list(), elsewhere: await elsewhere(), log: (await logRows()).length };
    const body = JSON.stringify({ kind: "bring-in-receipts" });
    const started = await app.request("/api/runs", { method: "POST", headers, body });
    if (started.status !== 202) throw new Error(`The run was refused: ${started.status} ${await started.text()}`);
    const { runId } = (await started.json()) as { runId: string };
    const events = readEvents(await (await app.request(`/api/runs/${runId}/events`, { headers })).text());
    const logged = (await logRows()).slice(before.log);
    const { changed, unlogged } = checkCoverage(before.list, await list(), logged, "Tool spreadsheet");
    const done = events.find((e) => e.type === "done");
    return {
      ended: done?.type === "done" ? `${done.outcome}: ${done.message ?? ""}` : "no end",
      isFinished: done?.type === "done" && done.outcome === "finished",
      said: events.flatMap((e) => (e.type === "line" ? [e.text] : [])),
      changed,
      isLogged: unlogged.length === 0,
      isElsewhereSame: (await elsewhere()) === before.elsewhere,
    };
  };

  const steps: AppBringInSeam["steps"] = [];
  let ok = true;
  const told = (did: string, result: string, good: boolean): void => {
    steps.push({ did, result });
    ok &&= good;
  };
  const yes = (is: boolean): string => (is ? "yes" : "NO");
  const unchanged = "Finance sheet, files and emails unchanged";

  const first = await run();
  told("Bring in the receipts", first.ended, first.isFinished);
  told(
    "What the run said",
    first.said.join(". "),
    first.said.some((line) => line.startsWith("Would bring in ")),
  );
  const inbox = drive.files.filter((f) => f.folderId === demo.inboxId && f.mimeType === "application/pdf");
  const items = (await new ItemReader(tool).read()).flatMap((l) =>
    l.known && stateOf(l) === "open" && l.key.subject.type === "file" ? [l.key.subject.fileId] : [],
  );
  // The demo has one file twice.
  const contentOf = new Map(inbox.map((f) => [f.id, f.md5Checksum]));
  const contents = new Set(contentOf.values());
  const isEachOnce =
    contents.size < inbox.length &&
    items.length === contents.size &&
    new Set(items.map((id) => contentOf.get(id))).size === contents.size;
  told(
    `Each of the ${contents.size} receipts in the ${inbox.length} PDFs of the inbox is on the list once`,
    yes(isEachOnce),
    isEachOnce,
  );
  told(unchanged, yes(first.isElsewhereSame), first.isElsewhereSame);
  told("Each cell it wrote on the list is in the log", yes(first.isLogged), first.isLogged && first.changed > 0);

  const second = await run();
  told("Bring them in again", second.ended, second.isFinished);
  told("Cells written on the list", String(second.changed), second.changed === 0);
  told(unchanged, yes(second.isElsewhereSame), second.isElsewhereSame);

  const report = new MarkdownReport()
    .heading(1, "Sandbox: bringing in receipts in the app")
    .paragraph(
      `${opts.today}. The app, on a copy of the demo as it is before step 6, so its scans and emails are still new and the rest of the cycle doesn't see it (Seam 1).`,
    )
    .table(
      ["What", "Result"],
      steps.map((s) => [s.did, s.result]),
    )
    .paragraph(`Brought in as it should be: ${yes(ok)}.`);
  return { steps, ok, report };
}

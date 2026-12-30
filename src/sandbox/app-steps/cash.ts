// The admin files two cash receipts on the Cash tab, and undoes one.

import type { CashFiled, CashPreview, MonthsView, ScanDetail, UndoPreview, WaitingReceipts } from "../../app/api";
import { CASH_TAB } from "../../shared/cash-book/layout";
import { receiptsInboxPath, resolveDriveTarget } from "../../shared/config";
import { ITEM_COLUMNS, ITEMS_TAB, lineTexts, newLine, rowOf } from "../../shared/items/line";
import { LOG_TAB, logName } from "../../shared/log/format";
import type { Program } from "../../shared/program";
import type { MacTextResult } from "../../shared/reading/mac-text";
import { MarkdownReport } from "../../shared/report";
import { localIso } from "../../shared/run-lock/record";
import { FakeMacText } from "../fakes/mac-text";
import type { FakePorts } from "../fakes/ports";
import { memoryScanDisk } from "../fakes/scan-disk";
import { cell } from "../fakes/sheets";
import { checkCoverage, snapshotSheet } from "../log-check";
import { copyOf, HOST, sandboxApp, TOKEN, WORK_FOLDER } from "./app";

export interface AppCashSeam {
  /** What the admin did, the answer, and what is so then. */
  steps: { did: string; status: number; shows: string }[];
  /** True when every step came out as it should, with a log row for every changed cell. */
  ok: boolean;
  report: MarkdownReport;
}

const MADE = [
  { vendor: "Beispiel Kiosk", date: "12.10.2026", total: "8,88" },
  { vendor: "Muster Blumen", date: "13.10.2026", total: "6,66" },
];

/** On a copy of the demo, so nothing here shows in a later step or a scene. */
export async function driveAppCash(
  withTool: Program & { testToolSpreadsheetId: string },
  from: FakePorts,
  finance: { id: string; toolFolder: string },
  opts: { today: string; log: (line: string) => void },
): Promise<AppCashSeam> {
  const ports = copyOf(withTool, from);
  const { drive } = ports;
  const says: Record<string, MacTextResult> = {};
  const onMac = { mac: new FakeMacText(says), disk: memoryScanDisk(ports.disk) };
  const app = sandboxApp(withTool, ports, opts.log, { receiptsOnThisMac: onMac });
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

  const inbox = drive.addPath(receiptsInboxPath(withTool, resolveDriveTarget(withTool, {}), ports.now().getFullYear()));
  const items = ports.sheet(withTool.testToolSpreadsheetId).tab(ITEMS_TAB).grid;
  const [first, second] = MADE.map(({ vendor, date, total }, i) => {
    const { id } = drive.putFile(inbox, `Cash receipt ${i + 1}.pdf`, Buffer.from(`%PDF-1.7 paid in cash ${i + 1}`));
    says[`${WORK_FOLDER}/receipts/${id}.pdf`] = { ok: true, pages: [`${vendor}\n${date}\nSumme ${total} EUR\nBar`] };
    const key = { kind: 2, subject: { type: "file" as const, fileId: id }, fingerprint: null };
    const words = { month: null, what: `${vendor}, ${date}`, where: "Receipts inbox" };
    const holds = { as: "choice" as const, lines: [], why: "cash" as const };
    const item = newLine({ key, ...words, waitFrom: null, holds }, localIso(ports.now(), 0));
    items.push(rowOf(lineTexts(item), ITEM_COLUMNS).map((t) => cell(t)));
    return { id, body: { vendor, date, total: `€${total.replace(",", ".")}`, whatFor: "", category: null } };
  }) as [Made, Made];

  const logRows = async (): Promise<string[][]> => {
    const id = await drive.findSpreadsheet(finance.toolFolder, logName(ports.now().getFullYear()));
    const grid = id === null ? [] : await ports.sheet(id).readCells(LOG_TAB);
    return grid.slice(1).map((r) => r.map((c) => c.text));
  };
  /** The finance sheet's tabs by the names the log has: the Cash tab's with its year. */
  const snapshot = async () => {
    const tabs = await snapshotSheet(ports.sheet(finance.id));
    const year = ports.now().getFullYear();
    return new Map([...tabs].map(([title, cells]) => [title === CASH_TAB ? `${title} ${year}` : title, cells]));
  };
  const cashLines = (): number =>
    ports
      .sheet(finance.id)
      .tab(CASH_TAB)
      .grid.filter((r) => r.some((c) => c.text !== "")).length;
  const unaccounted = async (): Promise<string> =>
    (await get<MonthsView>("/api/months")).items.open.find((i) => i.cash !== null)?.says[0] ?? "All cash accounted for";
  const steps: AppCashSeam["steps"] = [];
  let ok = true;
  /** `click` gives its status, and the change to undo. */
  const step = async (
    did: string,
    receipt: Made,
    click: () => Promise<{ status: number; change: string | null }>,
    state: ScanDetail["state"],
  ): Promise<string | null> => {
    const [before, lines, logged] = [await snapshot(), cashLines(), (await logRows()).length];
    const { status, change } = await click();
    const covers = checkCoverage(before, await snapshot(), (await logRows()).slice(logged));
    const now = await get<ScanDetail>(`/api/scans/${receipt.id}`);
    const waits = (await get<WaitingReceipts>("/api/scans")).receipts.some((r) => r.scan === receipt.id);
    const added = cashLines() - lines;
    steps.push({
      did,
      status,
      shows: `${now.state}, ${waits ? "waits" : "doesn't wait"}; ${added > 0 ? "+" : ""}${added} Cash line; ${covers.changed} cells changed, ${covers.unlogged.length} without a log row. ${await unaccounted()}`,
    });
    const isRight = now.state === state && waits === (state === "open") && added === (state === "filed" ? 1 : -1);
    ok &&= status === 200 && isRight && covers.changed > 0 && covers.unlogged.length === 0;
    return change;
  };
  const file = (receipt: Made) => async () => {
    const at = `/api/scans/${receipt.id}/cash`;
    const { plan, why } = (await (await post(`${at}/preview`, receipt.body)).json()) as CashPreview;
    if (plan === null) throw new Error(`A made-up cash receipt can't be filed: ${why}`);
    const res = await post(`${at}/file`, { mark: plan.mark, place: 0 });
    return { status: res.status, change: ((await res.json()) as Partial<CashFiled>).change ?? null };
  };

  await step("File the first receipt", first, file(first), "filed");
  const after = await unaccounted();
  const change = await step("File the second receipt", second, file(second), "filed");
  const undo = async () => {
    const path = `/api/undo/changes/${change}`;
    const { digest } = await get<UndoPreview>(path);
    return { status: (await post(path, { digest })).status, change: null };
  };
  await step("Undo filing the second one", second, undo, "open");
  ok &&= (await unaccounted()) === after;

  const report = new MarkdownReport()
    .heading(1, "Sandbox: filing cash receipts in the app")
    .paragraph(
      `${opts.today}. Through the app, on a copy of the demo as it is after step 12's clicks, so the rest of the cycle doesn't see it (Seam 1). Two made-up receipts paid in cash, each on a new line of the Cash tab.`,
    )
    .table(
      ["What the admin did", "Answer", "The receipt then, and the finance sheet"],
      steps.map((s) => [s.did, s.status, s.shows]),
    )
    .paragraph(`Filed and undone as it should be, and all of it logged: ${ok ? "yes" : "NO"}.`);
  return { steps, ok, report };
}

interface Made {
  id: string;
  body: { vendor: string; date: string; total: string; whatFor: string; category: null };
}

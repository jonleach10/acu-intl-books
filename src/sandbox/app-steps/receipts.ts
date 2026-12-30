// Step 12's last part: the admin files two receipts on their bank lines, and undoes one.

import type { LineOffer, MonthsView, ReceiptFiled, ScanDetail, UndoPreview, WaitingReceipts } from "../../app/api";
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

export interface AppReceiptsSeam {
  /** What the admin did, the answer, and what is so then. */
  steps: { did: string; status: number; shows: string }[];
  /** True when every step came out as it should, with a log row for every changed cell. */
  ok: boolean;
  report: MarkdownReport;
}

/**
 * On a copy of the demo, so nothing here shows in a later step or a scene. No run reads a receipt for the app yet, so two
 * made-up ones are put in the inbox with their items, for the first two bank lines that have none.
 */
export async function driveAppReceipts(
  withTool: Program & { testToolSpreadsheetId: string },
  from: FakePorts,
  finance: { id: string; toolFolder: string },
  opts: { today: string; log: (line: string) => void },
): Promise<AppReceiptsSeam> {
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

  const { open } = (await get<MonthsView>("/api/months")).items;
  const lines = open.flatMap(({ line }) =>
    line?.missingReceipt && line.key !== null && !line.amount.startsWith("+") ? [{ ...line, key: line.key }] : [],
  );
  if (lines.length < 2) throw new Error("The demo needs two bank lines with no receipt");
  const year = ports.now().getFullYear();
  const inbox = drive.addPath(receiptsInboxPath(withTool, resolveDriveTarget(withTool, {}), year));
  const items = ports.sheet(withTool.testToolSpreadsheetId).tab(ITEMS_TAB).grid;
  const receipts = lines.slice(0, 2).map(({ vendor, date, amount, key: line }, i) => {
    const { id } = drive.putFile(inbox, `Made-up receipt ${i + 1}.pdf`, Buffer.from(`%PDF-1.7 made up ${i + 1}`));
    const text = [vendor, date, `Summe ${amount}`, "Kartenzahlung"].join("\n");
    says[`${WORK_FOLDER}/receipts/${id}.pdf`] = { ok: true, pages: [text] };
    const key = { kind: 3, subject: { type: "file" as const, fileId: id }, fingerprint: null };
    const words = { month: null, what: `${vendor}, ${date}, ${amount}`, where: "Receipts inbox" };
    const item = newLine({ key, ...words, waitFrom: null, holds: null }, localIso(ports.now(), 0));
    items.push(rowOf(lineTexts(item), ITEM_COLUMNS).map((t) => cell(t)));
    return { id, line };
  });

  const logRows = async (): Promise<string[][]> => {
    const id = await drive.findSpreadsheet(finance.toolFolder, logName(ports.now().getFullYear()));
    const grid = id === null ? [] : await ports.sheet(id).readCells(LOG_TAB);
    return grid.slice(1).map((r) => r.map((c) => c.text));
  };
  const steps: AppReceiptsSeam["steps"] = [];
  let ok = true;
  /** `click` gives its status, and the change to undo. */
  const step = async (
    did: string,
    receipt: string,
    click: () => Promise<{ status: number; change: string | null }>,
    state: ScanDetail["state"],
    /** Setting one aside writes in no finance sheet. */
    writesCells = true,
  ): Promise<string | null> => {
    const before = await snapshotSheet(ports.sheet(finance.id));
    const logged = (await logRows()).length;
    const { status, change } = await click();
    const covers = checkCoverage(before, await snapshotSheet(ports.sheet(finance.id)), (await logRows()).slice(logged));
    const now = await get<ScanDetail>(`/api/scans/${receipt}`);
    const waits = (await get<WaitingReceipts>("/api/scans")).receipts.some((r) => r.scan === receipt);
    steps.push({
      did,
      status,
      shows: `${now.state}, ${waits ? "waits" : "doesn't wait"}; ${covers.changed} cells changed, ${covers.unlogged.length} without a log row`,
    });
    const isRight = now.state === state && waits === (state === "open");
    ok &&= status === 200 && isRight && covers.changed > 0 === writesCells && covers.unlogged.length === 0;
    return change;
  };
  // The admin names the line, as after a search: whether it is suggested depends on the seed.
  const file = (receipt: string, key: string) => async () => {
    const at = `/api/scans/${receipt}/offer?year=${year}&key=${encodeURIComponent(key)}`;
    const { offer, why } = await get<LineOffer>(at);
    if (offer === null) throw new Error(`A made-up receipt can't be filed: ${why}`);
    const res = await post(`/api/scans/${receipt}/file`, { line: { year, key }, mark: offer.mark });
    return { status: res.status, change: ((await res.json()) as Partial<ReceiptFiled>).change ?? null };
  };

  const [first, second] = receipts as [(typeof receipts)[number], (typeof receipts)[number]];
  await step("File the first receipt", first.id, file(first.id, first.line), "filed");
  const change = await step("File the second receipt", second.id, file(second.id, second.line), "filed");
  const undo = (of: string | null) => async () => {
    const path = `/api/undo/changes/${of}`;
    const { digest } = await get<UndoPreview>(path);
    return { status: (await post(path, { digest })).status, change: null };
  };
  await step("Undo filing the second one", second.id, undo(change), "open");
  const { aside } = await get<ScanDetail>(`/api/scans/${second.id}`);
  if (aside === null) throw new Error("A made-up receipt can't be set aside");
  const setAside = async () => {
    const res = await post(`/api/scans/${second.id}/set-aside`, { reason: "not-a-receipt", mark: aside.mark });
    return { status: res.status, change: ((await res.json()) as Partial<ReceiptFiled>).change ?? null };
  };
  const it = await step("Set the second one aside", second.id, setAside, "set-aside", false);
  await step("Undo setting it aside", second.id, undo(it), "open", false);

  const report = new MarkdownReport()
    .heading(1, "Sandbox: filing receipts in the app")
    .paragraph(
      `${opts.today}. Through the app, on a copy of the demo as it is after step 12's clicks, so the rest of the cycle doesn't see it (Seam 1). Two made-up receipts, for the first two bank lines that have none.`,
    )
    .table(
      ["What the admin did", "Answer", "The receipt then, and the finance sheet"],
      steps.map((s) => [s.did, s.status, s.shows]),
    )
    .paragraph(`Filed, set aside and undone as it should be, and all of it logged: ${ok ? "yes" : "NO"}.`);
  return { steps, ok, report };
}

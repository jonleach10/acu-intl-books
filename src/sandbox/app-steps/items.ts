// Step 12's second half: the admin labels, dismisses and reopens needs-attention items in the app.

import type { ItemDetail, MonthsView } from "../../app/api";
import type { Program } from "../../shared/program";
import { fingerprintOf, itemIdOf } from "../../shared/items/key";
import { ITEM_COLUMNS, ITEMS_TAB, lineTexts, newLine, rowOf } from "../../shared/items/line";
import { MarkdownReport } from "../../shared/report";
import { localIso } from "../../shared/run-lock/record";
import type { FakePorts } from "../fakes/ports";
import { cell } from "../fakes/sheets";
import { HOST, sandboxApp, TOKEN } from "./app";

export interface AppItemsSeam {
  /** Each click: what the admin did, the answer, and what the item then showed. */
  clicks: { did: string; status: number; shows: string }[];
  /** True when every click was saved and the item then showed it. */
  ok: boolean;
  report: MarkdownReport;
}

/**
 * Labels a bank line that has no receipt, changes the label and takes it off. Then dismisses an item a run would add,
 * reopens it and dismisses it again. No run in the sandbox adds one yet, so its line is put on the tab first. Both are
 * left as a screen shows them today: the bank line with no label, the other item dismissed. `watch` goes around each
 * click.
 */
export async function driveAppItems(
  withTool: Program & { testToolSpreadsheetId: string },
  ports: FakePorts,
  opts: { today: string; log: (line: string) => void; watch: <T>(click: () => Promise<T>) => Promise<T> },
): Promise<AppItemsSeam> {
  const raised = newLine(
    {
      key: {
        kind: 12,
        subject: { type: "permission", fileId: "demo-shared-folder", permissionId: "demo-outsider" },
        fingerprint: fingerprintOf(["demo-outsider"]),
      },
      month: null,
      what: "Demo folder, open to someone outside the program",
      where: "Demo drive",
      waitFrom: null,
      holds: null,
    },
    localIso(ports.now(), 0),
  );
  const texts = lineTexts(raised);
  ports
    .sheet(withTool.testToolSpreadsheetId)
    .tab(ITEMS_TAB)
    .grid.push(rowOf(texts, ITEM_COLUMNS).map((text) => cell(text)));

  const app = sandboxApp(withTool, ports, opts.log);
  const launch = await app.request(`/?token=${TOKEN}`, { headers: { host: HOST } });
  const cookie = (launch.headers.get("set-cookie") ?? "").split(";")[0]!;
  const read = async <T>(path: string): Promise<T> => {
    const res = await app.request(path, { headers: { host: HOST, cookie } });
    if (res.status !== 200) throw new Error(`GET ${path} answered ${res.status}: ${await res.text()}`);
    return (await res.json()) as T;
  };

  const { items } = await read<MonthsView>("/api/months");
  const noReceipt = items.open.find((i) => i.id !== null && i.line !== null && i.label === "")?.id;
  if (!noReceipt) throw new Error("The demo has no open bank line to label");
  const sharing = itemIdOf(texts.Key);
  const [first, second] = (await read<ItemDetail>(`/api/items/${noReceipt}`)).labels;
  if (first === undefined || second === undefined) throw new Error("The demo's Settings need two labels");

  const clicks: AppItemsSeam["clicks"] = [];
  let ok = true;
  const click = async (did: string, path: string, body: object, expected: string): Promise<void> => {
    const at = `/api/items/${path.split("/")[0]}`;
    const { seen } = await read<ItemDetail>(at);
    const res = await opts.watch(async () =>
      app.request(`/api/items/${path}`, {
        method: "POST",
        headers: { host: HOST, cookie, origin: `http://${HOST}`, "content-type": "application/json" },
        body: JSON.stringify({ ...body, seen }),
      }),
    );
    const { item } = await read<ItemDetail>(at);
    const shows =
      item.state === "dismissed"
        ? `dismissed: ${item.because}`
        : item.state === "closed"
          ? "closed"
          : `open, ${named(item.label)}`;
    clicks.push({ did, status: res.status, shows });
    ok &&= res.status === 200 && shows === expected;
  };
  const because = "The admin shared it";
  await click("Label a bank line", `${noReceipt}/label`, { label: first }, `open, ${named(first)}`);
  await click("Change its label", `${noReceipt}/label`, { label: second }, `open, ${named(second)}`);
  await click("Take the label off", `${noReceipt}/label`, { label: "" }, `open, ${named("")}`);
  await click("Dismiss an item", `${sharing}/dismiss`, { because }, `dismissed: ${because}`);
  await click("Reopen it", `${sharing}/reopen`, {}, `open, ${named("")}`);
  await click("Dismiss it again", `${sharing}/dismiss`, { because }, `dismissed: ${because}`);

  const report = new MarkdownReport()
    .heading(1, "Sandbox: item actions in the app")
    .paragraph(
      `${opts.today}. The app, on the run's fake ports, did what the admin's clicks do to a needs-attention item (Seam 1): one bank line labelled, and one item dismissed and reopened. No run adds the second kind yet, so the sandbox put its line on the Needs attention tab first. Each click is one single action in the log.`,
    )
    .table(
      ["Click", "Answer", "The item then"],
      clicks.map((c) => [c.did, c.status, c.shows]),
    )
    .paragraph(`Every click saved and shown: ${ok ? "yes" : "NO"}.`);
  return { clicks, ok, report };
}

const named = (label: string): string => (label === "" ? "no label" : `label ${label}`);

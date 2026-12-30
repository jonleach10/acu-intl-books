// Part of step 12: the admin asks for Missing Receipt Forms on three bank lines, looks at one, files two and undoes one.

import { PDFDocument } from "pdf-lib";
import type { FormFiled, FormNotFiled, MonthsView, PreparedForms, UndoPreview } from "../../app/api";
import { parseBankLineKey } from "../../shared/items/key";
import type { Program } from "../../shared/program";
import { MarkdownReport } from "../../shared/report";
import { findHeader } from "../../shared/sheet-cells";
import type { FakePorts } from "../fakes/ports";
import { amountCell } from "../demo-data/sheet";
import { copyOf, HOST, sandboxApp, TOKEN } from "./app";

/** A made-up signature: a picture of one pixel. */
export const MADE_UP_SIGNATURE = Uint8Array.from(
  Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
    "base64",
  ),
);

/** The limit that the demo's Settings have. None is built in. */
export function limitOf({ formLimitCents }: Pick<Program, "formLimitCents">): number {
  if (formLimitCents === null) throw new Error("The demo needs a Missing Receipt Form limit setting");
  return formLimitCents;
}

/** Puts an empty page where the Blank form setting names its file. */
export async function putBlankForm(
  drive: FakePorts["drive"],
  { blankForm }: Pick<Program, "blankForm">,
): Promise<void> {
  if (!blankForm) throw new Error("The demo needs a Blank form setting");
  const blank = await PDFDocument.create();
  blank.addPage([612, 792]);
  const bytes = await blank.save();
  const file = drive.putFile(drive.addPath(["Demo forms"]), "Blank form.pdf", bytes);
  Object.assign(file, { id: blankForm });
  drive.bytes.set(blankForm, bytes);
}

export interface AppFormsSeam {
  /** What the admin asked for, the answer, and what it says. */
  steps: { did: string; status: number; says: string }[];
  /** True when every answer is as it should be, and only the clicks that file wrote anything. */
  ok: boolean;
  report: MarkdownReport;
}

/**
 * On a copy of the demo, so nothing here shows in a later step or a scene. The first three lines with no receipt: one is
 * of €14.00, one of a cent more than the limit, and one gets another amount in the sheet once the app has shown it.
 */
export async function driveAppForms(
  withTool: Program,
  from: FakePorts,
  financeId: string,
  opts: { today: string; log: (line: string) => void },
): Promise<AppFormsSeam> {
  const ports = copyOf(withTool, from);
  const { drive } = ports;
  await putBlankForm(drive, withTool);

  const app = sandboxApp(withTool, ports, opts.log, { signature: async () => MADE_UP_SIGNATURE });
  const launch = await app.request(`/?token=${TOKEN}`, { headers: { host: HOST } });
  const cookie = (launch.headers.get("set-cookie") ?? "").split(";")[0]!;
  const post = async (path: string, body: unknown): Promise<Response> =>
    app.request(path, {
      method: "POST",
      headers: { host: HOST, cookie, origin: `http://${HOST}`, "content-type": "application/json" },
      body: JSON.stringify(body),
    });
  const missing = async () => {
    const months = await app.request("/api/months", { headers: { host: HOST, cookie } });
    const { open } = ((await months.json()) as MonthsView).items;
    return open.flatMap(({ line }) =>
      line?.missingReceipt && line.key !== null && !line.amount.startsWith("+") ? [{ ...line, key: line.key }] : [],
    );
  };

  /** Writes an amount on a line, as somebody does in the sheet. */
  const setAmount = ({ key, date, vendor, amount }: Awaited<ReturnType<typeof missing>>[number], cents: number) => {
    const { grid } = ports.sheet(financeId).tab(parseBankLineKey(key)!.tab);
    const texts = grid.map((r) => r.map((c) => c.text));
    const { columns } = findHeader(texts, ["Date", "Vendor", "Amount"]);
    const row = texts.findIndex(
      (r) => r[columns.Date!] === date && r[columns.Vendor!] === vendor && r[columns.Amount!] === amount,
    );
    grid[row]![columns.Amount!] = amountCell(cents);
  };
  const picked = (await missing()).slice(0, 3);
  if (picked.length < 3) throw new Error("The demo needs three bank lines with no receipt");
  [1400, limitOf(withTool) + 1, 2000].forEach((cents, i) => setAmount(picked[i]!, cents));
  const shown = (await missing()).slice(0, 3);
  setAmount(shown[2]!, 2100);

  const everything = () =>
    JSON.stringify([ports.spreadsheets.ids().map((id) => ports.sheet(id).tabs), drive.files, drive.folders]);
  const before = everything();
  const lines = shown.map(({ key }) => ({ year: Number(parseBankLineKey(key)!.tab.slice(-4)), key }));
  const prepared = await post("/api/forms/prepare", { lines });
  const { forms } = (await prepared.json()) as PreparedForms;
  const [fine, over, changed] = forms;
  const typed = {
    items: "Bread rolls and cakes",
    purpose: "Breakfast for the craft morning",
    paidBy: "card",
    isPayment: true,
  };
  const preview = await post("/api/forms/preview", { line: lines[0], ...typed });
  const pdf = preview.status === 200 ? await PDFDocument.load(await preview.arrayBuffer()) : null;
  const wrote = everything() === before ? "nothing written" : "SOMETHING WRITTEN";

  const kinds = ["A payment of €14.00", "One a cent over the limit", "One whose amount changed since"];
  const steps: AppFormsSeam["steps"] = [
    ...kinds.map((did, i) => ({
      did,
      status: prepared.status,
      says: forms[i]!.card?.filesTo ?? forms[i]!.why ?? "",
    })),
    { did: "Preview the first", status: preview.status, says: `A PDF of ${pdf?.getPageCount() ?? 0} page; ${wrote}` },
  ];

  const filedForms = () => drive.files.filter((f) => f.name.includes("_MDR")).map((f) => drive.folderName(f.folderId));
  const [open, had] = [(await missing()).length, filedForms().length];
  /** What the sheet and Drive then hold, beside what they had: the forms filed, and the lines that wait no longer. */
  const now = async () => {
    const forms = filedForms().slice(had);
    const aside = forms.filter((folder) => folder.startsWith("Duplicates")).length;
    return { filed: forms.length - aside, aside, settled: open - (await missing()).length };
  };
  let filing = true;
  const step = async (
    did: string,
    send: () => Promise<Response>,
    want: Awaited<ReturnType<typeof now>>,
    code = 200,
  ) => {
    const res = await send();
    const { says, error, change } = (await res.json()) as Partial<FormFiled & FormNotFiled>;
    const got = await now();
    const holds = `${got.filed} filed, ${got.aside} in Duplicates, lines settled: ${got.settled}`;
    steps.push({ did, status: res.status, says: [says ?? error ?? "Undone.", holds].join(" ") });
    filing &&= res.status === code && JSON.stringify(got) === JSON.stringify(want);
    return change ?? "";
  };
  const approve =
    (line: object, mark: string, over: object = {}) =>
    () =>
      post("/api/forms/approve", { line, ...typed, ...over, mark });
  // No import record or export has these made-up amounts, so nothing says whether something was paid for.
  const mark = fine?.card?.mark ?? "";
  const none = { filed: 0, aside: 0, settled: 0 };
  const unsaid = approve(lines[0]!, mark, { isPayment: undefined });
  await step("Approve the first, and not say that something was paid for", unsaid, none, 422);
  await step("Approve the first", approve(lines[0]!, mark), { filed: 1, aside: 0, settled: 1 });
  // Neither has a card, so there is no mark to send. A refusal says why, and writes nothing anywhere.
  const held = everything();
  await step("Ask for the one over the limit", approve(lines[1]!, "none"), { filed: 1, aside: 0, settled: 1 }, 409);
  await step("Ask for the one that changed", approve(lines[2]!, "none"), { filed: 1, aside: 0, settled: 1 }, 409);
  const [tooMuch, moved] = steps.slice(-2).map(({ says }) => says);
  filing &&= everything() === held && tooMuch!.startsWith(over?.why ?? "?") && moved!.startsWith(changed?.why ?? "?");
  const third = (await missing()).find(({ amount }) => amount === "€21.00");
  if (!third) throw new Error("The changed line isn't on the list");
  const again = { year: lines[2]!.year, key: third.key };
  const [card] = ((await (await post("/api/forms/prepare", { lines: [again] })).json()) as PreparedForms).forms;
  const change = await step("Read it again and approve it", approve(again, card?.card?.mark ?? ""), {
    filed: 2,
    aside: 0,
    settled: 2,
  });
  const undo = async () => {
    const path = `/api/undo/changes/${change}`;
    const preview = await app.request(path, { headers: { host: HOST, cookie } });
    return post(path, { digest: ((await preview.json()) as UndoPreview).digest });
  };
  await step("Undo that one", undo, { filed: 1, aside: 1, settled: 1 });

  const ok =
    filing &&
    fine?.card !== null &&
    (over?.why ?? "").includes("limit for a Missing Receipt Form") &&
    (changed?.why ?? "").includes("has changed in the finance sheet") &&
    pdf?.getPageCount() === 1 &&
    wrote === "nothing written";
  const report = new MarkdownReport()
    .heading(1, "Sandbox: Missing Receipt Forms in the app")
    .paragraph(
      `${opts.today}. Through the app, on a copy of the demo as it is after step 12's clicks, so the rest of the cycle doesn't see it (Seam 1). The lines are the first three with no receipt, each with a made-up amount.`,
    )
    .table(
      ["What the admin asked for", "Answer", "What it says"],
      steps.map((s) => [s.did, s.status, s.says]),
    )
    .paragraph(`Prepared, previewed, filed and undone as it should be: ${ok ? "yes" : "NO"}.`);
  return { steps, ok, report };
}

// Part of step 12: the admin adds a vendor rule, sees the bank lines it fills, edits one by hand and undoes the rule. Then
// they set a line and take the rule the app offers for it, take a change to that rule the same way, and undo both.

import type {
  LineDetail,
  LineSaved,
  LogRunView,
  LogView,
  MonthsView,
  OfferTaken,
  RuleChangeBody,
  RuleOfferAnswer,
  RulePreview,
  RuleSaved,
  RulesView,
  UndoPreview,
} from "../../app/api";
import type { Program } from "../../shared/program";
import { MarkdownReport } from "../../shared/report";
import { findHeader } from "../../shared/sheet-cells";
import { parseMonthTab } from "../../shared/tabs";
import { LEDGER_TAB } from "../../tools/import-bank-statement/ledger";
import type { FakePorts } from "../fakes/ports";
import { cell, type FakeSheets } from "../fakes/sheets";
import { copyOf, HOST, sandboxApp, TOKEN } from "./app";

export interface AppRulesSeam {
  /** What the admin did, the answer, and what then showed. */
  steps: { did: string; status: number; shows: string }[];
  /** True when every step came out as it should. */
  ok: boolean;
  report: MarkdownReport;
}

/** The bank lines of a vendor no rule covers, put on the copy's newest month with no Category. */
const VENDOR = "Sandbox Garden Centre";
const LINES = 3;
const CATEGORY_BY_HAND = "By hand";
/** Recheck Proposal, in the registry of kinds. */
const PROPOSAL = 9;

/**
 * On a copy of the demo, so nothing here shows in a later step or a scene. Every click goes through the app's routes.
 */
export async function driveAppRules(
  withTool: Program,
  from: FakePorts,
  financeId: string,
  opts: { today: string; log: (line: string) => void },
): Promise<AppRulesSeam> {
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

  const categories = plantLines(ports.sheet(financeId));
  const rules = async () => {
    const view = await get<RulesView>("/api/rules");
    if (view.state !== "ready") throw new Error(`The demo's rules can't be read: ${view.message}`);
    return view.vendors;
  };
  const category = (await rules()).find((r) => r.on && r.shows.Category !== "")?.shows.Category;
  if (category === undefined) throw new Error("The demo has no vendor rule with a Category");
  const before = (await rules()).length;

  const steps: AppRulesSeam["steps"] = [];
  let ok = true;
  const step = async (did: string, click: () => Promise<number>, want: { rules: number; lines: string[] }) => {
    const status = await click();
    const [listed, lines] = [(await rules()).length - before, categories.map((c) => c.read())];
    const shown = lines.map((c) => (c === "" ? "no Category" : c)).join(", ");
    steps.push({ did, status, shows: `${listed === 0 ? "no new rule" : "the new rule"}; ${shown}` });
    ok &&= status === 200 && listed === want.rules && lines.join() === want.lines.join();
  };

  const change: RuleChangeBody = {
    do: "add",
    tab: "Vendors",
    fields: { "Bank text starts with": VENDOR.toUpperCase(), Vendor: VENDOR, Category: category },
  };
  let digest = "";
  const empty = categories.map(() => "");
  await step(
    `Preview a rule for ${VENDOR}`,
    async () => {
      const res = await post("/api/rules/preview", change);
      const preview = (await res.json()) as RulePreview;
      digest = preview.digest;
      ok &&= preview.lines === LINES;
      return res.status;
    },
    { rules: 0, lines: empty },
  );
  await step(
    "Add it",
    async () => {
      const res = await post("/api/rules/change", { ...change, digest });
      const body = (await res.json()) as RuleSaved;
      ok &&= body.saved && body.filled === LINES && body.leftAlone + body.notFilled === 0;
      return res.status;
    },
    { rules: 1, lines: categories.map(() => category) },
  );
  categories[1]!.write(CATEGORY_BY_HAND);
  await step(
    "Change the second line by hand, then undo the rule",
    async () => {
      const log = await get<LogView>("/api/log");
      if (log.state !== "ready") throw new Error("The demo's log can't be read");
      const [line] = (await get<LogRunView>(`/api/log/runs/${log.entries[0]!.id}`)).lines;
      if (line?.kind !== "change") throw new Error("The rule isn't the first change in the log");
      const path = `/api/undo/changes/${line.id}`;
      const preview = await get<UndoPreview>(path);
      return (await post(path, { digest: preview.digest })).status;
    },
    { rules: 0, lines: ["", CATEGORY_BY_HAND, ""] },
  );

  const openItems = async () => (await get<MonthsView>("/api/months")).items.open;
  /** How many bank lines wait with a rule's proposal. */
  const proposals = async () =>
    (await openItems()).filter((i) => [i, ...i.also].some((k) => k.kind === PROPOSAL)).length;
  const waiting = await proposals();
  const key = (await openItems()).find((i) => i.line?.noCategory && i.what.startsWith(VENDOR))?.line?.key;
  if (!key) throw new Error("The planted line isn't on the list");
  const path = `/api/lines/${encodeURIComponent(key)}`;
  const other = (await get<LineDetail>(path)).choices?.category.choices.find((c) => c !== category);
  if (other === undefined) throw new Error("The demo needs two Categories to choose from");
  /** Sets the first line and takes the rule that brings; gives the change to undo. */
  const take = async (kind: "add" | "change", to: string, want: { filled: number; proposed: number }) => {
    const { seen } = await get<LineDetail>(path);
    ok &&= ((await (await post(`${path}/category`, { category: to, seen })).json()) as LineSaved).saved;
    const { offer } = (await (await post(`${path}/offer`, { set: ["category"] })).json()) as RuleOfferAnswer;
    ok &&= offer?.rules.length === 1 && offer.rules[0]!.kind === kind;
    const res = await post(`/api/offers/${offer?.id ?? "none"}/take`, {});
    const body = (await res.json()) as OfferTaken;
    ok &&= body.filled === want.filled && body.proposed === want.proposed;
    ok &&= (await proposals()) === waiting + want.proposed;
    return { status: res.status, change: body.change };
  };
  const undo = async (id: string, left: number) => {
    const preview = await get<UndoPreview>(`/api/undo/changes/${id}`);
    const { status } = await post(`/api/undo/changes/${id}`, { digest: preview.digest });
    ok &&= (await proposals()) === waiting + left;
    return status;
  };
  let [added, changed] = ["", ""];
  await step(
    `Set the first line to ${category}, and take the rule offered: the third is filled, the second gets a proposal`,
    async () => {
      const { status, change: id } = await take("add", category, { filled: 1, proposed: 1 });
      added = id;
      return status;
    },
    { rules: 1, lines: [category, CATEGORY_BY_HAND, category] },
  );
  await step(
    `Set the first line to ${other}, and take the change offered: the other two get a proposal`,
    async () => {
      const { status, change: id } = await take("change", other, { filled: 0, proposed: 2 });
      changed = id;
      return status;
    },
    { rules: 1, lines: [other, CATEGORY_BY_HAND, category] },
  );
  await step("Undo the change: its proposals close, and the first rule's stays", () => undo(changed, 1), {
    rules: 1,
    lines: [other, CATEGORY_BY_HAND, category],
  });
  await step("Undo the rule: its proposal closes too", () => undo(added, 0), {
    rules: 0,
    lines: [other, CATEGORY_BY_HAND, ""],
  });

  const report = new MarkdownReport()
    .heading(1, "Sandbox: a vendor rule in the app")
    .paragraph(
      `${opts.today}. The app's own code, on a copy of the demo as it is after step 12's clicks, so the rest of the cycle doesn't see it (Seam 1). The sandbox first puts ${LINES} bank lines of a new vendor on the copy's newest month, with no Category.`,
    )
    .table(
      ["What the admin did", "Answer", "What then showed"],
      steps.map((s) => [s.did, s.status, s.shows]),
    )
    .paragraph(`Added, filled and undone as it should be: ${ok ? "yes" : "NO"}.`);
  return { steps, ok, report };
}

/** Puts the vendor's lines under the newest month's last one, as an import would, and gives each one's Category cell. */
function plantLines(finance: FakeSheets): { read: () => string; write: (text: string) => void }[] {
  const tab = finance.tabs.filter((t) => parseMonthTab(t.title) !== null).at(-1);
  if (tab === undefined) throw new Error("The demo has no month tab");
  const { grid } = tab;
  const { rowIndex, columns } = findHeader(
    grid.map((r) => r.map((c) => c.text)),
    ["Date", "Vendor", "Amount", "Category"],
  );
  const dated = grid.findLastIndex((r, i) => i > rowIndex && (r[columns.Date!]?.text ?? "") !== "");
  if (dated < 0) throw new Error("The demo's newest month has no bank line");
  const planted = Array.from({ length: LINES }, (_, i) => {
    const row = grid[rowIndex]!.map(() => cell(""));
    row[columns.Date!] = grid[dated]![columns.Date!]!;
    row[columns.Vendor!] = cell(VENDOR);
    row[columns.Amount!] = cell(`€${i + 1}.50`, i + 1.5);
    return row;
  });
  grid.splice(dated + 1, 0, ...planted);
  // And in the import record, as payments out: the app fills no line that nothing says the side of.
  const record = finance.tab(LEDGER_TAB).grid;
  for (const [i, row] of planted.entries()) {
    const amount = -row[columns.Amount!]!.numberValue!;
    const texts = [`${VENDOR} ${i}`, row[columns.Date!]!.text, "", VENDOR, tab.title];
    record.push(texts.map((t, col) => (col === 2 ? cell(String(amount), amount) : cell(t))));
  }
  // The fake puts a new cell in the row's place, so each is looked up again.
  return planted.map((_, i) => ({
    read: () => grid[dated + 1 + i]![columns.Category!]?.text ?? "",
    write: (text) => void (grid[dated + 1 + i]![columns.Category!] = cell(text)),
  }));
}

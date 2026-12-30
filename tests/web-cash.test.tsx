// A month's cash in the browser's place (jsdom), in the whole app: what opening it shows, that a withdrawal folds, that a
// receipt that waits leads to its place on the Receipts screen, and that all of it only ever reads. What it says is
// cash-view.ts's, tested on Node. Made-up data only.

import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CashPart, CashUse, CashWaiting, CashWaitingLine, CashWithdrawal } from "../src/app/api";
import { App } from "../src/app/web/App";
import { cash, cashOf, detailOf, octoberView } from "./helpers/month-items";
import { scan, waits } from "./helpers/receipts-pile";

const use = (vendor: string, used: string, over: Partial<CashUse> = {}): CashUse => ({
  ...{ is: "payment", vendor, date: "14.10.2026", used, partOf: null, noReceipt: false },
  ...over,
});
const FIRST: CashWithdrawal = {
  ...{ vendor: "Example ATM", date: "08.10.2026", withdrawn: "€100.00", used: "€100.00", left: "€0.00" },
  usedBy: [use("Example Market", "€90.10"), use("Example Kiosk", "€9.90", { partOf: "€12.90", noReceipt: true })],
};
const SECOND: CashWithdrawal = {
  ...{ vendor: "Example ATM", date: "29.10.2026", withdrawn: "€60.00", used: "€0.00", left: "€60.00", usedBy: [] },
};
const KIOSK: CashPart = {
  ...{ tab: "Cash", vendor: "Example Kiosk", date: "14.10.2026", amount: "€12.90", open: "€12.90" },
};
const parts = cashOf({
  amount: "€60.00",
  withdrawals: [FIRST, SECOND],
  together: { withdrawn: "€160.00", used: "€100.00", left: "€60.00" },
  withoutReceipt: [KIOSK],
});
const [WAITS, OTHER] = ["Example Florist", "Example Garage"] as const;
const SAYS = ["Cash unaccounted: €60.00.", "1 cash payment has no receipt."];
const VIEW = octoberView({
  open: [cash({ cash: parts, says: SAYS })],
  cash: {
    months: [
      { key: "2026-10", name: "October 2026", balanced: null },
      { key: "2026-09", name: "September 2026", balanced: cashOf({ withdrawals: [FIRST] }) },
    ],
    receipts: [{ scan: WAITS, what: `${WAITS}, 12.11.2026, €8.40` }],
  },
});

const NOTHING_WAITS: CashWaiting = {
  ...{ state: "ready", lines: [], balances: [], notes: [], digest: "none" },
  money: { prefix: "€", suffix: "", group: ",", decimal: "." },
};
let asked: { path: string; method: string; body?: unknown }[];
/** By path, or by method and path: a value, a whole answer, or a promise of one. */
let answers: Record<string, unknown>;
beforeEach(() => {
  asked = [];
  window.history.replaceState(null, "", "/?month=2026-10");
  answers = {
    "/api/setup": { step: "ready" },
    "/api/about": { version: "0.1.0", update: null, unreachable: false },
    "/api/lock": { state: "free" },
    "/api/runs/current": null,
    "/api/amazon": { state: "signed-in", runRefused: null },
    "/api/months": VIEW,
    "/api/cash/withdrawals": { ...NOTHING_WAITS },
    "/api/items/october-cash": detailOf(VIEW.items.open[0]!),
    "/api/scans": { receipts: [waits(OTHER), waits(WAITS)], waiting: 0, missing: null },
    [`/api/scans/${encodeURIComponent(WAITS)}`]: scan(WAITS),
    [`/api/scans/${encodeURIComponent(OTHER)}`]: scan(OTHER),
  };
  vi.stubGlobal(
    "fetch",
    vi.fn(async (path: string, init?: RequestInit) => {
      const method = init?.method ?? "GET";
      asked.push({ path, method, body: init?.body });
      const of = `${method} ${path}` in answers ? `${method} ${path}` : path;
      if (!(of in answers)) throw new Error(`Nothing answers ${path}`);
      const answer = await answers[of];
      return answer instanceof Response ? answer.clone() : Response.json(answer);
    }),
  );
});
afterEach(() => {
  vi.unstubAllGlobals();
  window.history.replaceState(null, "", "/");
});

async function openCash() {
  const user = userEvent.setup();
  render(<App />);
  await user.click(await screen.findByRole("button", { name: "Cash, October 2026" }));
  return user;
}
const part = (name: string) => within(screen.getByRole("region", { name }));
const rowTexts = () =>
  part("Cash Withdrawn")
    .getAllByRole("row")
    .map((row) => [...row.children].map((c) => c.textContent).join("|"));

describe("the month's cash row, opened", () => {
  it("shows each withdrawal with what used it, the payment with no receipt and the receipt that waits, under the sentences", async () => {
    await openCash();
    for (const sentence of SAYS) expect(screen.getByText(sentence)).toBeTruthy();
    expect(rowTexts()).toEqual([
      "Withdrawal|Date|Withdrawn|Used|Left",
      "Example ATM|08.10.2026|€100.00|€100.00|€0.00",
      "Example Market|14.10.2026||€90.10|",
      "Example KioskPart of €12.90No receipt|14.10.2026||€9.90|",
      "Example ATM|29.10.2026|€60.00|€0.00|€60.00",
      "Nothing has used this cash yet.",
      "Together||€160.00|€100.00|€60.00",
    ]);
    expect(part("Cash Payments With No Receipt, 1").getByText("€12.90")).toBeTruthy();
    expect(part("Cash Receipts Still Waiting, 1").getByText(/uses the oldest cash first/)).toBeTruthy();
    // The label's buttons are still there, and the parts stand before them.
    const label = await screen.findByRole("button", { name: "Ask Someone" });
    const heading = screen.getByRole("heading", { name: "Cash Receipts Still Waiting, 1" });
    expect(heading.compareDocumentPosition(label) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("folds what used a withdrawal, and stays open itself", async () => {
    const user = await openCash();
    // Two of one bank machine are told apart by their dates.
    const first = part("Cash Withdrawn").getByRole("button", { name: "Example ATM, 08.10.2026" });
    expect(first.getAttribute("aria-expanded")).toBe("true");
    await user.click(first);
    expect(first.getAttribute("aria-expanded")).toBe("false");
    expect(rowTexts()).toHaveLength(5);
  });

  it("leads from a receipt that waits to its place on the Receipts screen, and writes nothing", async () => {
    const user = await openCash();
    await user.click(screen.getByRole("link", { name: `${WAITS}, 12.11.2026, €8.40` }));
    expect(window.location.pathname + window.location.search).toBe("/receipts?receipt=Example%20Florist");
    await waitFor(() => {
      const line = within(screen.getByRole("region", { name: "Its bank line" }));
      expect(line.getByText(WAITS)).toBeTruthy();
    });
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("2 receipts to go");
    expect(asked.every((a) => a.method === "GET")).toBe(true);
  });
});

describe("the Cash page", () => {
  it("opens from the menu, with its count, and shows each month on the same parts, one at a time", async () => {
    const user = userEvent.setup();
    render(<App />);
    expect(await screen.findByText("1 month's cash needs you")).toBeTruthy();
    await user.click(screen.getByRole("link", { name: /^Cash/ }));
    expect(window.location.pathname).toBe("/cash");
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("Cash");
    const line = (month: string) => within(screen.getByRole("button", { name: month }).closest("li")!);
    expect(line("October 2026").getByText("Needs You")).toBeTruthy();
    expect(line("October 2026").getByText(SAYS[0]!)).toBeTruthy();
    expect(line("September 2026").getByText("Balanced")).toBeTruthy();

    await user.click(screen.getByRole("button", { name: "October 2026" }));
    expect(rowTexts()).toHaveLength(7);
    expect(line("October 2026").getByText(SAYS[1]!)).toBeTruthy();
    expect(await screen.findByRole("button", { name: "Ask Someone" })).toBeTruthy();

    await user.click(screen.getByRole("button", { name: "September 2026" }));
    expect(screen.getByRole("button", { name: "October 2026" }).getAttribute("aria-expanded")).toBe("false");
    expect(rowTexts()).toEqual([
      "Withdrawal|Date|Withdrawn|Used|Left",
      "Example ATM|08.10.2026|€100.00|€100.00|€0.00",
      "Example Market|14.10.2026||€90.10|",
      "Example KioskPart of €12.90No receipt|14.10.2026||€9.90|",
    ]);
    expect(screen.queryByRole("button", { name: "Ask Someone" })).toBeNull();
    expect(asked.every((a) => a.method === "GET")).toBe(true);
  });

  it("says a label wasn't saved when another month is open by then, and not after Close", async () => {
    let answer: (response: Response) => void = () => {};
    answers["/api/items/october-cash/label"] = new Promise<Response>((done) => (answer = done));
    window.history.replaceState(null, "", "/cash");
    const user = userEvent.setup();
    render(<App />);
    await user.click(await screen.findByRole("button", { name: "October 2026" }));
    await user.click(await screen.findByRole("button", { name: "Ask Someone" }));
    await user.click(screen.getByRole("button", { name: "September 2026" }));

    answer(Response.json({ error: "The label wasn't saved." }, { status: 422 }));

    const apart = within(await screen.findByRole("region", { name: "Cash, October 2026" }));
    expect(await apart.findByText("The label wasn't saved.")).toBeTruthy();
    await user.click(apart.getByRole("button", { name: "Close" }));
    expect(screen.queryByRole("region", { name: "Cash, October 2026" })).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole("heading", { level: 1 }));
  });

  it("puts what came of a click away with its month", async () => {
    answers["/api/items/october-cash/label"] = Response.json({ error: "The label wasn't saved." }, { status: 422 });
    window.history.replaceState(null, "", "/cash");
    const user = userEvent.setup();
    render(<App />);
    const october = await screen.findByRole("button", { name: "October 2026" });
    await user.click(october);
    await user.click(await screen.findByRole("button", { name: "Ask Someone" }));
    expect((await screen.findByRole("alert")).textContent).toBe("The label wasn't saved.");

    await user.click(october);

    expect(screen.queryByText("The label wasn't saved.")).toBeNull();
  });

  it("claims nothing about the cash with no month to show, since there may be no Cash tab", async () => {
    answers["/api/months"] = octoberView();
    window.history.replaceState(null, "", "/cash");
    render(<App />);
    const months = within(await screen.findByRole("region", { name: "Months" }));
    expect(months.getByText("No cash to show. Cash is counted from the Cash tab in the finance sheet.")).toBeTruthy();
    expect(months.queryByRole("list")).toBeNull();
  });

  it("says why the months couldn't be read, with the way to try again", async () => {
    answers["/api/months"] = Response.json({ error: "Couldn't read the sheet." }, { status: 502 });
    window.history.replaceState(null, "", "/cash");
    render(<App />);
    expect((await screen.findByRole("alert")).textContent).toBe("Couldn't read the sheet.");
    expect(screen.getByRole("button", { name: "Read Again" })).toBeTruthy();
  });
});

describe("the card for withdrawals that aren't on the Cash tab", () => {
  const PATH = "/api/cash/withdrawals";
  const line = (id: string, date: string): CashWaitingLine => ({
    ...{ id, date, year: 2026, amount: "€55.50", amountCents: 5550, isFeeThere: false, mayBe: null },
    ...{ split: { cash: "€51.06", fee: "€4.44" }, addsCents: 5106 },
  });
  const WAITING: CashWaiting = {
    ...{ state: "ready", balances: [{ year: 2026, cents: 10000 }], notes: [], digest: "digest-1" },
    lines: [line("known", "07.10.2026"), { ...line("unknown", "14.10.2026"), split: null, addsCents: null }],
    money: { prefix: "€", suffix: "", group: ",", decimal: "." },
  };
  const card = async () => within(await screen.findByRole("region", { name: "Not on the Cash Tab Yet" }));
  const open = () => {
    window.history.replaceState(null, "", "/cash");
    render(<App />);
    return userEvent.setup();
  };

  it("adds the selected ones once the cash is typed, reads the page again, and opens the undo", async () => {
    answers[PATH] = WAITING;
    answers[`POST ${PATH}`] = { withdrawals: 2, fees: 2, change: "change-1" };
    answers["/api/undo/changes/change-1"] = new Promise(() => {});
    const user = open();
    const box = (await card()).getByRole("checkbox", { name: "14.10.2026, €55.50" }) as HTMLInputElement;
    await user.click(box);
    expect(box.checked).toBe(false);
    await user.type((await card()).getByRole("textbox", { name: "How Much Was Cash, 14.10.2026, €55.50" }), "49.95");
    expect(box.checked).toBe(true);
    expect((await card()).getByText("€201.01")).toBeTruthy();

    asked.length = 0;
    answers[PATH] = { ...WAITING, lines: [] };
    await user.click((await card()).getByRole("button", { name: "Add 2 Withdrawals" }));
    expect((await card()).getByText("2 withdrawals and 2 card fees added to the Cash tab.")).toBeTruthy();
    await waitFor(() => expect(screen.queryByRole("checkbox")).toBeNull());
    expect(asked[0]).toEqual({
      path: PATH,
      method: "POST",
      body: JSON.stringify({ digest: "digest-1", lines: [{ id: "known" }, { id: "unknown", cashCents: 4995 }] }),
    });
    expect(asked.map((a) => a.path)).toEqual(expect.arrayContaining(["/api/months", PATH]));

    await user.click((await card()).getByRole("button", { name: "Undo..." }));
    expect(document.activeElement?.textContent).toBe("Undo This Change");
  });

  it("isn't there while the app adds none, and says why it couldn't be read, with Report a Problem", async () => {
    open();
    await screen.findByRole("region", { name: "Months" });
    expect(screen.queryByText("Not on the Cash Tab Yet")).toBeNull();
    answers[PATH] = Response.json({ error: "Couldn't look.", problemId: "p1" }, { status: 502 });
    await userEvent.setup().click(screen.getByRole("button", { name: "Read Again" }));
    expect((await card()).getByRole("alert").textContent).toBe("Couldn't look.");
    expect((await card()).getByRole("link", { name: "Report a Problem" })).toBeTruthy();
  });
});

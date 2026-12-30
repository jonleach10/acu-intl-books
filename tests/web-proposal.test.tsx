// A vendor rule's proposals on an opened bank line, in the browser's place (jsdom) and in the whole app: the tabs that tell
// two apart, taking one through the line's own save, and where the focus goes. What it says is app-proposal-view.test.ts's.
// Made-up data only.

import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { ItemView, MonthBankLine } from "../src/app/api";
import { App } from "../src/app/web/App";
import { bankLine, detailOf, lineDetail, octoberView, onLine } from "./helpers/month-items";

const KIND = "When the vendor rule was saved, this held something else than the rule gives.";
const holds = {
  category: { column: "Category", holds: "Meals", gives: "Travel", side: "Category", bankText: "EXAMPLE KIOSK" },
  tag: { column: "Tag", holds: "Events", gives: "Term 1", side: null, bankText: "EXAMPLE KIOSK" },
};
type Id = keyof typeof holds;
let kiosk: MonthBankLine;
let open: Id[];
let asked: { path: string; method: string; body: unknown }[];

/** The line's item with this one of its proposals first, as the server gives it when that is asked for. */
function itemOf(id: Id): ItemView {
  const named = (id: Id) => ({ id, kind: 9, kindName: "Recheck Proposal" });
  const also = open.filter((other) => other !== id).map(named);
  const own = { ...named(id), also, says: open.map(() => KIND), holds: { ...holds[id], change: "a-change" } };
  return onLine(1, kiosk, own, { missingReceipt: false });
}

beforeEach(() => {
  asked = [];
  open = ["category", "tag"];
  kiosk = bankLine({ vendor: "Example Kiosk", state: "needs-you", category: "Meals" });
  const linePath = `/api/lines/${encodeURIComponent(kiosk.key!)}`;
  const answers: Record<string, () => unknown> = {
    "GET /api/setup": () => ({ step: "ready" }),
    "GET /api/about": () => ({ version: "0.1.0", update: null, unreachable: false }),
    "GET /api/lock": () => ({ state: "free" }),
    "GET /api/runs/current": () => null,
    "GET /api/amazon": () => ({ state: "signed-in", runRefused: null }),
    "GET /api/log": () => ({ state: "ready", entries: [], more: false, last: null, logUrl: null }),
    "GET /api/months": () => octoberView({ lines: [kiosk], open: open.length > 0 ? [itemOf(open[0]!)] : [] }),
    "GET /api/items/category": () => detailOf(itemOf("category"), { dismiss: true }),
    "GET /api/items/tag": () => detailOf(itemOf("tag"), { dismiss: true }),
    [`GET ${linePath}`]: () => lineDetail(kiosk, { tags: ["Events"] }),
    [`POST ${linePath}/category`]: () => {
      open = open.filter((id) => id !== "category");
      kiosk = { ...kiosk, category: "Travel" };
      return { saved: true, change: "c1" };
    },
  };
  vi.stubGlobal(
    "fetch",
    vi.fn(async (path: string, init?: RequestInit) => {
      const method = init?.method ?? "GET";
      asked.push({ path, method, body: typeof init?.body === "string" ? JSON.parse(init.body) : undefined });
      const answer = answers[`${method} ${path}`];
      if (answer === undefined) throw new Error(`Nothing answers ${method} ${path}`);
      return Response.json(answer());
    }),
  );
  window.history.replaceState(null, "", "/?month=2026-10");
});
afterEach(() => {
  vi.unstubAllGlobals();
  window.history.replaceState(null, "", "/");
});

const button = (name: string) => screen.findByRole<HTMLButtonElement>("button", { name });
const posts = () => asked.filter((a) => a.method === "POST");

async function openLine() {
  const user = userEvent.setup();
  render(<App />);
  await user.click(await button("Example Kiosk"));
  return user;
}

it("tells two apart by the cell and the value, and each says its own", async () => {
  const user = await openLine();
  const tabs = within(await screen.findByRole("group", { name: "Items on This Bank Line" }));
  const tag = await tabs.findByRole("button", { name: "The Rule's Tag: Term 1" });
  expect(tabs.getByRole("button", { name: "The Rule's Category: Travel" }).getAttribute("aria-pressed")).toBe("true");
  expect(screen.getAllByText(/^The Category held Meals when/)).toHaveLength(1);
  expect(screen.queryByText(KIND)).toBeNull();
  await user.click(tag);
  expect(await screen.findByText(/^The Tag held Events when/)).toBeTruthy();
  expect(screen.queryByText(/^The Category held Meals when/)).toBeNull();
  expect(await button("Use the Rule's Tags")).toBeTruthy();
  // Once for its name, and once more when it was opened.
  expect(asked.filter((a) => a.path === "/api/items/tag").length).toBe(2);
});

it("takes the rule's value through the line's save, which closes it, and the focus stays with the line", async () => {
  const user = await openLine();
  const use = await button("Use the Rule's Category");
  await waitFor(() => expect(use.getAttribute("aria-disabled")).toBeNull());
  await user.click(use);
  expect(posts().map((p) => p.body)).toEqual([{ category: "Travel", seen: "seen-Meals-Events" }]);
  expect(await screen.findByText("Saved. Its Category is Travel now.")).toBeTruthy();
  await waitFor(() => expect(screen.queryByRole("button", { name: "Use the Rule's Category" })).toBeNull());
  expect(document.activeElement).toBe(await button("Save"));
  // The other is still there, and there is no rule to offer for a value that a rule gave.
  expect(await button("Use the Rule's Tags")).toBeTruthy();
  expect(screen.queryByText(/A vendor rule is offered/)).toBeNull();
});

it("isn't taken while something else is picked in the form", async () => {
  const user = await openLine();
  await user.click(await button("Term 1"));
  const why = await screen.findByText("Save or cancel what you picked for this bank line first.");
  const use = await button("Use the Rule's Category");
  expect(use.getAttribute("aria-describedby")).toBe(why.id);
  await user.click(use);
  expect(posts()).toEqual([]);
});

it("says what a dismissal keeps", async () => {
  const user = await openLine();
  await user.click(await button("Dismiss..."));
  expect(await screen.findByText(/^Dismissing it keeps the Category Meals\. A dismissed item comes back/)).toBeTruthy();
});

// The Cash tab's card in the browser's place (jsdom), in the whole app: what it asks for and when, that one press files what
// is on screen and once, and that the next receipt is there. What it decides is app-cash-form.test.ts's. Made-up data only.

import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { CashPreview, PreviewCashBody, ScanDetail } from "../src/app/api";
import { App } from "../src/app/web/App";
import { TOO_SOON_MS } from "../src/app/web/receipts-view";
import { NO_ITEMS } from "./helpers/items-view";
import { scan, waits } from "./helpers/receipts-pile";
import { reportsOffered } from "./helpers/reports-offered";

const [A, B] = ["Kiosk", "Florist"] as const;
const FILE = "File on Cash Tab";
let asked: { path: string; body: unknown }[];
let filing: () => Response | Promise<Response>;

const inCash = (name: string): ScanDetail =>
  scan(name, {
    fields: { vendor: name, total: "€8.88", date: "12.10.2026", paidBy: "cash", card: "", kind: "receipt" },
    reason: "It was paid in cash, so no bank line fits.",
    paidInCash: true,
    canGoOnCash: true,
    bank: { says: null, lines: [] },
  });
/** Its mark is the values it is of. */
const previewOf = ({ vendor, total, whatFor }: PreviewCashBody): CashPreview => ({
  plan: {
    mark: `${vendor} ${total} ${whatFor}`,
    asks: null,
    places: [
      { label: vendor, name: `Cash, ${vendor}`, says: `Files to: Cash, ${vendor}, ${total}.`, details: "CASH PAYMENT" },
    ],
    filesTo: { folder: "October", name: `${vendor}.pdf` },
  },
  errors: {},
  why: null,
  category: "",
  categories: ["Books", "Supplies"],
});

beforeEach(() => {
  asked = [];
  filing = () => Response.json({ change: "c1" });
  window.history.replaceState(null, "", "/receipts");
  const answers: Record<string, unknown> = {
    "/api/setup": { step: "ready" },
    "/api/about": { version: "0.1.0", update: null, unreachable: false },
    "/api/lock": { state: "free" },
    "/api/runs/current": null,
    "/api/amazon": { state: "signed-in", runRefused: null },
    "/api/months": {
      ...{ sheet: "test copy", readOn: "02.11.2026", year: null },
      ...{ months: [], items: NO_ITEMS, finishedYears: [] },
    },
    "/api/scans": { receipts: [waits(A), waits(B)], waiting: 0, missing: null },
    [`/api/scans/${A}`]: inCash(A),
    [`/api/scans/${B}`]: inCash(B),
  };
  vi.stubGlobal(
    "fetch",
    vi.fn(async (path: string, init?: RequestInit) => {
      if (init?.method !== "POST") return Response.json(answers[path]);
      const body: unknown = JSON.parse(init.body as string);
      asked.push({ path, body });
      return path.endsWith("/preview") ? Response.json(previewOf(body as PreviewCashBody)) : filing();
    }),
  );
});
afterEach(() => {
  vi.unstubAllGlobals();
  window.history.replaceState(null, "", "/");
});

const moment = () => act(() => new Promise((resolve) => setTimeout(resolve, TOO_SOON_MS + 20)));
const button = () => screen.getByRole("button", { name: FILE });
const isInert = () => button().getAttribute("aria-disabled") === "true";
const previews = () => asked.filter((a) => a.path.endsWith("/preview"));
const filings = () => asked.filter((a) => a.path.endsWith("/file"));

async function openCard() {
  render(<App />);
  await screen.findByText(`Files to: Cash, ${A}, €8.88.`);
  for (const img of document.querySelectorAll(".filing__pages img")) fireEvent.load(img);
  await moment();
  return userEvent.setup();
}

it("previews once when it opens, and once more when the typing stops, and files only what is on screen", async () => {
  const user = await openCard();
  expect(previews()).toHaveLength(1);
  expect(isInert()).toBe(false);
  await user.type(screen.getByLabelText("What For"), "Tea");
  expect(isInert()).toBe(true);
  await user.click(button());
  expect(filings()).toEqual([]);
  await waitFor(() => expect(previews()).toHaveLength(2));
  await moment();
  await user.dblClick(button());
  expect(filings()).toEqual([{ path: `/api/scans/${A}/cash/file`, body: { mark: `${A} €8.88 Tea`, place: 0 } }]);
});

it("takes the next receipt's click while one saves, sends it when that is done, and then has its Undo", async () => {
  let answer!: (res: Response) => void;
  filing = () => new Promise((resolve) => (answer = resolve));
  const user = await openCard();
  await user.click(button());
  expect(await screen.findByText(`Files to: Cash, ${B}, €8.88.`)).toBeTruthy();
  await moment();
  await user.click(button());
  await user.click(screen.getByRole("button", { name: "2 receipts are still being saved" }));
  expect(screen.getByRole("button", { name: `Take Back: Cash, ${B}` })).toBeTruthy();
  expect(filings()).toHaveLength(1);
  await act(async () => answer(Response.json({ change: "c1" })));
  await waitFor(() => expect(filings()).toHaveLength(2));
  expect(filings()[1]).toEqual({
    path: `/api/scans/${B}/cash/file`,
    body: { mark: `${B} €8.88 `, place: 0, behind: true },
  });
  await act(async () => answer(Response.json({ change: "c2" })));
  expect(await screen.findByRole("button", { name: `Undo: Cash, ${B}` })).toBeTruthy();
});

it("takes a Category from the list by typing its start", async () => {
  const user = await openCard();
  await user.type(screen.getByRole("combobox", { name: /Category/ }), "Sup{Enter}");
  await waitFor(() => expect(previews().at(-1)!.body).toMatchObject({ category: "Supplies" }));
});

it("gives way to the bank lines and comes back", async () => {
  const user = await openCard();
  await user.click(screen.getByRole("button", { name: "Choose a Bank Line" }));
  expect(screen.getByRole("searchbox", { name: "Vendor, date or amount" })).toBeTruthy();
  expect(screen.queryByRole("button", { name: FILE })).toBeNull();
  await user.click(screen.getByRole("button", { name: "It Was Paid in Cash" }));
  expect(button()).toBeTruthy();
});

it("offers to report a preview that failed, beside Try Again", async () => {
  const usual = globalThis.fetch;
  vi.stubGlobal("fetch", async (path: string, init?: RequestInit) => {
    if (path.endsWith("/preview"))
      return Response.json({ error: "Couldn't work it out.", problemId: "p1" }, { status: 502 });
    if (path.startsWith("/api/problems/")) return Response.json({}, { status: 404 });
    return usual(path, init);
  });
  render(<App />);
  expect(await screen.findByText("Couldn't work it out.")).toBeTruthy();
  expect(screen.getByRole("button", { name: "Try Again" })).toBeTruthy();
  expect(reportsOffered()).toEqual([expect.stringContaining("problem=p1")]);
});

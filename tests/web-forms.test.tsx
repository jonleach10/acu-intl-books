// The Missing Receipt Form in the browser's place (jsdom), in the whole app: Lost and Never Given on an opened line, that a
// form is previewed in a new tab and filed once, where the focus and the results go, and that nothing typed goes unasked.
// What it says is app-form-view.test.ts's, on Node. Made-up data only.

import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent, { type UserEvent } from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ItemView, MonthBankLine, MonthsView, PreparedForm } from "../src/app/api";
import { App } from "../src/app/web/App";
import { ADDRESS_MS } from "../src/app/web/preview-tab";
import { CANT_PRINT, CHANGED, filed, FILED_SAYS, HALF_FILED, noForm, OVER_LIMIT, prepared } from "./helpers/forms-page";
import { bankLine, detailOf, lineDetail, octoberView, onLine } from "./helpers/month-items";
import { reportsOffered } from "./helpers/reports-offered";

const without = (vendor: string) => bankLine({ vendor, state: "needs-you", receipt: { kind: "none" } });
const [KIOSK, CAFE, BOOKS] = ["Example Kiosk", "Example Cafe", "Example Books"];
const KIOSK_NAME = `${KIOSK}, 03.10.2026, €24.90`;
const DISCARD = "Discard What You Typed?";

type Answer = (body: Record<string, unknown>) => Response | Promise<Response>;
let lines: MonthBankLine[];
let answers: Record<string, Answer>;
let cards: Record<string, PreparedForm>;
let asked: { path: string; method: string; body?: Record<string, unknown> }[];

const json = (body: unknown, status = 200) => Response.json(body, { status });
const view = (): MonthsView =>
  octoberView({
    lines,
    open: lines.flatMap((line, i): ItemView[] => (line.receipt.kind === "none" ? [onLine(i + 1, line)] : [])),
  });
/** The line's Receipt cell gets a form, or loses it. */
function inSheet(key: string, isFiled: boolean) {
  const now = isFiled
    ? ({ state: "done", receipt: { kind: "file", fileId: "a-form" } } as const)
    : ({ state: "needs-you", receipt: { kind: "none" } } as const);
  lines = lines.map((l) => (l.key === key ? { ...l, ...now } : l));
}
const keyOf = (body: Record<string, unknown>) => (body.line as { key: string }).key;

beforeEach(() => {
  asked = [];
  lines = [without(KIOSK), without(CAFE), bankLine({ vendor: BOOKS })];
  cards = Object.fromEntries([KIOSK, CAFE].map((vendor) => [`row:${vendor}`, prepared(vendor)]));
  answers = {
    "GET /api/setup": () => json({ step: "ready" }),
    "GET /api/about": () => json({ version: "0.1.0", update: null, unreachable: false }),
    "GET /api/lock": () => json({ state: "free" }),
    "GET /api/runs/current": () => json(null),
    "GET /api/amazon": () => json({ state: "signed-in", runRefused: null }),
    "GET /api/log": () => json({ state: "ready", entries: [], more: false, last: null, logUrl: null }),
    "GET /api/months": () => json(view()),
    "POST /api/forms/prepare": (body) =>
      json({ forms: (body.lines as { key: string }[]).map(({ key }) => cards[key]) }),
    "POST /api/forms/approve": (body) => {
      inSheet(keyOf(body), true);
      return json(filed(`change-${keyOf(body)}`));
    },
  };
  vi.stubGlobal(
    "fetch",
    vi.fn(async (path: string, init?: RequestInit) => {
      const method = init?.method ?? "GET";
      const body = typeof init?.body === "string" ? (JSON.parse(init.body) as Record<string, unknown>) : undefined;
      asked.push({ path, method, body });
      const answer = answers[`${method} ${path}`];
      if (answer !== undefined) return answer(body ?? {});
      const line = lines.find((l) => path === `/api/lines/${encodeURIComponent(l.key!)}`);
      if (line) return json(lineDetail(line));
      const item = view().items.open.find((i) => path === `/api/items/${encodeURIComponent(i.id!)}`);
      if (item) return json(detailOf(item));
      throw new Error(`Nothing answers ${method} ${path}`);
    }),
  );
  // jsdom has the element and not what opens it. As in a browser, the focus goes back to where it was.
  let before: Element | null = null;
  Object.assign(HTMLDialogElement.prototype, {
    showModal(this: HTMLDialogElement) {
      before = document.activeElement;
      this.open = true;
    },
    close(this: HTMLDialogElement) {
      this.open = false;
      if (before instanceof HTMLElement) before.focus();
    },
  });
  window.history.replaceState(null, "", "/?month=2026-10");
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  window.history.replaceState(null, "", "/");
});

const sentTo = (path: string) => asked.filter((a) => a.path === path && a.method === "POST").map((a) => a.body);
const reads = () => asked.filter((a) => a.path === "/api/months").length;
const button = (name: string) => screen.findByRole<HTMLButtonElement>("button", { name });
const field = (name: string) => screen.findByRole<HTMLInputElement>("textbox", { name });
/** An answer the test sends when it wants to. */
function held() {
  let send!: (res: Response) => void;
  const answer = () => new Promise<Response>((resolve) => (send = resolve));
  return { answer, send: (body: unknown, status = 200) => act(async () => send(json(body, status))) };
}

async function openLine(name: string): Promise<UserEvent> {
  const user = userEvent.setup();
  render(<App />);
  await user.click(await button(name));
  await screen.findByRole("combobox", { name: "Category" });
  return user;
}
/** The kiosk's card, with Items and Purpose filled in. */
async function filledCard(): Promise<UserEvent> {
  const user = await openLine(KIOSK);
  await user.click(await button("Lost"));
  await user.type(await field("Items"), "Two folders");
  await user.type(await field("Purpose"), "Orientation week");
  return user;
}

describe("a line with no receipt", () => {
  it("asks which it is, and Never Given says where to go for now", async () => {
    const user = await openLine(KIOSK);
    const choice = within(screen.getByRole("group", { name: "No receipt for this payment?" }));
    await user.click(choice.getByRole("button", { name: "Never Given" }));
    expect(screen.getByText("Records come in a later update. Until then, ask support.").getAttribute("role")).toBe(
      "status",
    );
    expect(sentTo("/api/forms/prepare")).toEqual([]);
  });

  it("isn't asked about when the line has its receipt", async () => {
    const user = userEvent.setup();
    render(<App />);
    await user.click(await button("1 Finished Line"));
    await user.click(await button(BOOKS));
    await screen.findByRole("combobox", { name: "Category" });
    expect(screen.queryByText("No receipt for this payment?")).toBeNull();
  });

  it("over the limit has the server's reason and no field", async () => {
    cards[`row:${KIOSK}`] = noForm(KIOSK);
    const user = await openLine(KIOSK);
    await user.click(await button("Lost"));
    expect(await screen.findByText(OVER_LIMIT)).toBeTruthy();
    expect(screen.queryByRole("textbox", { name: "Items" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Approve" })).toBeNull();
  });
});

describe("a form", () => {
  it("is filled in and filed with one click, from the keyboard alone, and the focus goes to what came of it", async () => {
    const user = await openLine(KIOSK);
    (await button("Lost")).focus();
    await user.keyboard("{Enter}");
    await waitFor(() => expect(document.activeElement?.textContent).toBe("Missing Receipt Form"));
    const approve = await button("Approve");
    expect(approve.getAttribute("aria-disabled")).toBe("true");
    const why = screen.getByText("Fill in Items and Purpose first.");
    expect(approve.getAttribute("aria-describedby")).toBe(why.id);
    await user.click(approve);
    expect(sentTo("/api/forms/approve")).toEqual([]);

    (await field("Items")).focus();
    await user.keyboard("Two folders{Tab}Orientation week{Tab}{Tab}");
    expect(document.activeElement).toBe(approve);
    await user.keyboard("{Enter}");

    expect(sentTo("/api/forms/approve")).toEqual([
      {
        ...{ line: { year: 2026, key: `row:${KIOSK}` }, items: "Two folders", purpose: "Orientation week" },
        ...{ attendees: "", mark: `mark-${KIOSK}` },
      },
    ]);
    const result = await screen.findByText(FILED_SAYS);
    expect(document.activeElement).toBe(result);
    expect(screen.getByText(`${KIOSK_NAME}: ${FILED_SAYS}`).getAttribute("role")).toBe("status");
    expect(screen.queryByRole("textbox", { name: "Items" })).toBeNull();
    await waitFor(() => expect(reads()).toBe(2));
    expect(screen.getByText("2 of 3 bank lines are finished.")).toBeTruthy();
    // The line stays open where it is, with its result.
    expect(screen.getByText(FILED_SAYS)).toBeTruthy();
  });

  it("asks whether something was paid for where nothing says it, with a box, and sends the answer", async () => {
    const asks = "Nothing says whether this bank line is a payment out.";
    cards[`row:${KIOSK}`] = prepared(KIOSK, { asksPayment: asks });
    const user = await filledCard();
    const box = screen.getByRole<HTMLInputElement>("checkbox", { name: "I looked: something was paid for" });
    expect([box.checked, box.getAttribute("aria-describedby")]).toEqual([false, screen.getByText(asks).id]);
    await user.click(await button("Approve"));
    expect(sentTo("/api/forms/approve")).toEqual([]);
    await user.click(box);
    expect(box.checked).toBe(true);
    await user.click(await button("Approve"));
    expect(sentTo("/api/forms/approve")).toMatchObject([{ isPayment: true }]);
    expect(await screen.findByText(FILED_SAYS)).toBeTruthy();
  });

  it("has the page's one primary button", async () => {
    await filledCard();
    const primary = screen.getAllByRole("button").filter((b) => b.classList.contains("btn--primary"));
    expect(primary.map((b) => b.textContent)).toEqual(["Approve"]);
  });

  it("isn't filed twice by two quick clicks", async () => {
    const user = await filledCard();
    const post = held();
    answers["POST /api/forms/approve"] = post.answer;
    const approve = await button("Approve");
    act(() => {
      approve.click();
      approve.click();
    });
    await user.click(approve);
    expect(sentTo("/api/forms/approve")).toHaveLength(1);
    expect((await field("Items")).readOnly).toBe(true);
    await post.send(filed("c"));
    expect(await screen.findByText(FILED_SAYS)).toBeTruthy();
  });

  it("is undone where it was filed, and its card is there again with what was typed", async () => {
    const user = await filledCard();
    const path = `/api/undo/changes/${encodeURIComponent(`change-row:${KIOSK}`)}`;
    const lookedAt = { digest: "d1", undo: [{ what: "The form", effect: "Moves it to Duplicates" }], kept: [] };
    answers[`GET ${path}`] = () => json({ ...lookedAt, nothing: null, confirm: "Undo Change", entry: null });
    answers[`POST ${path}`] = () => {
      inSheet(`row:${KIOSK}`, false);
      return json({ summary: "Undid 1 change", undone: [], kept: [], missed: [] });
    };
    await user.click(await button("Approve"));
    await user.click(await button("Undo..."));
    expect(await screen.findByText("Moves it to Duplicates")).toBeTruthy();
    expect(document.activeElement?.textContent).toBe("Undo This Change");
    await user.click(await button("Undo Change"));
    expect(sentTo(path)).toEqual([{ digest: "d1" }]);
    expect(await screen.findByText("Undid 1 change.")).toBeTruthy();
    expect((await field("Items")).value).toBe("Two folders");
    expect(document.activeElement).not.toBe(document.body);
  });

  it("shows beside its result that an earlier run stopped part-way", async () => {
    const stoppedRun = "The last run (Fill categories) stopped at 1 of 1. What it did is kept.";
    answers["POST /api/forms/approve"] = () => json(filed("c", { stoppedRun }));
    const user = await filledCard();
    await user.click(await button("Approve"));
    const card = within(await screen.findByRole("region", { name: "Missing Receipt Form" }));
    expect(await card.findByText(stoppedRun)).toBeTruthy();
    expect(screen.getByText(`${KIOSK_NAME}: ${FILED_SAYS} ${stoppedRun}`).getAttribute("role")).toBe("status");
  });

  it("goes on while the admin is elsewhere, says its end there, and is found on coming back", async () => {
    const user = await filledCard();
    const post = held();
    answers["POST /api/forms/approve"] = post.answer;
    await user.click(await button("Approve"));
    await user.click(screen.getByRole("link", { name: "Runs" }));
    inSheet(`row:${KIOSK}`, true);
    await post.send(filed("c"));
    expect(screen.getByText(`${KIOSK_NAME}: ${FILED_SAYS}`).getAttribute("role")).toBe("status");
    await user.click(screen.getByRole("link", { name: /^Months/ }));
    const apart = within(await screen.findByRole("region", { name: KIOSK_NAME }));
    expect(apart.getByText(FILED_SAYS)).toBeTruthy();
    await user.click(apart.getByRole("button", { name: "Show Line" }));
    expect(await button("Undo...")).toBeTruthy();
  });
});

describe("a form that isn't filed", () => {
  const answerWith = (body: object, status: number) => {
    answers["POST /api/forms/approve"] = () => json(body, status);
  };

  it("has the refusal beside its field, which has the focus and names it", async () => {
    const user = await filledCard();
    answerWith({ error: CANT_PRINT, field: "purpose" }, 422);
    await user.click(await button("Approve"));
    const purpose = await field("Purpose");
    await waitFor(() => expect(document.activeElement).toBe(purpose));
    expect(purpose.getAttribute("aria-invalid")).toBe("true");
    expect(document.getElementById(purpose.getAttribute("aria-describedby")!)!.textContent).toBe(CANT_PRINT);
    await user.type(purpose, "!");
    expect(screen.queryByText(CANT_PRINT)).toBeNull();
  });

  it("because the line changed is read again on a click, with what was typed kept and the new mark sent", async () => {
    const user = await filledCard();
    const approve = answers["POST /api/forms/approve"]!;
    answerWith({ error: CHANGED }, 409);
    await user.click(await button("Approve"));
    expect((await screen.findByRole("alert")).textContent).toBe(CHANGED);
    cards[`row:${KIOSK}`] = prepared(KIOSK, { mark: "new", paidBy: "transfer" });
    const again = within(screen.getByRole("region", { name: "Missing Receipt Form" }));
    await user.click(again.getByRole("button", { name: "Read Again" }));
    expect(await screen.findByText("Read again. Paid By is different now.")).toBeTruthy();
    await waitFor(() => expect(document.activeElement?.textContent).toBe("Missing Receipt Form"));
    expect((await field("Items")).value).toBe("Two folders");
    answers["POST /api/forms/approve"] = approve;
    await user.click(await button("Approve"));
    expect(sentTo("/api/forms/approve").at(-1)).toMatchObject({ mark: "new", items: "Two folders" });
  });

  it("whose line is gone from the page shows what was typed at the top, until the admin discards it", async () => {
    const user = await filledCard();
    lines = lines.filter((l) => l.vendor !== KIOSK);
    await user.click(screen.getAllByRole("button", { name: "Read Again" })[0]!);
    const apart = within(await screen.findByRole("region", { name: KIOSK_NAME }));
    expect(apart.getByText("Items: Two folders")).toBeTruthy();
    await user.click(apart.getByRole("button", { name: "Close" }));
    await user.click(within(await screen.findByRole("dialog", { name: DISCARD })).getByText("Discard"));
    expect(screen.queryByRole("region", { name: KIOSK_NAME })).toBeNull();
    expect(document.activeElement?.textContent).toBe("October 2026");
  });

  it("because it stopped half way says what is in, what isn't and what approving again does, with Undo", async () => {
    const user = await filledCard();
    const left = ["The form isn't on the bank line."];
    answerWith(
      { error: HALF_FILED, done: ['The form is in the folder "October".'], left, change: "c", problemId: "p1" },
      502,
    );
    await user.click(await button("Approve"));
    const alert = await screen.findByText(HALF_FILED);
    expect(reportsOffered()).toEqual(["/report-a-problem?problem=p1"]);
    await waitFor(() => expect(document.activeElement).toBe(alert));
    expect(screen.getByText('The form is in the folder "October".')).toBeTruthy();
    expect(screen.getByText(left[0]!)).toBeTruthy();
    expect(screen.getByText(/approving again makes a second one/)).toBeTruthy();
    expect(await button("Undo...")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Cancel" })).toBeNull();
    // Another line takes nothing of it away.
    await user.click(await button(CAFE));
    const apart = within(await screen.findByRole("region", { name: KIOSK_NAME }));
    expect(apart.getByText(HALF_FILED)).toBeTruthy();
    expect(reportsOffered()).toEqual(["/report-a-problem?problem=p1"]);
  });
});

describe("Preview", () => {
  const tab = () => ({
    ...{ closed: false, close: vi.fn(), location: { replace: vi.fn() } },
    document: { title: "", body: { textContent: "" } },
  });
  const opens = (it: ReturnType<typeof tab> | null) => {
    const open = vi.fn(() => it);
    vi.stubGlobal("open", open);
    return open;
  };
  const [create, revoke] = [vi.fn(() => "blob:made-up"), vi.fn()];
  beforeEach(() => {
    create.mockClear();
    revoke.mockClear();
    Object.assign(URL, { createObjectURL: create, revokeObjectURL: revoke });
  });

  it("opens its tab in the click itself, shows the PDF there, frees its address, and files nothing", async () => {
    const user = await filledCard();
    const [it, post] = [tab(), held()];
    const open = opens(it);
    answers["POST /api/forms/preview"] = post.answer;
    await user.click(await button("Preview"));
    expect(open).toHaveBeenCalledWith("", "_blank");
    expect(it.document.body.textContent).toBe("Making the preview...");
    expect(sentTo("/api/forms/preview")).toEqual([
      expect.objectContaining({ items: "Two folders", purpose: "Orientation week" }),
    ]);
    expect(sentTo("/api/forms/preview")[0]).not.toHaveProperty("mark");
    vi.useFakeTimers();
    await post.send("a made-up file");
    await act(() => vi.advanceTimersByTimeAsync(0));
    expect(it.location.replace).toHaveBeenCalledWith("blob:made-up");
    expect(revoke).not.toHaveBeenCalled();
    await act(() => vi.advanceTimersByTimeAsync(ADDRESS_MS));
    expect(revoke).toHaveBeenCalledWith("blob:made-up");
    expect([sentTo("/api/forms/approve"), reads()]).toEqual([[], 1]);
  });

  it("that is refused closes the tab again and says why beside the field", async () => {
    const user = await filledCard();
    const it = tab();
    opens(it);
    answers["POST /api/forms/preview"] = () => json({ error: CANT_PRINT, field: "purpose" }, 422);
    await user.click(await button("Preview"));
    expect(await screen.findByText(CANT_PRINT)).toBeTruthy();
    expect([it.close.mock.calls.length, create.mock.calls.length]).toEqual([1, 0]);
    await waitFor(async () => expect(document.activeElement).toBe(await field("Purpose")));
  });

  it("asks for nothing when the browser opens no tab, and says what to do", async () => {
    const user = await filledCard();
    opens(null);
    await user.click(await button("Preview"));
    expect((await screen.findByRole("alert")).textContent).toMatch(/^The browser didn't open a new tab/);
    expect(sentTo("/api/forms/preview")).toEqual([]);
  });
});

describe("several at once", () => {
  const PIANO = "Example Pianos";
  const nameOf = (vendor: string) => `${vendor}, 03.10.2026, €24.90`;
  const tick = (vendor: string) => screen.findByRole<HTMLInputElement>("checkbox", { name: nameOf(vendor) });
  const cardOf = (vendor: string) => screen.findByRole("region", { name: nameOf(vendor) });
  const fieldOf = (vendor: string, name: string) => field(`${name} ${nameOf(vendor)}`);

  beforeEach(() => {
    lines = [without(KIOSK), without(PIANO), without(CAFE), bankLine({ vendor: BOOKS })];
    cards[`row:${PIANO}`] = noForm(PIANO);
  });

  /** Ticks all three, out of order, and makes their forms: two have a card. */
  async function openCards(): Promise<UserEvent> {
    const user = userEvent.setup();
    render(<App />);
    for (const vendor of [CAFE, KIOSK, PIANO]) await user.click(await tick(vendor));
    await user.click(await button("Make Forms for 3 Lines"));
    await cardOf(KIOSK);
    return user;
  }
  async function fillBoth(user: UserEvent) {
    await user.type(await fieldOf(KIOSK, "Items"), "Two folders");
    await user.type(await fieldOf(CAFE, "Items"), "Coffee");
    await user.type(await fieldOf(KIOSK, "Purpose"), "Orientation week");
    await user.click(await button(`Copy to Empty Fields ${nameOf(KIOSK)}`));
  }

  it("ticks lines by their name without opening them, from the keyboard too", async () => {
    const user = userEvent.setup();
    render(<App />);
    const make = await button("Make Forms");
    expect(make.getAttribute("aria-disabled")).toBe("true");
    await user.click(make);
    expect(sentTo("/api/forms/prepare")).toEqual([]);
    (await tick(KIOSK)).focus();
    await user.keyboard(" ");
    expect((await tick(KIOSK)).checked).toBe(true);
    expect((await button(KIOSK)).getAttribute("aria-expanded")).toBe("false");
    expect(screen.getByText("1 line ticked.")).toBeTruthy();
    expect(screen.queryByRole("checkbox", { name: nameOf(BOOKS) })).toBeNull();
  });

  it("asks for them all at once, in the page's order, with the one over the limit apart", async () => {
    await openCards();
    expect(sentTo("/api/forms/prepare")).toEqual([
      { lines: [KIOSK, PIANO, CAFE].map((vendor) => ({ year: 2026, key: `row:${vendor}` })) },
    ]);
    expect(document.activeElement?.textContent).toBe("Missing Receipt Forms");
    const apart = within(screen.getByRole("region", { name: "No Form for These" }));
    expect([apart.getByText(nameOf(PIANO)), apart.getByText(OVER_LIMIT)]).toHaveLength(2);
    expect(screen.queryByRole("region", { name: nameOf(PIANO) })).toBeNull();
    expect(screen.queryByRole("region", { name: "Bank Lines" })).toBeNull();
    const primary = screen.getAllByRole("button").filter((b) => b.classList.contains("btn--primary"));
    expect(primary.map((b) => b.textContent)).toEqual(["Approve All"]);
  });

  it("copies what was typed on one to the others' empty fields, and says so", async () => {
    const user = await openCards();
    await fillBoth(user);
    expect((await fieldOf(CAFE, "Purpose")).value).toBe("Orientation week");
    expect((await fieldOf(CAFE, "Items")).value).toBe("Coffee");
    expect(screen.getByText("Copied to 1 other form.").getAttribute("role")).toBe("status");
    // The button keeps the focus.
    expect(document.activeElement).toBe(await button(`Copy to Empty Fields ${nameOf(KIOSK)}`));
  });

  it("files one after another, never two at once, and shows each result where its card is", async () => {
    const user = await openCards();
    await fillBoth(user);
    const [first, second] = [held(), held()];
    answers["POST /api/forms/approve"] = first.answer;
    await user.click(await button("Approve All"));
    await user.click(await button("Approve All"));
    expect(sentTo("/api/forms/approve").map((b) => keyOf(b!))).toEqual([`row:${KIOSK}`]);
    expect((await fieldOf(CAFE, "Items")).readOnly).toBe(true);
    answers["POST /api/forms/approve"] = second.answer;
    await first.send(filed("one"));
    expect(sentTo("/api/forms/approve").map((b) => keyOf(b!))).toEqual([`row:${KIOSK}`, `row:${CAFE}`]);
    expect(within(await cardOf(KIOSK)).getByText(FILED_SAYS)).toBeTruthy();
    expect(
      screen.getByText(`${nameOf(KIOSK)}: ${FILED_SAYS} ${nameOf(CAFE)}: Filing the form...`).getAttribute("role"),
    ).toBe("status");
    // The months are read once, when the last is done.
    expect(reads()).toBe(1);
    await second.send(filed("two"));
    expect(within(await cardOf(CAFE)).getByText(FILED_SAYS)).toBeTruthy();
    await waitFor(() => expect(reads()).toBe(2));
    expect(screen.queryByRole("button", { name: "Approve All" })).toBeNull();
    expect(screen.getByText("Both forms are filed.")).toBeTruthy();
    // Approve All is gone with the last one, so the focus goes to what came of that.
    expect(document.activeElement).toBe(within(await cardOf(CAFE)).getByText(FILED_SAYS));

    await user.click(await button("Back to October 2026"));
    expect(screen.queryByRole("dialog", { name: DISCARD })).toBeNull();
    expect(document.activeElement?.textContent).toMatch(/left/);
  });

  it("stops at the first that isn't filed: the filed one stays, and the rest keep what was typed", async () => {
    lines = [without(CAFE), without(KIOSK), without(BOOKS)];
    cards[`row:${BOOKS}`] = prepared(BOOKS);
    const approve = answers["POST /api/forms/approve"]!;
    answers["POST /api/forms/approve"] = (body) =>
      keyOf(body) === `row:${KIOSK}` ? json({ error: CANT_PRINT, field: "purpose" }, 422) : approve(body);
    const user = userEvent.setup();
    render(<App />);
    for (const vendor of [CAFE, KIOSK, BOOKS]) await user.click(await tick(vendor));
    await user.click(await button("Make Forms for 3 Lines"));
    await user.type(await fieldOf(BOOKS, "Items"), "Two folders");
    await user.type(await fieldOf(BOOKS, "Purpose"), "Orientation week");
    await user.click(await button(`Copy to Empty Fields ${nameOf(BOOKS)}`));
    await user.click(await button("Approve All"));

    expect(within(await cardOf(KIOSK)).getByText(CANT_PRINT)).toBeTruthy();
    expect(sentTo("/api/forms/approve").map((b) => keyOf(b!))).toEqual([`row:${CAFE}`, `row:${KIOSK}`]);
    expect(within(await cardOf(CAFE)).getByText(FILED_SAYS)).toBeTruthy();
    expect((await fieldOf(BOOKS, "Items")).value).toBe("Two folders");
    await waitFor(async () => expect(document.activeElement).toBe(await fieldOf(KIOSK, "Purpose")));
    expect(screen.getByText("1 of 3 forms is filed.")).toBeTruthy();

    answers["POST /api/forms/approve"] = approve;
    await user.click(await button("Approve All"));
    expect(await screen.findByText("All 3 forms are filed.")).toBeTruthy();
    expect(sentTo("/api/forms/approve")).toHaveLength(4);
  });

  it("sends none of the rest once the admin leaves and discards them", async () => {
    const user = await openCards();
    await fillBoth(user);
    const post = held();
    answers["POST /api/forms/approve"] = post.answer;
    await user.click(await button("Approve All"));
    await user.click(screen.getByRole("link", { name: "Runs" }));
    const dialog = within(await screen.findByRole("dialog", { name: DISCARD }));
    await user.click(dialog.getByRole("button", { name: "Discard" }));
    await post.send(filed("one"));
    expect(sentTo("/api/forms/approve")).toHaveLength(1);
    expect(screen.getByText(`${nameOf(KIOSK)}: ${FILED_SAYS}`).getAttribute("role")).toBe("status");
  });

  it("sends nothing more while it asks, and goes on with the rest once the admin keeps them", async () => {
    const user = await openCards();
    await fillBoth(user);
    const post = held();
    const approve = answers["POST /api/forms/approve"]!;
    answers["POST /api/forms/approve"] = post.answer;
    await user.click(await button("Approve All"));
    await user.click(screen.getByRole("link", { name: "Runs" }));
    const dialog = within(await screen.findByRole("dialog", { name: DISCARD }));
    answers["POST /api/forms/approve"] = approve;
    await post.send(filed("one"));
    expect(sentTo("/api/forms/approve")).toHaveLength(1);
    await user.click(dialog.getByRole("button", { name: "Keep It" }));
    expect(await screen.findByText("Both forms are filed.")).toBeTruthy();
    expect(sentTo("/api/forms/approve")).toHaveLength(2);
  });

  it("moves a card that can have no form after Read Again to the others, with the focus", async () => {
    const user = await openCards();
    await fillBoth(user);
    answers["POST /api/forms/approve"] = () => json({ error: CHANGED }, 409);
    await user.click(await button("Approve All"));
    await within(await cardOf(KIOSK)).findByText(CHANGED);
    cards[`row:${KIOSK}`] = noForm(KIOSK);
    await user.click(await button(`Read Again ${nameOf(KIOSK)}`));
    const apart = within(screen.getByRole("region", { name: "No Form for These" }));
    expect(await apart.findByText(nameOf(KIOSK))).toBeTruthy();
    expect(apart.getByText("Items: Two folders")).toBeTruthy();
    expect(document.activeElement?.textContent).toBe("No Form for These");
  });

  it("asks before the cards are closed with something typed, and keeps the ticks", async () => {
    const user = await openCards();
    await user.click(await button("Back to October 2026"));
    expect((await tick(KIOSK)).checked).toBe(true);
    await user.click(await button("Make Forms for 3 Lines"));
    await user.type(await fieldOf(KIOSK, "Items"), "Two folders");
    await user.click(await button("Back to October 2026"));
    const dialog = within(await screen.findByRole("dialog", { name: DISCARD }));
    await user.click(dialog.getByRole("button", { name: "Keep It" }));
    expect((await fieldOf(KIOSK, "Items")).value).toBe("Two folders");
  });

  it("says once why the cards couldn't be read, and Try Again asks for them all", async () => {
    const prepare = answers["POST /api/forms/prepare"]!;
    answers["POST /api/forms/prepare"] = () => json({ error: "Couldn't work out the form.", problemId: "p2" }, 502);
    const user = userEvent.setup();
    render(<App />);
    await user.click(await tick(KIOSK));
    await user.click(await tick(CAFE));
    await user.click(await button("Make Forms for 2 Lines"));
    expect((await screen.findByRole("alert")).textContent).toBe("Couldn't work out the form.");
    expect(reportsOffered()).toEqual(["/report-a-problem?problem=p2"]);
    answers["POST /api/forms/prepare"] = prepare;
    await user.click(await button("Try Again"));
    expect(document.activeElement?.textContent).toBe("Missing Receipt Forms");
    expect(await cardOf(KIOSK)).toBeTruthy();
    expect(await cardOf(CAFE)).toBeTruthy();
  });
});

describe("leaving with something typed", () => {
  const answerIt = async (user: UserEvent, name: "Keep It" | "Discard") => {
    await user.click(within(await screen.findByRole("dialog", { name: DISCARD })).getByRole("button", { name }));
  };

  it.each([
    ["the sidebar", () => screen.getByRole("link", { name: "Runs" }), "Runs"],
    ["Show All Months", () => screen.getByRole("button", { name: "Show All Months" }), "Months"],
  ])("by %s asks first, and goes only once the admin says so", async (_by, link, title) => {
    const user = await filledCard();
    await user.click(link());
    await answerIt(user, "Keep It");
    expect(screen.getByRole("heading", { name: "October 2026", level: 1 })).toBeTruthy();
    expect((await field("Items")).value).toBe("Two folders");
    await user.click(link());
    await answerIt(user, "Discard");
    expect(await screen.findByRole("heading", { name: title, level: 1 })).toBeTruthy();
  });

  it("by Quit asks first, and the app quits only once the admin says so", async () => {
    answers["POST /api/quit"] = () => new Response(null, { status: 202 });
    const user = await filledCard();
    await user.click(await button("Quit"));
    await answerIt(user, "Keep It");
    expect([sentTo("/api/quit").length, (await field("Items")).value]).toEqual([0, "Two folders"]);
    await user.click(await button("Quit"));
    await answerIt(user, "Discard");
    await vi.waitFor(() => expect(sentTo("/api/quit")).toHaveLength(1));
  });

  it("by the browser's Back asks first, with the page and its address still there", async () => {
    window.history.replaceState(null, "", "/");
    const user = userEvent.setup();
    render(<App />);
    await user.click(await button("October 2026"));
    await user.click(await button(KIOSK));
    await user.click(await button("Lost"));
    await user.type(await field("Items"), "Two folders");
    act(() => window.history.back());
    await screen.findByRole("dialog", { name: DISCARD });
    expect(window.location.search).toBe("?month=2026-10");
    await answerIt(user, "Keep It");
    expect((await field("Items")).value).toBe("Two folders");
    act(() => window.history.back());
    await answerIt(user, "Discard");
    expect(await screen.findByRole("heading", { name: "Months", level: 1 })).toBeTruthy();
    expect(window.location.search).toBe("");
  });

  it("by closing the window asks first, and not once it is filed", async () => {
    const user = await filledCard();
    const leaves = () => window.dispatchEvent(new Event("beforeunload", { cancelable: true }));
    expect(leaves()).toBe(false);
    await user.click(await button("Approve"));
    await screen.findByText(FILED_SAYS);
    expect(leaves()).toBe(true);
  });

  it("isn't asked with nothing typed, nor for another line, whose card keeps it", async () => {
    const user = await openLine(KIOSK);
    await user.click(await button("Lost"));
    await field("Items");
    await user.click(await button("Cancel"));
    expect(screen.queryByRole("textbox", { name: "Items" })).toBeNull();
    await user.click(await button("Lost"));
    await user.type(await field("Items"), "Two folders");
    await user.click(await button(CAFE));
    await user.click(await button(KIOSK));
    expect((await field("Items")).value).toBe("Two folders");
    await user.click(await button("Cancel"));
    await answerIt(user, "Discard");
    expect(screen.queryByRole("textbox", { name: "Items" })).toBeNull();
    expect(document.activeElement?.textContent).toBe("No receipt for this payment?");
  });
});

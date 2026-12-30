// Label, Dismiss and Reopen in the browser's place (jsdom), in the whole app: what each click asks for and sends, that it
// can't be sent twice, where its result and the focus go, that it goes on while the admin is elsewhere, and what is read
// again. What it says is app-item-panel.test.ts's, on Node. Made-up data only.

import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ClosedItemView, ItemDetail, ItemView, MonthsView, UndoPreview } from "../src/app/api";
import { App } from "../src/app/web/App";
import { ITEM_WORDS } from "../src/app/web/item-panel";
import { reportsOffered } from "./helpers/reports-offered";
import { bankLine, closedItem, detailOf, item, lineDetail, octoberView, onLine } from "./helpers/month-items";
import { FILING, filingUnderWay } from "./helpers/filing-under-way";

const [ASK, WAITING] = ["Ask Someone", "Waiting for the Vendor"];
const COMES_BACK = "A dismissed item comes back only if it changes.";
const CHANGED = "This item has changed. Here is how it is now.";
const GONE = "This item is no longer open.";

const books = bankLine({ vendor: "Example Books", state: "needs-you", receipt: { kind: "none" } });
const kiosk = bankLine({ vendor: "Example Kiosk", state: "needs-you" });
const MISSING = onLine(1, books, { id: "missing" });
const PROPOSAL = onLine(2, kiosk, { id: "proposal", kind: 9, kindName: "Recheck Proposal" }, { missingReceipt: false });
const SCAN = item({ id: "scan", what: "A faint scan" });
const SHARING = item({ id: "sharing", about: "permission", what: "A shared folder", month: null });
const KIOSK_NAME = PROPOSAL.what;
const DISMISSED = closedItem({ id: "proposal", what: KIOSK_NAME });
const FILED = closedItem({ id: "filed", state: "closed", what: "A filed scan", how: "Filed in a run", because: "" });
const PREVIEW: UndoPreview = {
  entry: null,
  undo: [{ what: "Filed the receipt for Example Bakery", effect: "Clears Receipt" }],
  kept: [{ what: "Marked Example Cafe", because: "Changed by hand" }],
  confirm: "Undo Change",
  nothing: null,
  digest: "digest-1",
};

type Answer = () => Response | Promise<Response>;
let open: ItemView[];
let closed: ClosedItemView[];
/** What each item can do beside a label for an open one, and Reopen for one that is over. */
let offers: Record<string, Partial<ItemDetail["offers"]>>;
let answers: Record<string, Answer>;
let asked: { path: string; method: string; body?: unknown }[];

const view = (): MonthsView =>
  octoberView({
    lines: [books, kiosk],
    open,
    items: { noMonth: open.includes(SHARING) ? "1 item is in no month." : null },
  });
const json = (body: unknown, status = 200) => Response.json(body, { status });

beforeEach(() => {
  asked = [];
  open = [MISSING, PROPOSAL, SCAN];
  closed = [FILED];
  offers = { proposal: { dismiss: true }, sharing: { dismiss: true } };
  answers = {
    "GET /api/setup": () => json({ step: "ready" }),
    "GET /api/about": () => json({ version: "0.1.0", update: null, unreachable: false }),
    "GET /api/lock": () => json({ state: "free" }),
    "GET /api/runs/current": () => json(null),
    "GET /api/amazon": () => json({ state: "signed-in", runRefused: null }),
    "GET /api/log": () => json({ state: "ready", entries: [], more: false, last: null, logUrl: null }),
    "GET /api/months": () => json(view()),
    "GET /api/items/closed?month=2026-10": () => json({ month: "October 2026", closed }),
  };
  vi.stubGlobal(
    "fetch",
    vi.fn(async (path: string, init?: RequestInit) => {
      const method = init?.method ?? "GET";
      const body = typeof init?.body === "string" ? (JSON.parse(init.body) as unknown) : undefined;
      asked.push({ path, method, body });
      const answer = answers[`${method} ${path}`];
      if (answer !== undefined) return answer();
      const line = [books, kiosk].find((l) => path === `/api/lines/${encodeURIComponent(l.key!)}`);
      if (line) return json(lineDetail(line));
      const id = method === "GET" ? /^\/api\/items\/(.+)$/.exec(path)?.[1] : undefined;
      if (id === undefined) throw new Error(`Nothing answers ${method} ${path}`);
      const found = open.find((i) => i.id === id) ?? closed.find((i) => i.id === id);
      return found ? json(detailOf(found, isOver(found) ? {} : offers[id])) : json({ error: GONE }, 404);
    }),
  );
  window.history.replaceState(null, "", "/?month=2026-10");
});
afterEach(() => {
  vi.unstubAllGlobals();
  window.history.replaceState(null, "", "/");
});

const isOver = (i: ItemView | ClosedItemView) => i.state === "closed" || i.state === "dismissed";
const count = (path: string) => asked.filter((a) => a.path === path && a.method === "GET").length;
const posts = () => asked.filter((a) => a.method === "POST").map(({ path, body }) => [path, body]);
const button = (name: string) => screen.findByRole<HTMLButtonElement>("button", { name });
const gone = (name: string) => expect(screen.queryByRole("button", { name })).toBeNull();
/** What an opened item says and what can be done with it. */
const panel = (name: string) => screen.findByRole("group", { name });
/** The item left its bank line, which stays. */
const noPanel = (name: string) => expect(screen.queryByRole("group", { name })).toBeNull();
const focused = () => document.activeElement?.textContent;
/** An answer the test sends when it wants to. */
function held() {
  let send!: (res: Response) => void;
  const answer = () => new Promise<Response>((resolve) => (send = resolve));
  return { answer, send: (body: unknown, status = 200) => act(async () => send(json(body, status))) };
}

/** Opens October and, on it, the item with this button. */
async function openItem(name: string) {
  const user = userEvent.setup();
  render(<App />);
  await user.click(await button(name));
  return user;
}
async function openClosed(name: string) {
  const user = await openItem("Closed Items");
  await user.click(await button(name));
  return user;
}

describe("an opened item", () => {
  it("is asked for when it is opened, not before, and has only the buttons the server offers", async () => {
    const user = userEvent.setup();
    render(<App />);
    await user.click(await button("Example Books"));
    expect(await button(ASK)).toBeTruthy();
    gone("Dismiss...");
    gone("Reopen...");
    expect(asked.filter((a) => a.path.startsWith("/api/items/")).map((a) => a.path)).toEqual(["/api/items/missing"]);

    await user.click(await button("Example Kiosk"));
    expect(await button("Dismiss...")).toBeTruthy();
    expect(posts()).toEqual([]);
  });

  it("that couldn't be read says why, and is asked for again", async () => {
    answers["GET /api/items/missing"] = () => json({ error: "Couldn't read the sheet.", problemId: "p1" }, 502);
    const user = await openItem("Example Books");
    expect((await screen.findByRole("alert")).textContent).toBe("Couldn't read the sheet.");
    expect(reportsOffered()).toEqual(["/report-a-problem?problem=p1"]);
    delete answers["GET /api/items/missing"];
    await user.click(await button("Try Again"));
    expect(await button(ASK)).toBeTruthy();
  });

  it("that is gone says so, at the top once the page has read the months again without it", async () => {
    answers["GET /api/items/scan"] = () => {
      open = [MISSING, PROPOSAL];
      return json({ error: GONE }, 404);
    };
    const user = await openItem("A faint scan");
    const apart = await screen.findByRole("region", { name: "A faint scan" });
    expect(within(apart).getByRole("alert").textContent).toBe(GONE);
    gone("A faint scan");
    await user.click(within(apart).getByRole("button", { name: "Close" }));
    expect(screen.queryByText(GONE)).toBeNull();
    expect(focused()).toBe("October 2026");
  });

  it("that the server has another way than the page is shown as it is now, and the page is read again", async () => {
    answers["GET /api/items/missing"] = () => {
      open = [{ ...MISSING, label: WAITING }, PROPOSAL, SCAN];
      return json(detailOf(open[0]!));
    };
    await openItem("Example Books");
    expect((await button(WAITING)).getAttribute("aria-pressed")).toBe("true");
    await waitFor(() => expect(count("/api/months")).toBe(2));
    expect(within((await button("Example Books")).closest("tr")!).getByText(WAITING)).toBeTruthy();
  });
});

describe("an item opened again after the page was read again", () => {
  it("keeps what the page read, while it is asked for and when that fails", async () => {
    const user = await openItem("Example Books");
    await button(ASK);
    await user.click(await button("Example Books"));
    open = [{ ...MISSING, label: WAITING }, PROPOSAL, SCAN];
    await user.click(await button("Read Again"));
    const row = within((await button("Example Books")).closest("tr")!);
    expect(await row.findByText(WAITING)).toBeTruthy();

    const get = held();
    answers["GET /api/items/missing"] = get.answer;
    await user.click(await button("Example Books"));
    expect(row.getByText(WAITING)).toBeTruthy();
    await get.send({ error: "Couldn't read the sheet." }, 502);
    expect(await screen.findByText("Couldn't read the sheet.")).toBeTruthy();
    expect(row.getByText(WAITING)).toBeTruthy();
  });
});

describe("while a receipt is still being saved", () => {
  it("can still get a label, which is sent at once", async () => {
    answers["POST /api/items/missing/label"] = () => json({ saved: true });
    const { user } = await filingUnderWay(<App />, answers, /^Months/);
    await user.click(await button("Example Books"));
    await user.click(await button(ASK));
    expect(posts().map(([path]) => path)).toEqual([FILING, "/api/items/missing/label"]);
  });
});

describe("a bank line with a second item", () => {
  it("opens each on its own, and dismisses the one that shows", async () => {
    const also = [{ id: "second", kind: 11, kindName: "Possible Duplicate" }];
    const line = { ...PROPOSAL, also };
    const second = {
      ...{ ...line, id: "second", kind: 11, kindName: "Possible Duplicate" },
      also: [{ id: "proposal", kind: 9, kindName: "Recheck Proposal" }],
    };
    open = [MISSING, line, SCAN];
    answers["GET /api/items/second"] = () => json(detailOf(second, { dismiss: true }));
    answers["POST /api/items/second/dismiss"] = () => {
      open = [MISSING, PROPOSAL, SCAN];
      closed = [closedItem({ id: "second", kindName: "Possible Duplicate", what: KIOSK_NAME })];
      delete answers["GET /api/items/second"];
      return json({ saved: true });
    };
    const user = await openItem("Example Kiosk");
    const items = within(await screen.findByRole("group", { name: "Items on This Bank Line" }));
    expect(items.getAllByRole("button").map((b) => [b.textContent, b.getAttribute("aria-pressed")])).toEqual([
      ["Recheck Proposal", "true"],
      ["Possible Duplicate", "false"],
    ]);

    await user.click(items.getByRole("button", { name: "Possible Duplicate" }));
    await user.click(await button("Dismiss..."));
    await user.keyboard("It was paid twice");
    await user.click(await button("Dismiss"));

    expect(posts()).toEqual([["/api/items/second/dismiss", { because: "It was paid twice", seen: "seen-1" }]]);
    const apart = within(await screen.findByRole("region", { name: KIOSK_NAME }));
    expect(apart.getByText("Possible Duplicate")).toBeTruthy();
    expect((await button("Example Kiosk")).getAttribute("aria-expanded")).toBe("true");
    // The same line told from its other item isn't a change, so the page was read again for the dismissal alone.
    expect(count("/api/months")).toBe(2);
  });
});

describe("a click that went wrong", () => {
  const error = "The app couldn't reach Google. Nothing was changed.";

  it("is announced on another page, and stays on its item after a click on the next", async () => {
    const post = held();
    answers["POST /api/items/missing/label"] = post.answer;
    const user = await openItem("Example Books");
    await user.click(await button(ASK));
    await user.click(screen.getByRole("link", { name: "Runs" }));
    await post.send({ error, saved: false }, 502);
    expect((await screen.findByText(`${MISSING.what}: ${error}`)).getAttribute("role")).toBe("status");

    answers["POST /api/items/scan/label"] = () => json({ saved: true });
    await user.click(screen.getByRole("link", { name: /^Months/ }));
    await user.click(await button("A faint scan"));
    const slip = within(await panel("A faint scan"));
    await user.click(await slip.findByRole("button", { name: ASK }));
    expect(await slip.findByText(/^Saved\./)).toBeTruthy();

    const apart = within(await screen.findByRole("region", { name: MISSING.what }));
    expect(apart.getByRole("alert").textContent).toBe(error);
    await user.click(apart.getByRole("button", { name: "Close" }));
    expect(screen.queryByText(error)).toBeNull();
  });

  it("is said once on its own page", async () => {
    answers["POST /api/items/missing/label"] = () => json({ error, saved: false }, 502);
    const user = await openItem("Example Books");
    await user.click(await button(ASK));
    await screen.findByRole("alert");
    expect(screen.getAllByText(new RegExp(error))).toHaveLength(1);
  });

  it("with no answer says that it isn't known whether it was saved, and reads the item again", async () => {
    answers["POST /api/items/missing/label"] = () => {
      open = [{ ...MISSING, label: ASK }, PROPOSAL, SCAN];
      throw new TypeError("Failed to fetch");
    };
    const user = await openItem("Example Books");
    await user.click(await button(ASK));
    expect((await screen.findByRole("alert")).textContent).toMatch(/it isn't known whether this was saved/);
    await waitFor(async () => expect((await button(ASK)).getAttribute("aria-pressed")).toBe("true"));
    expect(count("/api/items/missing")).toBe(2);
  });
});

describe("a label", () => {
  it("is saved in place: it says that it is working, can't be sent twice, keeps the focus, and shows on the line", async () => {
    const post = held();
    answers["POST /api/items/missing/label"] = post.answer;
    const user = await openItem("Example Books");
    const ask = await button(ASK);
    await user.click(ask);

    expect(screen.getAllByText("Saving the label...").map((e) => e.getAttribute("role"))).toEqual(["status", null]);
    expect(ask.getAttribute("aria-disabled")).toBe("true");
    expect(screen.queryByText(/Label is unavailable/)).toBeNull();
    await user.click(await button(WAITING));
    await user.click(ask);
    expect(posts()).toEqual([["/api/items/missing/label", { label: ASK, seen: "seen-1" }]]);

    open = [{ ...MISSING, label: ASK }, PROPOSAL, SCAN];
    await post.send({ saved: true });

    expect(await screen.findByText(`Saved. Its label is ${ASK} now.`)).toBeTruthy();
    // For a screen reader, on whichever page.
    expect(screen.getByText(`${MISSING.what}: Saved. Its label is ${ASK} now.`).getAttribute("role")).toBe("status");
    await waitFor(() => expect(count("/api/months")).toBe(2));
    expect(within((await button("Example Books")).closest("tr")!).getByText(ASK)).toBeTruthy();
    expect(document.activeElement).toBe(await button(ASK));
    expect((await button(ASK)).getAttribute("aria-pressed")).toBe("true");
    expect((await button("Example Books")).getAttribute("aria-expanded")).toBe("true");
  });

  it("is taken off with No Label", async () => {
    open = [{ ...MISSING, label: ASK }];
    answers["POST /api/items/missing/label"] = () => {
      open = [MISSING];
      return json({ saved: true });
    };
    const user = await openItem("Example Books");
    await user.click(await button("No Label"));
    expect(screen.getByText(ITEM_WORDS.labelHint)).toBeTruthy();
    expect(await screen.findByText("Saved. It has no label now.")).toBeTruthy();
    expect(posts()).toEqual([["/api/items/missing/label", { label: "", seen: "seen-1" }]]);
  });

  it("that failed says so in the server's words, and can be sent again", async () => {
    const error = "The app couldn't reach Google. Nothing was changed.";
    answers["POST /api/items/missing/label"] = () => json({ error, saved: false, problemId: "p1" }, 502);
    const user = await openItem("Example Books");
    await user.click(await button(ASK));
    expect((await screen.findByRole("alert")).textContent).toBe(error);
    expect(reportsOffered()).toEqual(["/report-a-problem?problem=p1"]);
    // It may have been saved all the same, so the item and the page are read again.
    await waitFor(() => expect([count("/api/items/missing"), count("/api/months")]).toEqual([2, 2]));
    answers["POST /api/items/missing/label"] = () => json({ saved: true });
    await waitFor(async () => expect((await button(ASK)).getAttribute("aria-disabled")).toBeNull());
    await user.click(await button(ASK));
    expect(await screen.findByText(/^Saved\./)).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(reportsOffered()).toEqual([]);
  });

  it("goes on when the admin leaves the page: they come back to it going, then to its result", async () => {
    const post = held();
    answers["POST /api/items/missing/label"] = post.answer;
    const user = await openItem("Example Books");
    await user.click(await button(ASK));
    await user.click(screen.getByRole("link", { name: "Runs" }));
    expect(screen.getByText("Saving the label...").getAttribute("role")).toBe("status");
    await user.click(screen.getByRole("link", { name: /^Months/ }));

    // The line was closed with the page, so its item stands at the top.
    const apart = () => screen.findByRole("region", { name: MISSING.what });
    expect(within(await apart()).getByText("Saving the label...")).toBeTruthy();
    await user.click(await button("Example Books"));
    expect(within(await panel("Example Books")).getByText("Saving the label...")).toBeTruthy();
    expect(screen.queryByRole("region", { name: MISSING.what })).toBeNull();

    await user.click(screen.getByRole("link", { name: "Runs" }));
    open = [{ ...MISSING, label: ASK }, PROPOSAL, SCAN];
    await post.send({ saved: true });
    await user.click(screen.getByRole("link", { name: /^Months/ }));
    expect(within(await apart()).getByText(`Saved. Its label is ${ASK} now.`)).toBeTruthy();
    expect(posts()).toHaveLength(1);
  });
});

describe("a dismissal", () => {
  it("asks why, sends the reason, and stays in view when the item leaves the page", async () => {
    const post = held();
    answers["POST /api/items/proposal/dismiss"] = post.answer;
    const user = await openItem("Example Kiosk");
    await user.click(await button("Dismiss..."));
    const why = screen.getByLabelText("Why does nothing need doing?");
    expect(document.activeElement).toBe(why);
    expect(screen.getByText(COMES_BACK)).toBeTruthy();
    // Without a reason it sends nothing, and says what is missing.
    await user.click(await button("Dismiss"));
    expect(posts()).toEqual([]);
    const needs = screen.getByText("Say why before you dismiss it.");
    expect((await button("Dismiss")).getAttribute("aria-describedby")).toBe(needs.id);
    await user.type(why, "The vendor is right");
    await user.click(await button("Dismiss"));
    expect(posts()).toEqual([["/api/items/proposal/dismiss", { because: "The vendor is right", seen: "seen-1" }]]);

    open = [MISSING, SCAN];
    closed = [DISMISSED, FILED];
    await post.send({ saved: true });

    const apart = within(await screen.findByRole("region", { name: KIOSK_NAME }));
    expect(apart.getByText("Dismissed. It's under Closed Items.")).toBe(document.activeElement);
    expect(apart.getByText("The vendor is right")).toBeTruthy();
    expect(await apart.findByRole("button", { name: "Reopen..." })).toBeTruthy();
    noPanel("Example Kiosk");
  });

  it("can be cancelled, from the keyboard too, and gives the focus back", async () => {
    const user = await openItem("Example Kiosk");
    (await button("Dismiss...")).focus();
    await user.keyboard("{Enter}");
    await user.keyboard("Never mind");
    await user.tab();
    await user.tab();
    expect(focused()).toBe("Cancel");
    await user.keyboard("{Enter}");
    expect(document.activeElement).toBe(await button("Dismiss..."));
    expect(posts()).toEqual([]);
  });

  it("whose item is closed by something else keeps the reason that was typed in view, until Close", async () => {
    const user = await openItem("Example Kiosk");
    await user.click(await button("Dismiss..."));
    await user.keyboard("The vendor is right");
    // As a save of the line's Category does, which closes a rule's proposal for it.
    open = [MISSING, SCAN];
    await user.click(await button("Read Again"));
    const apart = within(await screen.findByRole("region", { name: KIOSK_NAME }));
    expect(apart.getByRole("alert").textContent).toMatch(/no longer open.*"The vendor is right"$/);
    noPanel("Example Kiosk");
    await user.click(apart.getByRole("button", { name: "Close" }));
    expect(screen.queryByText(/The vendor is right/)).toBeNull();
  });

  it("that the server refuses keeps the reason to put right", async () => {
    const error = "Say why in 500 characters or fewer.";
    answers["POST /api/items/proposal/dismiss"] = () => json({ error }, 422);
    const user = await openItem("Example Kiosk");
    await user.click(await button("Dismiss..."));
    await user.keyboard("Too long");
    await user.click(await button("Dismiss"));
    expect((await screen.findByRole("alert")).textContent).toBe(error);
    expect(screen.getByDisplayValue("Too long")).toBeTruthy();
  });

  it("works for an item in no month, on Months", async () => {
    window.history.replaceState(null, "", "/");
    open = [SHARING];
    answers["POST /api/items/sharing/dismiss"] = () => {
      open = [];
      closed = [closedItem({ id: "sharing", what: "A shared folder", month: null })];
      return json({ saved: true });
    };
    const user = await openItem("A shared folder");
    await user.click(await button("Dismiss..."));
    await user.keyboard("The admin shared it");
    await user.click(await button("Dismiss"));
    const apart = within(await screen.findByRole("region", { name: "A shared folder" }));
    expect(apart.getByText("Dismissed.")).toBeTruthy();
    expect(await apart.findByRole("button", { name: "Reopen..." })).toBeTruthy();
  });
});

describe("an item that isn't as the screen showed it", () => {
  it("is shown as it is now, and says so", async () => {
    answers["POST /api/items/missing/label"] = () => {
      open = [{ ...MISSING, label: WAITING }, PROPOSAL, SCAN];
      return json({ error: "Read it again.", item: { ...detailOf(open[0]!), seen: "seen-2" } }, 409);
    };
    const user = await openItem("Example Books");
    await user.click(await button(ASK));
    expect((await screen.findByRole("alert")).textContent).toBe(CHANGED);
    expect((await button(WAITING)).getAttribute("aria-pressed")).toBe("true");
    await waitFor(() => expect(count("/api/months")).toBe(2));

    await user.click(await button(ASK));
    expect(posts().at(-1)).toEqual(["/api/items/missing/label", { label: ASK, seen: "seen-2" }]);
  });

  it("that is gone says that, and the page is read again", async () => {
    answers["POST /api/items/proposal/label"] = () => {
      open = [MISSING, SCAN];
      return json({ error: "Read it again.", item: null }, 409);
    };
    const user = await openItem("Example Kiosk");
    await user.click(await button(ASK));
    const apart = await screen.findByRole("region", { name: KIOSK_NAME });
    expect(within(apart).getByRole("alert").textContent).toBe(GONE);
    expect(
      within(apart)
        .getAllByRole("button")
        .map((b) => b.textContent),
    ).toEqual(["Close"]);
    noPanel("Example Kiosk");
  });
});

describe("while nothing can be done", () => {
  it.each([
    // The banner says which run.
    [{ state: "held", ours: false, banner: "A run is going: Filing." }, "A run is going."],
    [{ state: "unavailable", message: "Signer: Fill in its Value." }, "Signer: Fill in its Value."],
  ])("each button is unavailable and says why: %o", async (lock, reason) => {
    answers["GET /api/lock"] = () => json(lock);
    const user = await openItem("Example Kiosk");
    const dismiss = await button("Dismiss...");
    const why = await screen.findByText(`Label and Dismiss are unavailable. ${reason}`);
    for (const b of [dismiss, await button(ASK)]) {
      expect([b.getAttribute("aria-disabled"), b.getAttribute("aria-describedby")]).toEqual(["true", why.id]);
      await user.click(b);
    }
    await user.click(await button("Closed Items"));
    await user.click(await button("A filed scan"));
    expect(await screen.findByText(`Reopen is unavailable. ${reason}`)).toBeTruthy();
    await user.click(await button("Reopen..."));
    expect(posts()).toEqual([]);
    gone("Cancel");
  });

  it("a click on its way holds back an undo on the Runs page, and an undo on its way holds back the buttons", async () => {
    const change = { id: "c1", time: "18:01", what: "Marked Shop 1", why: "", undone: null, noUndo: null };
    const entry = { id: "r1", kind: "run", what: "Mark rows", when: "", who: "", ended: "Marked 1 row", tags: [] };
    const last = { entry, lines: [{ kind: "change", ...change }], nothingAfter: 0, noUndo: null, undoStopped: null };
    answers["GET /api/log"] = () => json({ state: "ready", entries: [entry], more: false, last, logUrl: null });
    answers["GET /api/undo/changes/c1"] = () => json(PREVIEW);
    const [label, undo] = [held(), held()];
    answers["POST /api/items/missing/label"] = label.answer;
    answers["POST /api/undo/changes/c1"] = undo.answer;
    const user = await openItem("Example Books");
    await user.click(await button(ASK));

    await user.click(screen.getByRole("link", { name: "Runs" }));
    expect(await screen.findByText("Undo is unavailable. The app is still busy with your last click.")).toBeTruthy();
    expect((await button("Undo: Marked Shop 1")).disabled).toBe(true);
    await label.send({ saved: true });
    await user.click(await button("Undo: Marked Shop 1"));
    await user.click(await button("Undo Change"));

    await user.click(screen.getByRole("link", { name: /^Months/ }));
    await user.click(await button("Example Books"));
    expect(await screen.findByText("Label is unavailable. The app is still undoing a change.")).toBeTruthy();
  });

  it("a click that a run was in the way of says so, and the reason shows at once", async () => {
    const error = "A run is going on another Mac.";
    answers["POST /api/items/missing/label"] = () => {
      answers["GET /api/lock"] = () => json({ state: "held", ours: false, banner: error });
      return json({ error, runGoing: true }, 409);
    };
    const user = await openItem("Example Books");
    await user.click(await button(ASK));
    expect(await screen.findByText("Label is unavailable. A run is going.")).toBeTruthy();
    await waitFor(() => expect(count("/api/months")).toBe(2));
    expect(screen.getByRole("alert").textContent).toBe(error);
  });

  it("the words of a run that was in the way go once it is over and the page has read again", async () => {
    answers["POST /api/items/missing/label"] = () =>
      json({ error: "A run is going on another Mac.", runGoing: true }, 409);
    const user = await openItem("Example Books");
    await user.click(await button(ASK));
    // By the time the lock is read again, that run is over.
    await waitFor(() => expect(count("/api/months")).toBe(2));
    await waitFor(() => expect(screen.queryByText(/A run is going/)).toBeNull());
    await waitFor(async () => expect((await button(ASK)).getAttribute("aria-disabled")).toBeNull());
  });
});

describe("the month's closed items", () => {
  it("are read when the fold is opened, in the server's order, and again when the months are", async () => {
    closed = [DISMISSED, FILED];
    open = [MISSING, SCAN];
    const path = "/api/items/closed?month=2026-10";
    const user = userEvent.setup();
    render(<App />);
    const fold = await button("Closed Items");
    expect(count(path)).toBe(0);
    await user.click(fold);
    const list = within(await screen.findByRole("region", { name: "Closed Items" }));
    expect((await list.findAllByRole("row")).slice(1).map((r) => within(r).getByRole("button").textContent)).toEqual([
      KIOSK_NAME,
      "A filed scan",
    ]);
    for (const words of ["Dismissed", "The vendor is right", "Filed in a run"])
      expect(list.getByText(words)).toBeTruthy();
    await user.click(await button("Read Again"));
    await waitFor(() => expect(count(path)).toBe(2));
  });

  it("are the newest read's, also when an older one is answered after it", async () => {
    const path = "GET /api/items/closed?month=2026-10";
    const [older, newer] = [held(), held()];
    answers[path] = older.answer;
    const user = await openItem("Closed Items");
    answers[path] = newer.answer;
    await user.click(await button("Read Again"));
    await waitFor(() => expect(count("/api/items/closed?month=2026-10")).toBe(2));

    await newer.send({ month: "October 2026", closed: [FILED] });
    await older.send({ month: "October 2026", closed: [closedItem({ id: "old", what: "An older answer" })] });

    expect(await button("A filed scan")).toBeTruthy();
    gone("An older answer");
  });

  it("that couldn't be read say why, and are asked for again", async () => {
    const path = "GET /api/items/closed?month=2026-10";
    const answer = answers[path]!;
    answers[path] = () => json({ error: "Couldn't read the tool spreadsheet.", problemId: "p1" }, 502);
    const user = await openItem("Closed Items");
    expect((await screen.findByRole("alert")).textContent).toBe("Couldn't read the tool spreadsheet.");
    expect(reportsOffered()).toEqual(["/report-a-problem?problem=p1"]);
    answers[path] = answer;
    await user.click(await button("Try Again"));
    expect(await button("A filed scan")).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
  });
});

describe("a reopening", () => {
  it("of a dismissed item asks first, then opens it where it is again", async () => {
    closed = [DISMISSED];
    open = [MISSING, SCAN];
    answers["POST /api/items/proposal/reopen"] = () => {
      closed = [];
      open = [MISSING, PROPOSAL, SCAN];
      return json({ saved: true });
    };
    const user = await openClosed(KIOSK_NAME);
    await user.click(await button("Reopen..."));
    expect(focused()).toBe("Reopen This Item");
    expect(posts()).toEqual([]);
    await user.click(await button("Reopen"));

    expect(posts()).toEqual([["/api/items/proposal/reopen", { seen: "seen-1" }]]);
    await waitFor(async () => expect((await button("Example Kiosk")).getAttribute("aria-expanded")).toBe("true"));
    const line = within(await panel("Example Kiosk"));
    expect(line.getByText("Reopened. It has all its choices again.")).toBe(document.activeElement);
    expect(await line.findByRole("button", { name: "Dismiss..." })).toBeTruthy();
    expect(await screen.findByText("No item of October 2026 is closed or dismissed.")).toBeTruthy();
  });

  it("that undoes a change shows what goes back and what is kept, sends that digest, and lists what was missed", async () => {
    const path = "POST /api/items/filed/reopen";
    answers[path] = () => json({ error: "Reopening undoes the change.", undo: PREVIEW }, 409);
    const user = await openClosed("A filed scan");
    await user.click(await button("Reopen..."));
    for (const words of ["Reopening undoes the change.", "Clears Receipt", "Kept", "Changed by hand"])
      expect(await screen.findByText(words)).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();

    const undo = { ...PREVIEW, kept: [], digest: "digest-2" };
    answers[path] = () => json({ error: "Something changed.", undo }, 409);
    await user.click(await button("Reopen"));
    expect((await screen.findByRole("alert")).textContent).toBe("Something changed.");
    expect(screen.queryByText("Changed by hand")).toBeNull();

    answers[path] = () => {
      closed = [];
      open = [MISSING, item({ id: "filed", what: "A filed scan" })];
      return json({ saved: true, missed: ["Receipt, for Example Bakery"] });
    };
    await user.click(await button("Reopen"));
    expect(posts().map(([, body]) => body)).toEqual([
      { seen: "seen-1" },
      { seen: "seen-1", digest: "digest-1" },
      { seen: "seen-1", digest: "digest-2" },
    ]);
    // On its slip, once the page has it among the loose receipts again.
    const loose = within(await screen.findByRole("region", { name: "Loose Receipts" }));
    expect(await loose.findByText("Not put back")).toBeTruthy();
    expect(loose.getByText("Receipt, for Example Bakery")).toBeTruthy();
  });

  it("that left the item closed doesn't call it reopened", async () => {
    const path = "POST /api/items/filed/reopen";
    answers[path] = () => json({ error: "Reopening undoes the change.", undo: PREVIEW }, 409);
    const user = await openClosed("A filed scan");
    await user.click(await button("Reopen..."));
    await screen.findByText("Clears Receipt");
    answers[path] = () => json({ saved: true, missed: ["The needs-attention item isn't as it was"] });
    await user.click(await button("Reopen"));

    expect(await screen.findByText("Part of the change wasn't put back.")).toBeTruthy();
    await waitFor(async () => expect((await button("Reopen...")).getAttribute("aria-disabled")).toBeNull());
    expect(screen.queryByText(/^Reopened/)).toBeNull();
    expect(screen.getByText("The needs-attention item isn't as it was")).toBeTruthy();
  });

  it("that can't be done says why in the server's words, and can be closed", async () => {
    const error = "This item can't be reopened. Changed by hand in the sheet since the run.";
    answers["POST /api/items/filed/reopen"] = () => json({ error }, 409);
    const user = await openClosed("A filed scan");
    await user.click(await button("Reopen..."));
    expect((await screen.findByRole("alert")).textContent).toBe(error);
    expect(await button("Try Again")).toBeTruthy();
    await user.click(await button("Cancel"));
    expect(screen.queryByRole("alert")).toBeNull();
    expect(document.activeElement).toBe(await button("Reopen..."));
  });
});

describe("closing an item", () => {
  it("takes the result of its click with it", async () => {
    answers["POST /api/items/missing/label"] = () => json({ saved: true });
    const user = await openItem("Example Books");
    await user.click(await button(ASK));
    expect(await screen.findByText(/^Saved\./)).toBeTruthy();
    await user.click(await button("Example Books"));
    expect(screen.queryByText(/Saved\./)).toBeNull();
  });
});

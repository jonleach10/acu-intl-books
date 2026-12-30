// Undo on the Runs screen in the browser's place (jsdom), in the whole app: what each click asks for and sends, that
// Cancel sends nothing, where the focus goes, that it all works from the keyboard, and that the log is read again
// afterwards. What it says is app-undo-view.test.ts's, on Node. Made-up data only.

import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  LogChangeView,
  LogEntryView,
  LogLastRunView,
  LogView,
  RunEvent,
  UndoDone,
  UndoPreview,
} from "../src/app/api";
import { App } from "../src/app/web/App";
import { filingUnderWay, STILL_SAVING } from "./helpers/filing-under-way";
import { NO_ITEMS } from "./helpers/items-view";

const LAST_RUN = "/api/undo/last-run";
const CHANGE = "/api/undo/changes/marking-1";

const ENTRY: LogEntryView = {
  id: "marking",
  kind: "run",
  what: "Mark rows that need no receipt",
  when: "15.12.2026, 18:01",
  who: "The admin (admin@example.org), in the app",
  ended: "Marked 2 rows",
  tags: ["Last Run"],
};
const change = (n: number, over: Partial<LogChangeView> = {}): LogChangeView & { kind: "change" } => ({
  kind: "change",
  id: `marking-${n}`,
  time: "18:01",
  what: `Marked Shop ${n}`,
  why: "A reason",
  undone: null,
  noUndo: null,
  ...over,
});
const LAST: LogLastRunView = {
  entry: ENTRY,
  lines: [change(1), change(2)],
  nothingAfter: 0,
  noUndo: null,
  undoStopped: null,
};
const log = (last: Partial<LogLastRunView> = {}): LogView => ({
  state: "ready",
  entries: [ENTRY],
  more: false,
  last: { ...LAST, ...last },
  logUrl: null,
});
const PREVIEW: UndoPreview = {
  entry: ENTRY,
  undo: [{ what: "Marked Shop 1", effect: "Clears Receipt" }],
  kept: [{ what: "Marked Shop 2", because: "Changed by hand in the sheet since the run" }],
  confirm: "Undo 1 Change",
  nothing: null,
  digest: "digest-1",
};
const ONE: UndoPreview = { ...PREVIEW, kept: [], confirm: "Undo Change" };
const DONE: UndoDone = { summary: "Undid 1 change", undone: ["Marked Shop 1"], kept: PREVIEW.kept, missed: [] };

type Answer = () => Response | Promise<Response>;
let answers: Record<string, Answer>;
let asked: { path: string; method: string; body?: unknown }[];

beforeEach(() => {
  asked = [];
  window.history.replaceState(null, "", "/runs");
  answers = {
    "GET /api/log": () => Response.json(log()),
    "GET /api/setup": () => Response.json({ step: "ready" }),
    "GET /api/about": () => Response.json({ version: "0.1.0", update: null, unreachable: false }),
    "GET /api/lock": () => Response.json({ state: "free" }),
    "GET /api/runs/current": () => Response.json(null),
    "GET /api/amazon": () => Response.json({ state: "signed-in", runRefused: null }),
    "GET /api/months": () =>
      Response.json({
        sheet: "test copy",
        readOn: "02.11.2026",
        year: null,
        months: [],
        items: NO_ITEMS,
        finishedYears: [],
      }),
    [`GET ${LAST_RUN}`]: () => Response.json(PREVIEW),
    [`GET ${CHANGE}`]: () => Response.json(ONE),
  };
  vi.stubGlobal(
    "fetch",
    vi.fn(async (path: string, init?: RequestInit) => {
      const method = init?.method ?? "GET";
      const body = typeof init?.body === "string" ? (JSON.parse(init.body) as unknown) : undefined;
      asked.push({ path, method, body });
      const answer = answers[`${method} ${path}`];
      if (answer === undefined) throw new Error(`Nothing answers ${method} ${path}`);
      return answer();
    }),
  );
});
afterEach(() => {
  vi.unstubAllGlobals();
  window.history.replaceState(null, "", "/");
});

const count = (path: string, method = "GET") => asked.filter((a) => a.path === path && a.method === method).length;
const posts = () => asked.filter((a) => a.method === "POST").map(({ path, body }) => [path, body]);
const button = (name: string) => screen.findByRole<HTMLButtonElement>("button", { name });
/** The open undo. */
const box = (name: string) => screen.findByRole("region", { name });
const focused = () => document.activeElement?.textContent;

/** Opens the screen, with the lock read, so undo is there to click. */
async function openRuns() {
  render(<App />);
  await waitFor(async () => expect((await button("Undo: Marked Shop 1")).disabled).toBe(false));
  return userEvent.setup();
}

/** A run whose events the test sends one by one. */
function runEvents() {
  let controller!: ReadableStreamDefaultController<Uint8Array>;
  const stream = new ReadableStream<Uint8Array>({ start: (c) => void (controller = c) });
  const send = (event: RunEvent) =>
    act(async () => {
      controller.enqueue(new TextEncoder().encode(`data: ${JSON.stringify(event)}\n\n`));
      if (event.type === "done") controller.close();
      await Promise.resolve();
    });
  return { answer: () => new Response(stream), send };
}

it("undoes no run and no change while a receipt is still being filed, and says why", async () => {
  const { filed } = await filingUnderWay(<App />, answers, /^Runs/);
  const both = () => Promise.all(["Undo Last Run...", "Undo: Marked Shop 1"].map(button));
  expect((await both()).map((b) => b.disabled)).toEqual([true, true]);
  expect(screen.getByText(`Undo is unavailable. ${STILL_SAVING}`)).toBeTruthy();
  await filed();
  await waitFor(async () => expect((await both()).map((b) => b.disabled)).toEqual([false, false]));
});

describe("the preview", () => {
  it("says once that it is looking, leaves the page usable, then shows what goes back and what is kept", async () => {
    let send!: (res: Response) => void;
    answers[`GET ${LAST_RUN}`] = () => new Promise((resolve) => (send = resolve));
    const user = await openRuns();
    await user.click(await button("Undo Last Run..."));

    const looking = "Looking at what the undo would put back...";
    // One for a screen reader, in a line that is always there, and one to see.
    expect(screen.getAllByText(looking).map((e) => e.getAttribute("aria-hidden"))).toEqual([null, "true"]);
    expect(focused()).toBe("Undo Last Run");
    expect((await button("Undo: Marked Shop 2")).disabled).toBe(false);

    await act(async () => send(Response.json(PREVIEW)));
    const open = within(await box("Undo Last Run"));
    expect(screen.queryByText(looking)).toBeNull();
    for (const words of ["What the undo puts back", "Kept", "Clears Receipt"])
      expect(open.getByText(words)).toBeTruthy();
    expect(open.getByText("Changed by hand in the sheet since the run")).toBeTruthy();
    expect([count(LAST_RUN), posts()]).toEqual([1, []]);
  });

  it("shows only the sentence, and no confirm, when there is nothing to undo", async () => {
    const nothing = "Nothing here can be undone. Each change says why.";
    answers[`GET ${LAST_RUN}`] = () => Response.json({ ...PREVIEW, undo: [], confirm: null, nothing });
    const user = await openRuns();
    await user.click(await button("Undo Last Run..."));
    const open = within(await box("Undo Last Run"));
    expect(await open.findByText(nothing)).toBeTruthy();
    expect(open.getAllByRole("button").map((b) => b.textContent)).toEqual(["Close"]);
  });

  it("that fails says so, and is asked for again on Try Again", async () => {
    answers[`GET ${CHANGE}`] = () => Response.json({ error: "Couldn't read the log." }, { status: 502 });
    const user = await openRuns();
    await user.click(await button("Undo: Marked Shop 1"));
    expect((await screen.findByRole("alert")).textContent).toBe("Couldn't read the log.");
    answers[`GET ${CHANGE}`] = () => Response.json(ONE);
    await user.click(await button("Try Again"));
    expect(await button("Undo Change")).toBeTruthy();
    expect([count(CHANGE), posts()]).toEqual([2, []]);
  });
});

describe("Cancel", () => {
  it.each([
    ["Undo Last Run...", "Undo 1 Change"],
    ["Undo: Marked Shop 1", "Undo Change"],
  ])("after %s sends nothing and gives the focus back, from the keyboard too", async (name, confirm) => {
    const user = await openRuns();
    (await button(name)).focus();
    await user.keyboard("{Enter}");
    await button(confirm);
    // From the heading: the confirm, then Cancel.
    await user.tab();
    expect(focused()).toBe(confirm);
    await user.tab();
    await user.keyboard("{Enter}");
    expect(screen.queryByRole("button", { name: confirm })).toBeNull();
    expect(document.activeElement).toBe(await button(name));
    expect([posts(), count("/api/log")]).toEqual([[], 1]);
  });

  it("keeps the focus on the page when undo became unavailable meanwhile", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const user = await openRuns();
      await user.click(await button("Undo: Marked Shop 1"));
      await button("Undo Change");
      answers["GET /api/lock"] = () => Response.json({ state: "held", ours: false, banner: "A run is going." });
      await act(() => vi.advanceTimersByTimeAsync(20_000));
      await user.click(await button("Cancel"));
      expect((await button("Undo: Marked Shop 1")).disabled).toBe(true);
      expect(focused()).toBe("Last Run");
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("undoing one change", () => {
  it("sends the preview's digest, shows the result in place, and reads the log again", async () => {
    let send!: (res: Response) => void;
    answers[`POST ${CHANGE}`] = () => new Promise((resolve) => (send = resolve));
    const user = await openRuns();
    await user.click(await button("Undo: Marked Shop 1"));
    const confirm = await button("Undo Change");
    await user.click(confirm);
    // It waits, keeps the focus, and a second click sends nothing.
    expect(confirm.getAttribute("aria-disabled")).toBe("true");
    await user.click(confirm);
    await user.click(await button("Cancel"));
    expect(posts()).toEqual([[CHANGE, { digest: "digest-1" }]]);

    const undone = "Undone on 16.12.2026 at 09:12";
    answers["GET /api/log"] = () => Response.json(log({ lines: [change(1, { undone }), change(2)] }));
    await act(async () => send(Response.json(DONE)));

    expect(await screen.findByText(undone)).toBeTruthy();
    const result = within(await box("Undo This Change"));
    expect(result.getByText("Undid 1 change")).toBe(document.activeElement);
    for (const words of ["Marked Shop 1", "Changed by hand in the sheet since the run"])
      expect(result.getByText(words)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Undo: Marked Shop 1" })).toBeNull();
    expect(count("/api/log")).toBe(2);

    // Close takes it away. The change has no Undo to go back to, so the focus goes to the card's heading.
    await user.click(await button("Close"));
    expect(screen.queryByText("Undid 1 change")).toBeNull();
    expect(focused()).toBe("Last Run");
  });

  it("goes on when the admin leaves the page: they come back to it going, then to its result", async () => {
    let send!: (res: Response) => void;
    answers[`POST ${CHANGE}`] = () => new Promise((resolve) => (send = resolve));
    const user = await openRuns();
    const goTo = (name: string) => user.click(screen.getByRole("link", { name }));
    await user.click(await button("Undo: Marked Shop 1"));
    await user.click(await button("Undo Change"));

    await goTo("Months");
    await goTo("Runs");
    expect((await button("Undo Change")).getAttribute("aria-disabled")).toBe("true");
    expect(
      within(await box("Undo This Change")).getByText("Undoing the change... This can take a minute."),
    ).toBeTruthy();
    // Coming back moves no focus: the link that was clicked has it.
    expect(focused()).toBe("Runs");

    const undone = "Undone on 16.12.2026 at 09:12";
    answers["GET /api/log"] = () => Response.json(log({ lines: [change(1, { undone }), change(2)] }));
    await act(async () => send(Response.json(DONE)));
    expect(await screen.findByText(undone)).toBeTruthy();
    expect(within(await box("Undo This Change")).getByText("Undid 1 change")).toBeTruthy();
    expect([posts().length, screen.queryByRole("button", { name: "Undo: Marked Shop 1" })]).toEqual([1, null]);
  });

  it("shows its result when the answer came while the admin was on another page", async () => {
    let send!: (res: Response) => void;
    answers[`POST ${CHANGE}`] = () => new Promise((resolve) => (send = resolve));
    const user = await openRuns();
    await user.click(await button("Undo: Marked Shop 1"));
    await user.click(await button("Undo Change"));
    await user.click(screen.getByRole("link", { name: "Months" }));
    await act(async () => send(Response.json(DONE)));
    await user.click(screen.getByRole("link", { name: "Runs" }));
    expect(within(await box("Undo This Change")).getByText("Undid 1 change")).toBeTruthy();
    expect(focused()).toBe("Runs");
  });

  it("can be finished after it broke off: the log is read again, and the message stays", async () => {
    const error = "The app couldn't reach Google. Part of it may be saved. The log shows what was.";
    answers[`POST ${CHANGE}`] = () => Response.json({ error, saved: true }, { status: 502 });
    const user = await openRuns();
    await user.click(await button("Undo: Marked Shop 1"));
    const undone = "Its undo on 16.12.2026 at 09:12 didn't finish";
    const lines = [change(1, { undone, undoUnfinished: true }), change(2)];
    answers["GET /api/log"] = () => Response.json(log({ lines }));
    await user.click(await button("Undo Change"));

    const finish = within(await box("Finish the Undo"));
    expect(finish.getByRole("alert").textContent).toBe(error);
    expect(finish.queryByRole("button", { name: "Try Again" })).toBeNull();
    await user.click(finish.getByRole("button", { name: "Finish the Undo" }));
    expect(await button("Undo Change")).toBeTruthy();
    expect([count(CHANGE), posts().length]).toEqual([2, 1]);
  });

  it("offers only Close for a change the log doesn't hold, and Close reads the list again", async () => {
    const error = "That change isn't in the log any more. Close this to read the list again.";
    answers[`GET ${CHANGE}`] = () => Response.json({ error }, { status: 404 });
    const user = await openRuns();
    await user.click(await button("Undo: Marked Shop 1"));
    expect((await screen.findByRole("alert")).textContent).toBe(error);
    const open = within(await box("Undo This Change"));
    expect(open.getAllByRole("button").map((b) => b.textContent)).toEqual(["Close"]);

    answers["GET /api/log"] = () => Response.json(log({ lines: [change(2)] }));
    await user.click(open.getByRole("button", { name: "Close" }));
    await waitFor(() => expect(screen.queryByRole("button", { name: "Undo: Marked Shop 1" })).toBeNull());
    expect([count("/api/log"), focused()]).toEqual([2, "Last Run"]);
  });

  it("replaces the preview, and says so, when something changed, and sends the new digest next", async () => {
    const error = "Something changed since you looked. Here is the undo as it stands now.";
    const preview = { ...ONE, undo: [{ what: "Marked Shop 1", effect: "Clears Details" }], digest: "digest-2" };
    answers[`POST ${CHANGE}`] = () => Response.json({ error, preview }, { status: 409 });
    const user = await openRuns();
    await user.click(await button("Undo: Marked Shop 1"));
    await user.click(await button("Undo Change"));

    expect((await screen.findByRole("alert")).textContent).toBe(error);
    expect(screen.getByText("Clears Details")).toBeTruthy();
    expect(screen.queryByText("Clears Receipt")).toBeNull();
    expect(focused()).toBe("Undo This Change");
    await user.click(await button("Undo Change"));
    expect(posts().map(([, body]) => body)).toEqual([{ digest: "digest-1" }, { digest: "digest-2" }]);
  });

  it("says why when a run is in the way, and looks at the lock again", async () => {
    const error = "A run is going on another Mac.";
    answers[`POST ${CHANGE}`] = () => Response.json({ error }, { status: 409 });
    const user = await openRuns();
    await user.click(await button("Undo: Marked Shop 1"));
    const looks = count("/api/lock");
    answers["GET /api/lock"] = () => Response.json({ state: "held", ours: false, banner: "A run is going." });
    await user.click(await button("Undo Change"));
    expect((await screen.findByRole("alert")).textContent).toBe(error);
    expect(await screen.findByText("A run is going.")).toBeTruthy();
    expect(count("/api/lock")).toBe(looks + 1);
    expect((await button("Undo: Marked Shop 2")).getAttribute("aria-describedby")).toBe("run-banner");
  });
});

describe("Undo Last Run", () => {
  it("starts a run, follows it at the top of the page, stops it, and offers to finish it from the log", async () => {
    const run = runEvents();
    answers[`POST ${LAST_RUN}`] = () => Response.json({ runId: "u1" }, { status: 202 });
    answers["GET /api/runs/u1/events"] = run.answer;
    answers["POST /api/runs/u1/stop"] = () => new Response(null, { status: 202 });
    const user = await openRuns();
    await user.click(await button("Undo Last Run..."));
    await user.click(await button("Undo 1 Change"));

    const card = within(await screen.findByRole("region", { name: "Undo of the Last Run" }));
    expect(focused()).toBe("Undo of the Last Run");
    expect(posts()).toEqual([[LAST_RUN, { digest: "digest-1" }]]);
    await run.send({ type: "step", n: 1, of: 2, name: "Undoing changes 1 to 5 of 7" });
    expect(await card.findByText("Step 1 of 2: Undoing changes 1 to 5 of 7")).toBeTruthy();
    await user.click(card.getByRole("button", { name: "Stop" }));
    expect(count("/api/runs/u1/stop", "POST")).toBe(1);

    answers["GET /api/log"] = () => Response.json(log({ undoStopped: "The undo of the last run stopped." }));
    const message = "Stopped after step 1 of 2. What it did is kept.";
    await run.send({ type: "done", outcome: "stopped", counts: { undone: 5 }, message });
    expect(await card.findByText(`${message} 5 changes undone.`)).toBeTruthy();
    const finish = await card.findByRole<HTMLButtonElement>("button", { name: "Finish the Undo" });
    await waitFor(() => expect(finish.disabled).toBe(false));
    expect([count("/api/log"), screen.queryByRole("button", { name: "Undo Last Run..." })]).toEqual([2, null]);
    await user.click(finish);
    expect(await box("Finish the Undo")).toBeTruthy();
    expect(count(LAST_RUN)).toBe(2);
  });

  const GOING = {
    runId: "u1",
    kind: "undo-last-run",
    what: "Undo the last run",
    state: "running",
    step: { n: 1, of: 2, name: "Undoing changes 1 to 5 of 7" },
    outcome: null,
    message: null,
  };

  it("that started though its answer was lost shows as a run, and the failure goes", async () => {
    answers[`POST ${LAST_RUN}`] = () => {
      answers["GET /api/runs/current"] = () => Response.json(GOING);
      throw new TypeError("Failed to fetch");
    };
    answers["GET /api/runs/u1/events"] = runEvents().answer;
    const user = await openRuns();
    await user.click(await button("Undo Last Run..."));
    await user.click(await button("Undo 1 Change"));
    expect(await screen.findByText(/^Step 1 of 2/)).toBeTruthy();
    await waitFor(() => expect(screen.queryByText(/isn't running/)).toBeNull());
    expect(screen.queryByRole("button", { name: "Try Again" })).toBeNull();
    expect(focused()).toBe("Undo of the Last Run");
  });

  it("isn't shown in the run panel on Months", async () => {
    window.history.replaceState(null, "", "/");
    answers["GET /api/runs/current"] = () => Response.json(GOING);
    answers["GET /api/runs/u1/events"] = runEvents().answer;
    const user = userEvent.setup();
    render(<App />);
    expect(await screen.findByRole("heading", { name: "No Receipt Needed" })).toBeTruthy();
    await waitFor(() => expect(count("/api/runs/u1/events")).toBe(1));
    expect(screen.queryByText(/^Step 1 of 2/)).toBeNull();
    await user.click(screen.getByRole("link", { name: "Runs" }));
    expect(await screen.findByText(/^Step 1 of 2/)).toBeTruthy();
  });
});

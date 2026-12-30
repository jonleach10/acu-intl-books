// The Runs screen in the browser's place (jsdom): when it reads, what a click asks for, that it only ever reads, and
// that its address and the sidebar open it. What it says is runs-view.ts's, tested on Node. Made-up data only.

import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { LogChangeView, LogEntryView, LogLastRunView, LogLineView, LogRunView, LogView } from "../src/app/api";
import { App } from "../src/app/web/App";
import { Months } from "../src/app/web/Months";
import { RunHistory } from "../src/app/web/RunHistory";
import { useMonths } from "../src/app/web/useMonths";
import { useKeptRuns } from "../src/app/web/useRunHistory";
import { NO_ITEMS } from "./helpers/items-view";
import { MONTHS_ALONE, RUNS_ALONE } from "./helpers/months-alone";

const entry = (id: string, what: string, tags: LogEntryView["tags"] = []): LogEntryView => ({
  id,
  kind: "run",
  what,
  when: "15.12.2026, 18:01 to 18:03",
  who: "The admin (admin@example.org), in the app",
  ended: `Ended ${id}`,
  tags,
});
const change = (what: string): LogChangeView => ({
  id: what,
  time: "18:01",
  what,
  why: "A reason",
  undone: null,
  noUndo: null,
});
const line = (what: string): LogLineView => ({ kind: "change", ...change(what) });
const FILING: LogRunView = { entry: entry("filing", "File receipts"), lines: [line("Filed the receipt")] };
const MARKING: LogLastRunView = {
  entry: entry("marking", "Mark rows that need no receipt", ["Last Run"]),
  lines: [
    line("Marked Shop 1"),
    { kind: "more", words: "Marked 3 more rows", changes: [2, 3, 4].map((n) => change(`Marked Shop ${n}`)) },
  ],
  nothingAfter: 2,
  noUndo: null,
  undoStopped: null,
};
const LOG: LogView = {
  state: "ready",
  entries: [MARKING.entry, FILING.entry],
  more: false,
  last: MARKING,
  logUrl: "https://docs.google.com/spreadsheets/d/demo-log",
};
const ERROR = { error: "Couldn't read the log. Try again, and call support if it keeps happening." };

type Answer = () => Response | Promise<Response>;
let answers: Record<string, Answer>;
let asked: { path: string; method: string }[];

beforeEach(() => {
  asked = [];
  answers = {
    "/api/log": () => Response.json(LOG),
    "/api/log/runs/filing": () => Response.json(FILING),
    "/api/setup": () => Response.json({ step: "ready" }),
    "/api/about": () => Response.json({ version: "0.1.0", update: null, unreachable: false }),
    "/api/lock": () => Response.json({ state: "free" }),
    "/api/runs/current": () => Response.json(null),
    "/api/amazon": () => Response.json({ state: "signed-in", runRefused: null }),
    "/api/months": () =>
      Response.json({
        sheet: "test copy",
        readOn: "02.11.2026",
        year: null,
        months: [],
        items: NO_ITEMS,
        finishedYears: [],
      }),
  };
  vi.stubGlobal(
    "fetch",
    vi.fn(async (path: string, init?: RequestInit) => {
      asked.push({ path, method: init?.method ?? "GET" });
      const answer = answers[path];
      if (answer === undefined) throw new Error(`Nothing answers ${path}`);
      return answer();
    }),
  );
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  window.history.replaceState(null, "", "/");
});

const reads = (path: string) => asked.filter((a) => a.path === path).length;
/** The screen without the shell that keeps its state. */
function RunsAlone({ readCount }: { readCount: number }) {
  return <RunHistory readCount={readCount} runs={RUNS_ALONE} kept={useKeptRuns()} links={MONTHS_ALONE.links} />;
}
/** The same for the months. */
function MonthsAlone({ readCount }: { readCount: number }) {
  return <Months {...MONTHS_ALONE} months={useMonths(readCount)} />;
}
const historyCard = () => screen.getByRole("region", { name: "Run History" });

describe("the Runs screen", () => {
  it("says it is reading until the log comes, then shows the last run open and the history closed", async () => {
    let send!: (res: Response) => void;
    answers["/api/log"] = () => new Promise((resolve) => (send = resolve));
    render(<RunsAlone readCount={0} />);
    expect(screen.getByText("Reading the log...")).toBeTruthy();

    await act(async () => send(Response.json(LOG)));

    expect(screen.queryByText("Reading the log...")).toBeNull();
    const lastRun = within(screen.getByRole("region", { name: "Last Run" }));
    expect(lastRun.getByText("Marked Shop 1")).toBeTruthy();
    expect(lastRun.getByText("2 later runs changed nothing.")).toBeTruthy();
    expect(within(historyCard()).queryByText("Marked Shop 1")).toBeNull();
    const link = screen.getByRole("link", { name: "Open the Full Log" });
    expect([link.getAttribute("href"), link.getAttribute("target")]).toEqual([
      "https://docs.google.com/spreadsheets/d/demo-log",
      "_blank",
    ]);
  });

  it("opens and closes a line anywhere on it, and from the keyboard, and reads its changes once", async () => {
    const user = userEvent.setup();
    render(<RunsAlone readCount={0} />);

    // Anywhere on the line.
    await user.click(await screen.findByText("Ended filing"));
    expect(await screen.findByText("Filed the receipt")).toBeTruthy();
    const name = screen.getByRole("button", { name: "File receipts" });
    expect(name.getAttribute("aria-expanded")).toBe("true");
    await user.click(name);
    expect(screen.queryByText("Filed the receipt")).toBeNull();
    name.focus();
    await user.keyboard("{Enter}");
    expect(screen.getByText("Filed the receipt")).toBeTruthy();
    expect(reads("/api/log/runs/filing")).toBe(1);
  });

  it("opens a group in place", async () => {
    const user = userEvent.setup();
    render(<RunsAlone readCount={0} />);
    await user.click(await screen.findByRole("button", { name: "Show 3" }));
    expect(screen.getByText("Marked Shop 4")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Hide" }));
    expect(screen.queryByText("Marked Shop 4")).toBeNull();
  });

  it("says once why the log couldn't be read, over the panel", async () => {
    const stuck = "The app isn't signed in to Google any more.";
    answers["/api/log"] = () => Response.json({ error: `${stuck} ${ERROR.error}`, problemId: "p1" }, { status: 502 });
    const view = { problemId: "p1", sameAs: "p1", title: "The log couldn't be read", stuck, kept: "", works: [] };
    answers["/api/problems/p1"] = () => Response.json({ ...view, canStartAgain: false });
    render(<RunsAlone readCount={0} />);
    expect(await screen.findByText("The log couldn't be read")).toBeTruthy();
    expect(screen.getAllByText(stuck, { exact: false })).toHaveLength(1);
  });

  it("reads again on Try Again, for the list and for one line's changes", async () => {
    const user = userEvent.setup();
    answers["/api/log"] = () => Response.json(ERROR, { status: 502 });
    render(<RunsAlone readCount={0} />);
    expect(await screen.findByText(ERROR.error)).toBeTruthy();
    answers["/api/log"] = () => Response.json(LOG);
    await user.click(screen.getByRole("button", { name: "Try Again" }));

    answers["/api/log/runs/filing"] = () => Response.json(ERROR, { status: 502 });
    await user.click(await screen.findByRole("button", { name: "File receipts" }));
    expect(await screen.findByText(ERROR.error)).toBeTruthy();
    answers["/api/log/runs/filing"] = () => Response.json(FILING);
    await user.click(screen.getByRole("button", { name: "Try Again" }));
    expect(await screen.findByText("Filed the receipt")).toBeTruthy();
    expect([reads("/api/log"), reads("/api/log/runs/filing")]).toEqual([2, 2]);
  });

  it("adds the runs before the last one shown on Show Earlier Runs", async () => {
    const user = userEvent.setup();
    answers["/api/log"] = () => Response.json({ ...LOG, more: true });
    answers["/api/log?before=filing"] = () =>
      Response.json({ ...LOG, entries: [entry("import", "Import the bank export")] });
    render(<RunsAlone readCount={0} />);

    await user.click(await screen.findByRole("button", { name: "Show Earlier Runs" }));

    expect(await screen.findByRole("button", { name: "Import the bank export" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "File receipts" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Show Earlier Runs" })).toBeNull();
  });

  it("starts again from the newest when the log no longer holds the run Show Earlier Runs asks from", async () => {
    const user = userEvent.setup();
    answers["/api/log"] = () => Response.json({ ...LOG, more: true });
    answers["/api/log?before=filing"] = () =>
      Response.json({ error: "That run or change isn't in this year's or last year's log." }, { status: 404 });
    render(<RunsAlone readCount={0} />);
    const earlier = await screen.findByRole("button", { name: "Show Earlier Runs" });
    answers["/api/log"] = () => Response.json({ ...LOG, entries: [entry("import", "Import the bank export")] });

    await user.click(earlier);

    expect(await screen.findByRole("button", { name: "Import the bank export" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "File receipts" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Try Again" })).toBeNull();
    expect([reads("/api/log"), reads("/api/log?before=filing")]).toEqual([2, 1]);
  });

  it("keeps the list, with Try Again, when the earlier runs can't be read", async () => {
    const user = userEvent.setup();
    answers["/api/log"] = () => Response.json({ ...LOG, more: true });
    answers["/api/log?before=filing"] = () => Response.json(ERROR, { status: 502 });
    render(<RunsAlone readCount={0} />);

    await user.click(await screen.findByRole("button", { name: "Show Earlier Runs" }));

    expect(await screen.findByRole("button", { name: "Try Again" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "File receipts" })).toBeTruthy();
    expect(reads("/api/log")).toBe(1);
  });

  it("reads when it opens and when the app's run ends, never on a timer, and only ever reads", async () => {
    vi.useFakeTimers();
    const { rerender } = render(<RunsAlone readCount={0} />);
    await act(() => vi.advanceTimersByTimeAsync(60 * 60_000));
    expect(reads("/api/log")).toBe(1);

    rerender(<RunsAlone readCount={1} />);
    await act(() => vi.advanceTimersByTimeAsync(0));

    expect(reads("/api/log")).toBe(2);
    expect(new Set(asked.map((a) => a.method))).toEqual(new Set(["GET"]));
  });
});

describe("the app's pages", () => {
  it("opens Runs at /runs, and reads the months once, for the sidebar's count", async () => {
    window.history.replaceState(null, "", "/runs");
    render(<App />);

    expect(await screen.findByRole("heading", { name: "Runs" })).toBeTruthy();
    expect(screen.getByRole("link", { name: "Runs" }).getAttribute("aria-current")).toBe("page");
    expect(screen.getByRole("link", { name: "Months" }).getAttribute("aria-current")).toBeNull();
    expect(reads("/api/months")).toBe(1);
  });

  it("opens Months at /, and goes to Runs and back from the sidebar and with the browser's Back", async () => {
    const user = userEvent.setup();
    render(<App />);
    expect(await screen.findByRole("heading", { name: "Months", level: 1 })).toBeTruthy();

    await user.click(screen.getByRole("link", { name: "Runs" }));
    expect(screen.getByRole("heading", { name: "Runs" })).toBeTruthy();
    expect(window.location.pathname).toBe("/runs");

    await act(async () => {
      window.history.back();
      await new Promise((resolve) => window.addEventListener("popstate", resolve, { once: true }));
    });
    expect(screen.getByRole("heading", { name: "Months", level: 1 })).toBeTruthy();
    // The page wasn't loaded again, so what the shell follows, such as a run, is still there.
    expect(reads("/api/runs/current")).toBe(1);
  });

  it("goes back to the month that was selected, from the sidebar", async () => {
    const user = userEvent.setup();
    window.history.replaceState(null, "", "/?month=2026-10");
    render(<App />);
    await user.click(await screen.findByRole("link", { name: "Runs" }));
    expect(window.location.pathname + window.location.search).toBe("/runs");

    await user.click(screen.getByRole("link", { name: "Months" }));

    expect(screen.getByRole("heading", { name: "Months", level: 1 })).toBeTruthy();
    expect(window.location.pathname + window.location.search).toBe("/?month=2026-10");
  });

  it("says why Quit was refused on Runs too", async () => {
    const user = userEvent.setup();
    window.history.replaceState(null, "", "/runs");
    answers["/api/quit"] = () => Response.json({ error: "A run is going." }, { status: 409 });
    render(<App />);
    await user.click(await screen.findByRole("button", { name: "Quit" }));
    expect(await screen.findByText("A run is going.")).toBeTruthy();
  });

  const HELD = { state: "held", ours: false, banner: "A run is going." };

  it("reads the log again when a run elsewhere ends: the lock the shell reads goes from held to free", async () => {
    vi.useFakeTimers();
    window.history.replaceState(null, "", "/runs");
    answers["/api/lock"] = () => Response.json(HELD);
    render(<App />);
    await act(() => vi.advanceTimersByTimeAsync(5 * 60_000));
    expect(screen.getByText("A run is going.")).toBeTruthy();
    expect(reads("/api/log")).toBe(1);

    answers["/api/lock"] = () => Response.json({ state: "free" });
    await act(() => vi.advanceTimersByTimeAsync(20_000));
    expect(screen.queryByText("A run is going.")).toBeNull();
    expect(reads("/api/log")).toBe(2);

    await act(() => vi.advanceTimersByTimeAsync(5 * 60_000));
    expect(reads("/api/log")).toBe(2);
  });

  it("reads the months again within 20 seconds when a run elsewhere ends, once, and not while it goes", async () => {
    vi.useFakeTimers();
    answers["/api/lock"] = () => Response.json(HELD);
    render(<App />);
    await act(() => vi.advanceTimersByTimeAsync(5 * 60_000));
    expect(screen.getByText("A run is going.")).toBeTruthy();
    expect(reads("/api/months")).toBe(1);

    answers["/api/lock"] = () => Response.json({ state: "free" });
    await act(() => vi.advanceTimersByTimeAsync(20_000));
    expect(reads("/api/months")).toBe(2);

    await act(() => vi.advanceTimersByTimeAsync(5 * 60_000));
    expect(reads("/api/months")).toBe(2);
  });

  it("reads the months again when the run that refused a Start has ended by the next look at the lock", async () => {
    const user = userEvent.setup();
    answers["/api/runs"] = () => Response.json({ error: "A run is going on another Mac." }, { status: 409 });
    render(<App />);
    await user.click(await screen.findByRole("button", { name: "Start" }));
    expect(await screen.findByText("A run is going on another Mac.")).toBeTruthy();
    await waitFor(() => expect(reads("/api/months")).toBe(2));
  });

  it("passes over an older read of the months that answers after a newer one", async () => {
    const months = (readOn: string) =>
      Response.json({ sheet: "test copy", readOn, year: null, months: [], items: NO_ITEMS, finishedYears: [] });
    let sendOld!: (res: Response) => void;
    answers["/api/months"] = () => new Promise((resolve) => (sendOld = resolve));
    const { rerender } = render(<MonthsAlone readCount={0} />);
    answers["/api/months"] = () => months("03.11.2026");
    rerender(<MonthsAlone readCount={1} />);
    expect(await screen.findByText("03.11.2026")).toBeTruthy();

    await act(async () => sendOld(months("02.11.2026")));

    expect(screen.queryByText("02.11.2026")).toBeNull();
    expect(screen.getByText("03.11.2026")).toBeTruthy();
  });

  it.each([
    ["log", "/runs", "/api/log"],
    ["months", "/", "/api/months"],
  ])("reads the %s again when the app's own run ends, and only once", async (_what, address, path) => {
    vi.useFakeTimers();
    window.history.replaceState(null, "", address);
    answers["/api/lock"] = () => Response.json({ ...HELD, ours: true });
    let end!: () => void;
    const events = new ReadableStream<Uint8Array>({
      start(controller) {
        end = () => {
          const done = { type: "done", outcome: "finished", counts: { marked: 1 } };
          controller.enqueue(new TextEncoder().encode(`data: ${JSON.stringify(done)}\n\n`));
          controller.close();
        };
      },
    });
    answers["/api/runs/current"] = () =>
      Response.json({ runId: "r1", what: "Mark rows", state: "running", step: null, outcome: null, message: null });
    answers["/api/runs/r1/events"] = () => new Response(events);
    render(<App />);
    await act(() => vi.advanceTimersByTimeAsync(0));
    expect(screen.getByText("A run is going.")).toBeTruthy();
    expect(reads(path)).toBe(1);

    // The shell asks for the lock just before the run ends, and the answer, held, comes just after.
    let lateHeld!: (res: Response) => void;
    answers["/api/lock"] = () => new Promise((resolve) => (lateHeld = resolve));
    await act(() => vi.advanceTimersByTimeAsync(20_000));
    answers["/api/lock"] = () => Response.json({ state: "free" });
    await act(async () => {
      end();
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(reads(path)).toBe(2);
    await act(async () => lateHeld(Response.json({ ...HELD, ours: true })));
    expect(screen.queryByText("A run is going.")).toBeNull();

    await act(() => vi.advanceTimersByTimeAsync(5 * 60_000));
    expect(reads(path)).toBe(2);
  });
});

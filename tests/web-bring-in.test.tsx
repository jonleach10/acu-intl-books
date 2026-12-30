// The New Receipts card in the browser's place (jsdom), in the whole app: what its button sends, that a refusal and a run
// show on this card and not on the one under it, that a reload finds the run, and that the months are read again after it.
// What it says is app-run-panel.test.ts's, on Node. Made-up data only.

import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { RunEvent, RunView, StuckView } from "../src/app/api";
import { App } from "../src/app/web/App";
import { NO_ITEMS } from "./helpers/items-view";

const BRING_IN = "Bring In Receipts";
const RUN: RunView = {
  runId: "r1",
  kind: "bring-in-receipts",
  what: "Bring in receipts",
  state: "running",
  step: null,
  outcome: null,
  message: null,
};
const OFFLINE = "The app couldn't reach Google.";
const stuckView = (problemId: string): StuckView => ({
  problemId,
  sameAs: problemId,
  title: `Problem ${problemId}`,
  stuck: OFFLINE,
  kept: "What the run did is kept: 2 receipts read.",
  works: [],
  canStartAgain: true,
});

type Answer = () => Response | Promise<Response>;
let answers: Record<string, Answer>;
let asked: { path: string; method: string; body: unknown }[];

beforeEach(() => {
  asked = [];
  window.history.replaceState(null, "", "/");
  answers = {
    "GET /api/setup": () => Response.json({ step: "ready" }),
    "GET /api/about": () => Response.json({ version: "0.1.0", update: null, unreachable: false }),
    "GET /api/lock": () => Response.json({ state: "free" }),
    "GET /api/runs/current": () => Response.json(null),
    "GET /api/amazon": () => Response.json({ state: "signed-in", runRefused: null }),
    "GET /api/scans": () => Response.json({ receipts: [], waiting: 0, missing: null }),
    "GET /api/months": () =>
      Response.json({
        sheet: "test copy",
        readOn: "02.11.2026",
        year: null,
        months: [],
        items: NO_ITEMS,
        finishedYears: [],
      }),
    "POST /api/runs": () => Response.json({ runId: "r1" }, { status: 202 }),
  };
  vi.stubGlobal(
    "fetch",
    vi.fn(async (path: string, init?: RequestInit) => {
      const method = init?.method ?? "GET";
      asked.push({ path, method, body: typeof init?.body === "string" ? JSON.parse(init.body) : null });
      const answer = answers[`${method} ${path}`];
      if (answer === undefined) throw new Error(`Nothing answers ${method} ${path}`);
      return answer();
    }),
  );
});
afterEach(() => {
  vi.unstubAllGlobals();
});

const posts = () => asked.filter((a) => a.method === "POST").map(({ path, body }) => [path, body]);
const monthReads = () => asked.filter((a) => a.path === "/api/months").length;
const card = () => within(screen.getByRole("region", { name: "New Receipts" }));
const otherCard = () => within(screen.getByRole("region", { name: "No Receipt Needed" }));
const button = (name: string) => card().getByRole<HTMLButtonElement>("button", { name });

/** The run's events, sent one by one. */
function runEvents() {
  let controller!: ReadableStreamDefaultController<Uint8Array>;
  const stream = new ReadableStream<Uint8Array>({ start: (c) => void (controller = c) });
  answers["GET /api/runs/r1/events"] = () => new Response(stream);
  return (event: RunEvent) =>
    act(async () => {
      controller.enqueue(new TextEncoder().encode(`data: ${JSON.stringify(event)}\n\n`));
      if (event.type === "done") controller.close();
      await Promise.resolve();
    });
}

async function openMonths() {
  render(<App />);
  await waitFor(() => expect(button(BRING_IN).disabled).toBe(false));
  return userEvent.setup();
}

describe("the New Receipts card", () => {
  it("is above No Receipt Needed, says what the run does, and opening the page starts nothing", async () => {
    await openMonths();
    const cards = screen.getAllByRole("region").map((el) => el.getAttribute("aria-labelledby"));
    expect(cards.indexOf("bring-in-h")).toBeLessThan(cards.indexOf("run-h"));
    expect(cards).toContain("bring-in-h");
    expect(card().getByText(/^Gets receipts from email and from the receipts inbox/)).toBeTruthy();
    expect(posts()).toEqual([]);
  });

  it("starts the run, follows it with Stop, and reads the months again once it has ended", async () => {
    const send = runEvents();
    const user = await openMonths();
    await user.click(button(BRING_IN));
    expect(posts()).toEqual([["/api/runs", { kind: "bring-in-receipts" }]]);
    await send({ type: "step", n: 2, of: 3, name: "Reading new scans" });
    expect(card().getByText("Step 2 of 3: Reading new scans")).toBeTruthy();
    expect(otherCard().queryByText(/^Step 2/)).toBeNull();
    expect(otherCard().getByRole<HTMLButtonElement>("button", { name: "Start" }).disabled).toBe(true);
    expect(otherCard().queryByRole("button", { name: "Stop" })).toBeNull();

    answers["POST /api/runs/r1/stop"] = () => new Response(null, { status: 202 });
    await user.click(button("Stop"));
    expect(posts().at(-1)).toEqual(["/api/runs/r1/stop", null]);

    const before = monthReads();
    await send({ type: "line", text: "2 receipts read" });
    await send({
      type: "done",
      outcome: "finished",
      counts: { read: 2 },
      message: "Finished. 2 new receipts came in.",
    });
    expect(await card().findByText("Finished. 2 new receipts came in.")).toBeTruthy();
    expect(card().getByText("2 receipts read")).toBeTruthy();
    await waitFor(() => expect(monthReads()).toBe(before + 1));
  });

  it("counts the receipts up as it reads, says it stops after the one it is on, and says before how a Stop goes", async () => {
    const send = runEvents();
    const user = await openMonths();
    expect(
      card().getByText(/If you stop it, it stops after the receipt or step it's on and keeps what it did\.$/),
    ).toBeTruthy();
    await user.click(button(BRING_IN));
    await send({ type: "step", n: 2, of: 3, name: "Reading new scans" });
    await send({ type: "progress", n: 1, of: 250, piece: "receipt" });
    expect(card().getByText("Step 2 of 3: Reading new scans, 1 of 250")).toBeTruthy();
    await send({ type: "progress", n: 42, of: 250, piece: "receipt" });
    await send({ type: "stopping" });
    expect(card().getByText("Step 2 of 3: Reading new scans, 42 of 250. Stops after this receipt.")).toBeTruthy();
    const message = "Stopped in step 2 of 3. What it did is kept.";
    await send({ type: "done", outcome: "stopped", counts: { read: 42 }, message });
    expect(await card().findByText(`${message} 42 receipts read. Start it again to do the rest.`)).toBeTruthy();
  });

  it("fills the same bar when the run finishes, beside the result, and takes it away by itself (#702)", async () => {
    const send = runEvents();
    const user = await openMonths();
    await user.click(button(BRING_IN));
    await send({ type: "step", n: 2, of: 3, name: "Reading new scans" });
    await send({ type: "progress", n: 6, of: 10, piece: "receipt" });
    const bar = card().getByRole("progressbar");
    expect(bar.getAttribute("aria-valuenow")).toBe("50");
    await send({
      type: "done",
      outcome: "finished",
      counts: { read: 10 },
      message: "Finished. 3 new receipts came in.",
    });
    // The same element, so it glides from where it was.
    expect(card().getByRole("progressbar")).toBe(bar);
    expect(bar.getAttribute("aria-valuenow")).toBe("100");
    expect(card().getByText("Finished. 3 new receipts came in.")).toBeTruthy();
    expect(card().queryByText(/^Step /)).toBeNull();
    expect(card().queryByRole("button", { name: "Stop" })).toBeNull();
    await waitFor(() => expect(card().queryByRole("progressbar")).toBeNull());
    expect(card().getByText("Finished. 3 new receipts came in.")).toBeTruthy();
  });

  it("takes the bar away at once when the run stopped", async () => {
    const send = runEvents();
    const user = await openMonths();
    await user.click(button(BRING_IN));
    await send({ type: "step", n: 2, of: 3, name: "Reading new scans" });
    await send({ type: "done", outcome: "stopped", counts: {}, message: "Stopped after step 2 of 3." });
    expect(card().queryByRole("progressbar")).toBeNull();
  });

  it("shows a refusal of its own, and never one of the other card's", async () => {
    const user = await openMonths();
    answers["POST /api/runs"] = () => Response.json({ error: "Another run is going." }, { status: 409 });
    await user.click(button(BRING_IN));
    expect((await card().findByRole("alert")).textContent).toBe("Another run is going.");
    expect(otherCard().queryByRole("alert")).toBeNull();

    await user.click(otherCard().getByRole("button", { name: "Start" }));
    expect((await otherCard().findByRole("alert")).textContent).toBe("Another run is going.");
    expect(card().queryByRole("alert")).toBeNull();
  });

  it("finds the run again after a reload", async () => {
    answers["GET /api/runs/current"] = () => Response.json(RUN);
    const send = runEvents();
    render(<App />);
    await waitFor(() => expect(button("Stop")).toBeTruthy());
    await send({ type: "step", n: 1, of: 3, name: "Getting receipts from email" });
    expect(card().getByText("Step 1 of 3: Getting receipts from email")).toBeTruthy();
    expect(otherCard().queryByRole("button", { name: "Stop" })).toBeNull();
  });

  it("has the one stuck panel when its run failed and neither the lock nor the months can be read, for one reason", async () => {
    answers["GET /api/runs/current"] = () =>
      Response.json({ ...RUN, state: "done", outcome: "failed", message: "It stopped", problemId: "run" });
    answers["GET /api/runs/r1/events"] = () =>
      new Response(
        `data: ${JSON.stringify({ type: "done", outcome: "failed", counts: {}, message: "It stopped" })}\n\n`,
      );
    answers["GET /api/lock"] = () => Response.json({ state: "unavailable", message: OFFLINE, problemId: "lock" });
    answers["GET /api/months"] = () => Response.json({ error: OFFLINE, problemId: "months" }, { status: 502 });
    for (const id of ["run", "lock", "months"]) answers[`GET /api/problems/${id}`] = () => Response.json(stuckView(id));
    render(<App />);
    await screen.findByRole("region", { name: "New Receipts" });
    expect(await card().findByRole("region", { name: "Problem run" })).toBeTruthy();
    await waitFor(() => expect(asked.filter((a) => a.path === "/api/problems/months")).not.toEqual([]));
    await act(async () => {});
    expect(screen.getAllByRole("region", { name: /^Problem / })).toHaveLength(1);
  });

  it("has the one stuck panel when the other card's run failed and its own start is refused for the same reason", async () => {
    answers["GET /api/runs/current"] = () =>
      Response.json({
        ...RUN,
        kind: "mark-no-receipt",
        state: "done",
        outcome: "failed",
        message: "It stopped",
        problemId: "run",
      });
    answers["GET /api/runs/r1/events"] = () =>
      new Response(
        `data: ${JSON.stringify({ type: "done", outcome: "failed", counts: {}, message: "It stopped" })}\n\n`,
      );
    for (const id of ["run", "card"]) answers[`GET /api/problems/${id}`] = () => Response.json(stuckView(id));
    const user = await openMonths();
    expect(await otherCard().findByRole("region", { name: "Problem run" })).toBeTruthy();
    answers["POST /api/runs"] = () => Response.json({ error: OFFLINE, problemId: "card" }, { status: 502 });
    await user.click(button(BRING_IN));
    await waitFor(() => expect(asked.filter((a) => a.path === "/api/problems/card")).not.toEqual([]));
    await act(async () => {});
    expect(screen.getAllByRole("region", { name: /^Problem / })).toHaveLength(1);
  });
});

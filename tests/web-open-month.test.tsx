// Opening a month of a finished year, changing a line in it and closing it, in the browser's place (jsdom), in the whole
// app: that nothing is sent before its confirm, that a click goes once, where the focus goes and what is read again. What it
// says is app-open-month-view.test.ts's, on Node. Made-up data only.

import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { FinishedYear, MonthsView } from "../src/app/api";
import { App } from "../src/app/web/App";
import { finishedLine, LINES, YEAR, yearView } from "./helpers/finished-view";
import { lineDetail, octoberView } from "./helpers/month-items";

const OPENED = { key: "2025-03", name: "March 2025", on: "10.11.2026", by: "Demo Admin" };
const CAFE = LINES[2]!;
const OFFER = `POST /api/lines/${encodeURIComponent(CAFE.key!)}/offer`;
/** What the server has. */
let opened: FinishedYear["opened"];
let category: string;
let changes: string[];
let asked: string[];
let answers: Record<string, () => Response | Promise<Response>>;

const json = (body: unknown, status = 200) => Response.json(body, { status });
const months = (): MonthsView => ({ ...octoberView(), finishedYears: [{ ...YEAR, canOpen: true, opened }] });
const cafe = () => finishedLine({ ...CAFE, category });
const year = () =>
  yearView({ months: [{ key: "2025-03", name: "March 2025", lines: [LINES[0]!, cafe()] }], canOpen: true, opened });

beforeEach(() => {
  opened = null;
  category = "";
  changes = [];
  asked = [];
  answers = {
    "GET /api/setup": () => json({ step: "ready" }),
    "GET /api/about": () => json({ version: "0.1.0", update: null, unreachable: false }),
    "GET /api/lock": () => json({ state: "free" }),
    "GET /api/runs/current": () => json(null),
    "GET /api/amazon": () => json({ state: "signed-in", runRefused: null }),
    "GET /api/months": () => json(months()),
    "GET /api/years/2025": () => json(year()),
    "GET /api/months/2025-03/changes": () => json({ changes }),
    "POST /api/months/2025-03/open": () => {
      opened = OPENED;
      return json({ saved: true });
    },
    "POST /api/months/2025-03/close": () => {
      opened = null;
      return json({ saved: true });
    },
    [`GET /api/lines/${encodeURIComponent(CAFE.key!)}`]: () => json(lineDetail(cafe())),
    [`POST /api/lines/${encodeURIComponent(CAFE.key!)}/category`]: () => {
      category = "Meals";
      changes = ["Changed Category for Example Cafe"];
      return json({ saved: true, change: "20261110-090000-abcdef-1" });
    },
    // As the app answers for a line of a finished year.
    [OFFER]: () => json({ offer: null, why: { category: null, tag: null }, says: [] }),
  };
  vi.stubGlobal(
    "fetch",
    vi.fn(async (path: string, init?: RequestInit) => {
      const request = `${init?.method ?? "GET"} ${path}`;
      asked.push(request);
      const answer = answers[request];
      if (answer === undefined) throw new Error(`Nothing answers ${request}`);
      return answer();
    }),
  );
  window.history.replaceState(null, "", "/?month=2025-03");
});
afterEach(() => {
  vi.unstubAllGlobals();
  window.history.replaceState(null, "", "/");
});

const posts = () => asked.filter((a) => a.startsWith("POST "));
const button = (name: string) => screen.findByRole<HTMLButtonElement>("button", { name });

describe("opening a month for changes", () => {
  it("asks first, sends once, reads again, and the lines then open", async () => {
    const user = userEvent.setup();
    render(<App />);
    expect(screen.queryByRole("button", { name: "Example Cafe" })).toBeNull();
    await user.click(await button("Open for Changes"));

    expect(document.activeElement).toBe(await screen.findByRole("heading", { name: "Open March 2025 for changes?" }));
    expect(posts()).toEqual([]);

    let answer!: () => void;
    const open = answers["POST /api/months/2025-03/open"]!;
    answers["POST /api/months/2025-03/open"] = () => new Promise((done) => (answer = () => done(open())));
    const confirm = await button("Open for Changes");
    await user.click(confirm);
    await user.click(confirm);
    expect(confirm.getAttribute("aria-disabled")).toBe("true");
    answer();

    const close = await button("Close Month");
    expect(posts()).toEqual(["POST /api/months/2025-03/open"]);
    expect(await screen.findByText(/Opened by Demo Admin on 10\.11\.2026\./)).toBeTruthy();
    await waitFor(() => expect(document.activeElement).toBe(close));
    expect(await button("Example Cafe")).toBeTruthy();
  });

  it("sends nothing on Cancel, and gives the focus back to the button", async () => {
    const user = userEvent.setup();
    render(<App />);
    await user.click(await button("Open for Changes"));
    await user.click(await button("Cancel"));
    expect(document.activeElement).toBe(await button("Open for Changes"));
    expect(posts()).toEqual([]);
  });

  it("says why it is refused, and shows how it stands now", async () => {
    const user = userEvent.setup();
    answers["POST /api/months/2025-03/open"] = () => {
      opened = { ...OPENED, key: "2025-04", name: "April 2025" };
      return json({ error: "April 2025 is open for changes. Close it first." }, 409);
    };
    render(<App />);
    await user.click(await button("Open for Changes"));
    await user.click(await button("Open for Changes"));
    expect((await screen.findByRole("alert")).textContent).toBe("April 2025 is open for changes. Close it first.");
    expect(screen.queryByRole("button", { name: "Close Month" })).toBeNull();
  });

  it("can't be asked for while a run is going", async () => {
    const user = userEvent.setup();
    answers["GET /api/lock"] = () => json({ state: "held", banner: "A run is going.", ours: false });
    render(<App />);
    const open = await button("Open for Changes");
    await waitFor(() => expect(open.getAttribute("aria-disabled")).toBe("true"));
    await user.click(open);
    expect(screen.queryByRole("heading", { name: "Open March 2025 for changes?" })).toBeNull();
  });
});

describe("a month that is open for changes", () => {
  beforeEach(() => {
    opened = OPENED;
  });

  it("has its line's Category set as any other month's, and lists it at the closing", async () => {
    const user = userEvent.setup();
    render(<App />);
    await user.click(await button("Example Cafe"));
    const form = within(await screen.findByRole("form", { name: "Category and Tag, Example Cafe" }));
    const field = await form.findByRole("combobox", { name: "Category" });
    await user.type(field, "Meals{Enter}");
    await user.click(form.getByRole("button", { name: "Save" }));
    expect(await form.findByText(/Saved\. Its Category is Meals now\./)).toBeTruthy();
    expect(posts()).toEqual([`POST /api/lines/${encodeURIComponent(CAFE.key!)}/category`, OFFER]);

    await user.click(await button("Close Month"));
    expect(await screen.findByText("Changed Category for Example Cafe")).toBeTruthy();
    await user.click(await button("Close Month"));

    expect(await screen.findByText("March 2025 is closed. 1 change was made. The Runs page shows it.")).toBeTruthy();
    await waitFor(() => expect(screen.queryByRole("button", { name: "Example Cafe" })).toBeNull());
    expect(screen.queryByRole("form")).toBeNull();
  });

  it.each([
    ["is read later than the months", () => json(year())],
    ["can't be read again", () => json({ error: "Google can't be reached." }, 502)],
  ])("keeps the result of a save when the year %s", async (_when, then) => {
    const user = userEvent.setup();
    render(<App />);
    await user.click(await button("Example Cafe"));
    await user.type(await screen.findByRole("combobox", { name: "Category" }), "Meals{Enter}");

    let answer!: () => void;
    answers["GET /api/years/2025"] = () => new Promise((done) => (answer = () => done(then())));
    const reads = () => asked.filter((a) => a === "GET /api/years/2025").length;
    const before = reads();
    await user.click(await button("Save"));
    await waitFor(() => expect(reads()).toBeGreaterThan(before));
    expect(within(screen.getByRole("form")).getByText(/Saved\. Its Category is Meals now\./)).toBeTruthy();
    await act(async () => answer());
    expect(within(screen.getByRole("form")).getByText(/Saved\. Its Category is Meals now\./)).toBeTruthy();
  });

  it("stays open on Keep It Open", async () => {
    const user = userEvent.setup();
    render(<App />);
    await user.click(await button("Close Month"));
    await user.click(await button("Keep It Open"));
    expect(await button("Close Month")).toBeTruthy();
    expect(posts()).toEqual([]);
  });

  it("takes its form away when it was closed on another Mac, and says so", async () => {
    const user = userEvent.setup();
    answers[`POST /api/lines/${encodeURIComponent(CAFE.key!)}/category`] = () => {
      opened = null;
      answers[`GET /api/lines/${encodeURIComponent(CAFE.key!)}`] = () => json({ error: "Changed.", line: null }, 409);
      return json({ error: "March 2025 was closed. Open it again to change it." }, 409);
    };
    render(<App />);
    await user.click(await button("Example Cafe"));
    await user.type(await screen.findByRole("combobox", { name: "Category" }), "Meals{Enter}");
    await user.click(await button("Save"));

    expect(await screen.findByText("March 2025 was closed. Open it again to change it.")).toBeTruthy();
    expect(await button("Open for Changes")).toBeTruthy();
    await waitFor(() => expect(screen.queryByRole("form")).toBeNull());
  });

  it("is told of at the top of Months, with the way to it", async () => {
    const user = userEvent.setup();
    window.history.replaceState(null, "", "/");
    render(<App />);
    expect(
      await screen.findByText(/March 2025 is open for changes\. Opened by Demo Admin on 10\.11\.2026\./),
    ).toBeTruthy();
    expect(screen.getByText("March is open for changes")).toBeTruthy();
    await user.click(await button("Go to March 2025"));
    expect(await screen.findByRole("heading", { name: "March 2025", level: 1 })).toBeTruthy();
  });
});

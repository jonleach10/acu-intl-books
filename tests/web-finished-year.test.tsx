// The finished years in the browser's place (jsdom), in the whole app: a year is read only once it is opened, its months
// open and lead back, a failed read leaves the open years alone, and nothing on a finished month can be changed. What it
// says is finished-view.ts's, tested on Node. Made-up data only.

import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { MonthsView } from "../src/app/api";
import { App } from "../src/app/web/App";
import { YEAR, yearView } from "./helpers/finished-view";
import { octoberView } from "./helpers/month-items";

const VIEW: MonthsView = { ...octoberView(), finishedYears: [YEAR] };
let year: () => Response;
let asked: string[];

beforeEach(() => {
  asked = [];
  year = () => Response.json(yearView());
  const answers: Record<string, () => Response> = {
    "/api/setup": () => Response.json({ step: "ready" }),
    "/api/about": () => Response.json({ version: "0.1.0", update: null, unreachable: false }),
    "/api/lock": () => Response.json({ state: "free" }),
    "/api/runs/current": () => Response.json(null),
    "/api/amazon": () => Response.json({ state: "signed-in", runRefused: null }),
    "/api/months": () => Response.json(VIEW),
    "/api/years/2025": () => year(),
    "/api/problems/p1": () => Response.json({ error: "gone" }, { status: 404 }),
  };
  vi.stubGlobal(
    "fetch",
    vi.fn(async (path: string, init?: RequestInit) => {
      asked.push(`${init?.method ?? "GET"} ${path}`);
      const answer = answers[path];
      if (answer === undefined) throw new Error(`Nothing answers ${path}`);
      return answer();
    }),
  );
});
afterEach(() => {
  vi.unstubAllGlobals();
  window.history.replaceState(null, "", "/");
});

const reads = () => asked.filter((a) => a === "GET /api/years/2025").length;
const title = (name: string) => screen.findByRole("heading", { name, level: 1 });
const button = (name: string) => screen.findByRole("button", { name });
const shelf = async () => within(await screen.findByRole("region", { name: "Finished Years" }));

describe("a finished year on the Months page", () => {
  it("is one line under the months, and is read once it is opened", async () => {
    const user = userEvent.setup();
    render(<App />);
    expect((await shelf()).getByText("Finished on 20.02.2026")).toBeTruthy();
    expect(reads()).toBe(0);

    await user.click(await button("2025"));
    expect(await (await shelf()).findByText("4 bank lines, 1 with no receipt")).toBeTruthy();
    expect((await button("2025")).getAttribute("aria-expanded")).toBe("true");
    expect(reads()).toBe(1);

    await user.click(await button("2025"));
    expect((await shelf()).queryByText("4 bank lines, 1 with no receipt")).toBeNull();
  });

  it("isn't there while no year is finished", async () => {
    VIEW.finishedYears = [];
    try {
      render(<App />);
      await button("October 2026");
      expect(screen.queryByText("Finished Years")).toBeNull();
    } finally {
      VIEW.finishedYears = [YEAR];
    }
  });

  it("says when it can't be read, beside the open years, and reads again on Try Again", async () => {
    const user = userEvent.setup();
    year = () => Response.json({ error: "Couldn't read 2025.", problemId: "p1" }, { status: 502 });
    render(<App />);
    await user.click(await button("2025"));
    expect((await screen.findByRole("alert")).textContent).toBe("Couldn't read 2025.");
    expect(screen.getByRole("button", { name: "October 2026" })).toBeTruthy();

    year = () => Response.json(yearView());
    await user.click(await button("Try Again"));
    expect(await button("March")).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
  });
});

describe("a finished month's page", () => {
  it("shows every line with nothing to change it by, moves the focus to its title, and leads back", async () => {
    const user = userEvent.setup();
    render(<App />);
    await user.click(await button("2025"));
    await user.click(await button("March"));

    expect(document.activeElement).toBe(await title("March 2025"));
    expect(window.location.search).toBe("?month=2025-03");
    const lines = within(screen.getByRole("region", { name: "Bank Lines" }));
    expect(lines.getByText("Excursion")).toBeTruthy();
    expect(lines.queryAllByRole("button")).toEqual([]);
    const receipt = lines.getByRole("link", { name: "Open Receipt: Example Bus, 07.03.2025" });
    expect(receipt.getAttribute("href")).toBe("https://drive.google.com/file/d/demo-file/view");

    await user.click(await button("Show All Months"));
    // Still open, as the admin left it.
    expect(await button("March")).toBeTruthy();
    expect(asked.filter((a) => !a.startsWith("GET "))).toEqual([]);
  });

  it("opens from its address, and Read Again reads the year again", async () => {
    const user = userEvent.setup();
    window.history.replaceState(null, "", "/?month=2025-03");
    render(<App />);
    await title("March 2025");
    const before = reads();
    await user.click(await button("Read Again"));
    await vi.waitFor(() => expect(reads()).toBeGreaterThan(before));
    expect(await title("March 2025")).toBeTruthy();
  });
});

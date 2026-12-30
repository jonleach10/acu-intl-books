// A month's page in the browser's place (jsdom), in the whole app: what each click shows, that it works from the keyboard,
// that Back and a reload keep the month, when it reads again, and that it only ever reads. What it says is month-view.ts's,
// tested on Node. Made-up data only.

import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { MonthsView } from "../src/app/api";
import { App } from "../src/app/web/App";
import { bankLine, cash, detailOf, item, lineDetail, octoberView, onLine } from "./helpers/month-items";

const WAITS = "Needs you from 17.11.2026";
const FITS = "May be for this line";
const COPY = "May be a copy of this receipt";
const books = bankLine({ vendor: "Example Books", state: "needs-you", receipt: { kind: "none" } });
const kiosk = bankLine({ vendor: "Example Kiosk", state: "needs-you", category: "" });
const cafe = bankLine({ vendor: "Example Cafe", state: "waiting", receipt: { kind: "none" } });
const bakery = bankLine({ vendor: "Example Bakery" });
const scan = (id: string, what: string, as: "choice" | "copy", ...keys: string[]) =>
  item({
    id,
    what,
    says: ["It isn't clear."],
    where: "Receipts inbox",
    names: { as, lines: keys.map((key) => ({ key, what: key })) },
  });

const VIEW = octoberView({
  lines: [books, kiosk, cafe, bakery],
  open: [
    onLine(1, books, { label: "Ask Someone" }),
    onLine(
      2,
      kiosk,
      { kind: 7, kindName: "No Category", says: ["It has no Category."] },
      { missingReceipt: false, noCategory: true },
    ),
    onLine(3, cafe, { state: "waiting", waits: WAITS }, { receiptWaits: WAITS }),
    cash(),
    scan("one", "Books receipt", "choice", books.key!),
    scan("copy", "Bakery receipt", "copy", bakery.key!),
    scan("none", "A faint scan", "choice"),
    item({ id: "gone", about: "row", what: "A line that is gone", label: "Waiting for the Vendor" }),
    item({ id: "sharing", about: "permission", what: "A shared folder", month: null }),
  ],
  month: { firstWait: "17.11.2026" },
  items: { noMonth: "1 item is in no month, so no month's page lists it." },
});
const DONE = octoberView({ lines: [bakery] });

let months: () => Response | Promise<Response>;
let answers: Record<string, () => Response>;
let asked: { path: string; method: string }[];

beforeEach(() => {
  asked = [];
  months = () => Response.json(VIEW);
  answers = {
    "/api/setup": () => Response.json({ step: "ready" }),
    "/api/about": () => Response.json({ version: "0.1.0", update: null, unreachable: false }),
    "/api/lock": () => Response.json({ state: "free" }),
    "/api/runs/current": () => Response.json(null),
    "/api/amazon": () => Response.json({ state: "signed-in", runRefused: null }),
    "/api/log": () => Response.json({ state: "ready", entries: [], more: false, last: null, logUrl: null }),
  };
  vi.stubGlobal(
    "fetch",
    vi.fn(async (path: string, init?: RequestInit) => {
      asked.push({ path, method: init?.method ?? "GET" });
      if (path === "/api/months") return months();
      // An opened item is asked for. Nothing can be done with any here: tests/web-items.test.tsx has the buttons.
      const opened = VIEW.items.open.find((i) => path === `/api/items/${encodeURIComponent(i.id!)}`);
      if (opened) return Response.json(detailOf(opened, { label: false }));
      // So is a bank line: tests/web-line-form.test.tsx has its form.
      const line = VIEW.months[0]!.lines.find((l) => path === `/api/lines/${encodeURIComponent(l.key!)}`);
      if (line) return Response.json(lineDetail(line));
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

const reads = () => asked.filter((a) => a.path === "/api/months").length;
const address = () => window.location.pathname + window.location.search;
const button = (name: string) => screen.getByRole("button", { name });
const title = (name: string) => screen.findByRole("heading", { name, level: 1 });
const rowOf = (name: string) => within(screen.getByRole("button", { name }).closest("tr")!);
async function openOctober(view: MonthsView = VIEW) {
  months = () => Response.json(view);
  window.history.replaceState(null, "", "/?month=2026-10");
  render(<App />);
  await title("October 2026");
}

describe("a month's page", () => {
  it("shows how much is left, the gaps, the folds closed, and the loose receipts beside them", async () => {
    await openOctober();

    expect(screen.getByText("7 items left")).toBeTruthy();
    expect(screen.getByText("1 of 4 bank lines is finished.")).toBeTruthy();
    expect(rowOf("Example Books").getByText("No receipt")).toBeTruthy();
    expect(rowOf("Example Books").getByText("Ask Someone")).toBeTruthy();
    expect(rowOf("Example Kiosk").getByText("No Category")).toBeTruthy();
    expect(rowOf("Cash, October 2026").getByText("Unaccounted")).toBeTruthy();
    for (const hidden of ["Example Cafe", "Example Bakery", "A shared folder"])
      expect(screen.queryByText(hidden)).toBeNull();
    const loose = within(screen.getByRole("region", { name: "Loose Receipts" }));
    expect(loose.getByRole("heading", { name: "Loose Receipts, 3" })).toBeTruthy();
    expect(loose.getAllByRole("button").map((b) => b.textContent)).toEqual([
      "Books receipt",
      "Bakery receipt",
      "A faint scan",
    ]);
    expect(within(screen.getByRole("region", { name: "Other Items" })).getByText("A line that is gone")).toBeTruthy();
  });

  it("opens and closes a line in place, anywhere on it", async () => {
    const user = userEvent.setup();
    await openOctober();

    await user.click(rowOf("Example Books").getByText("€24.90"));

    expect(button("Example Books").getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByText("It has no receipt yet.")).toBeTruthy();
    // A click on what it says doesn't close it.
    await user.click(screen.getByText("It has no receipt yet."));
    await user.click(button("Example Kiosk"));
    expect(screen.queryByText("It has no receipt yet.")).toBeNull();
    expect(screen.getByText("It has no Category.")).toBeTruthy();
    await user.click(button("Example Kiosk"));
    expect(screen.queryByText("It has no Category.")).toBeNull();
  });

  it("opens each fold with a click, and a waiting line says when it needs the admin", async () => {
    const user = userEvent.setup();
    await openOctober();
    expect(screen.getByText("It needs you from 17.11.2026.")).toBeTruthy();

    await user.click(button("1 Line Waiting"));
    await user.click(button("1 Finished Line"));

    expect(rowOf("Example Cafe").getByText(WAITS)).toBeTruthy();
    expect(screen.getByText("Example Bakery")).toBeTruthy();
    await user.click(button("1 Line Waiting"));
    expect(screen.queryByText("Example Cafe")).toBeNull();
  });

  it("marks the lines a picked receipt names in words, says so, and marks none for one that names none", async () => {
    const user = userEvent.setup();
    await openOctober();

    await user.click(button("Books receipt"));
    expect(rowOf("Example Books").getByText(FITS)).toBeTruthy();
    expect(screen.getAllByText(FITS)).toHaveLength(1);
    expect(
      screen.getByText("1 bank line is marked. This receipt may be for it: Example Books, 03.10.2026, €24.90."),
    ).toBeTruthy();
    expect(screen.getByText("Receipts inbox")).toBeTruthy();

    // Its line is a finished one, so that fold opens.
    await user.click(button("Bakery receipt"));
    expect(within(screen.getByText("Example Bakery").closest("tr")!).getByText(COPY)).toBeTruthy();
    expect(rowOf("Example Books").getByText("No receipt")).toBeTruthy();

    await user.click(button("A faint scan"));
    expect(screen.queryByText(FITS)).toBeNull();
    await user.click(button("A faint scan"));
    expect(button("A faint scan").getAttribute("aria-expanded")).toBe("false");
  });

  it("shows a closed slip's label, and once open says it only among the rest", async () => {
    const user = userEvent.setup();
    await openOctober();
    expect(screen.getAllByText("Waiting for the Vendor")).toHaveLength(1);

    await user.click(button("A line that is gone"));

    expect(screen.getByText("Waiting for the Vendor").tagName).toBe("DD");
  });

  it("says what a picked receipt marks in a live region that was there before it", async () => {
    const user = userEvent.setup();
    await openOctober();
    const empty = screen.getAllByRole("status").filter((region) => region.textContent === "");

    await user.click(button("Books receipt"));

    const said = screen.getByText(/^1 bank line is marked\./);
    expect(said.getAttribute("role")).toBe("status");
    expect(empty).toContain(said);
  });

  it("heads each cell of a bank line, for a window too narrow for the columns' own heads", async () => {
    await openOctober();
    const heads = ["Date", "Bank Line", "Amount", "Category", "Receipt"];
    for (const head of heads) expect(rowOf("Example Books").getByText(head)).toBeTruthy();
    // Cash has no Category, so nothing stands under one.
    expect(rowOf("Cash, October 2026").queryByText("Category")).toBeNull();
  });

  it("works from the keyboard alone, from the list to a picked receipt and back", async () => {
    const user = userEvent.setup();
    render(<App />);
    (await screen.findByRole("button", { name: "October 2026" })).focus();
    await user.keyboard("{Enter}");
    expect(document.activeElement).toBe(await title("October 2026"));

    const tabTo = async (name: string) => {
      for (let i = 0; i < 30 && document.activeElement?.textContent !== name; i++) await user.tab();
      expect(document.activeElement?.textContent).toBe(name);
    };
    await tabTo("Example Books");
    await user.keyboard("{Enter}");
    expect(screen.getByText("It has no receipt yet.")).toBeTruthy();
    await tabTo("1 Line Waiting");
    await user.keyboard(" ");
    expect(screen.getByText("Example Cafe")).toBeTruthy();
    await tabTo("Books receipt");
    await user.keyboard("{Enter}");
    expect(screen.getByText(FITS)).toBeTruthy();

    button("Show All Months").focus();
    await user.keyboard("{Enter}");
    expect(document.activeElement).toBe(await title("Months"));
  });

  it("says so when the month is finished", async () => {
    await openOctober(DONE);

    expect(screen.getByText("Done")).toBeTruthy();
    expect(screen.getByText("Nothing is left in October 2026.")).toBeTruthy();
    expect(button("1 Finished Line").getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByRole("region", { name: "Loose Receipts" })).toBeNull();
  });

  it("says when the items that runs added couldn't be read, and doesn't call the month done", async () => {
    const missing = "The Needs attention tab can't be read, so only what the finance sheet shows is here.";
    await openOctober({ ...DONE, items: { ...DONE.items, missing, unread: true } });

    expect(screen.getByText(missing)).toBeTruthy();
    expect(screen.queryByText("Done")).toBeNull();
  });

  it("says that the sheet has no tab for the month, with the way back", async () => {
    const user = userEvent.setup();
    window.history.replaceState(null, "", "/?month=2025-01");
    render(<App />);
    expect(await screen.findByText("The test copy has no tab for this month.")).toBeTruthy();

    await user.click(button("Show All Months"));

    expect(await screen.findByRole("button", { name: "October 2026" })).toBeTruthy();
    expect(address()).toBe("/");
  });

  it("shows a failed read with the stuck panel and Read Again, and the month once it can be read", async () => {
    const user = userEvent.setup();
    answers["/api/problems/p1"] = () =>
      Response.json({
        problemId: "p1",
        sameAs: "p1",
        title: "The months couldn't be read",
        stuck: "Why.",
        kept: "",
        works: [],
      });
    months = () => Response.json({ error: "Couldn't read the sheet.", problemId: "p1" }, { status: 502 });
    window.history.replaceState(null, "", "/?month=2026-10");
    render(<App />);
    expect(await screen.findByText("Couldn't read the sheet.")).toBeTruthy();
    expect(await screen.findByText("The months couldn't be read")).toBeTruthy();

    months = () => Response.json(VIEW);
    await user.click(button("Read Again"));

    expect(await title("October 2026")).toBeTruthy();
  });
});

describe("the month in the address", () => {
  it("is kept by Back, Forward and a reload", async () => {
    const user = userEvent.setup();
    const { unmount } = render(<App />);
    await user.click(await screen.findByRole("button", { name: "October 2026" }));
    expect([address(), reads()]).toEqual(["/?month=2026-10", 1]);

    const go = (move: () => void) =>
      act(async () => {
        move();
        await new Promise((resolve) => window.addEventListener("popstate", resolve, { once: true }));
      });
    await go(() => window.history.back());
    expect(await title("Months")).toBeTruthy();
    await go(() => window.history.forward());
    expect(await title("October 2026")).toBeTruthy();

    unmount();
    render(<App />);
    expect(await title("October 2026")).toBeTruthy();
  });
});

describe("when it reads again", () => {
  it("is on Read Again, keeping what is open, with the page from before until the answer comes", async () => {
    const user = userEvent.setup();
    await openOctober();
    await user.click(button("Example Books"));
    let send!: (res: Response) => void;
    months = () => new Promise((resolve) => (send = resolve));

    await user.click(button("Read Again"));
    expect(screen.getByText("7 items left")).toBeTruthy();
    await act(async () => send(Response.json(octoberView({ lines: [books], open: [onLine(1, books)] }))));

    expect(screen.getByText("1 item left")).toBeTruthy();
    expect(button("Example Books").getAttribute("aria-expanded")).toBe("true");
  });

  it("keeps the page, what is open and the focus when the read fails, and says so above it until one goes well", async () => {
    const user = userEvent.setup();
    const stale = "Couldn't read the sheet. This page shows what was read on 10.11.2026.";
    await openOctober();
    await user.click(button("Example Books"));
    await user.click(button("Books receipt"));
    months = () => Response.json({ error: "Couldn't read the sheet." }, { status: 502 });

    await user.click(button("Read Again"));

    expect((await screen.findByRole("alert")).textContent).toBe(stale);
    expect(document.activeElement).toBe(button("Read Again"));
    expect(screen.getByRole("heading", { name: "October 2026", level: 1 })).toBeTruthy();
    expect(button("Example Books").getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByText(FITS)).toBeTruthy();
    expect(screen.getAllByRole("button", { name: "Read Again" })).toHaveLength(1);

    // The list says it too, with what it showed.
    await user.click(button("Show All Months"));
    expect(screen.getByText(stale)).toBeTruthy();
    expect(button("October 2026")).toBeTruthy();
    months = () => Response.json(VIEW);
    await user.click(button("Read Again"));
    await waitFor(() => expect(screen.queryByText(stale)).toBeNull());
  });

  it("is when the window comes back into focus, at most every 30 seconds, and when a run elsewhere ends", async () => {
    vi.useFakeTimers();
    answers["/api/lock"] = () => Response.json({ state: "held", ours: false, banner: "A run is going." });
    window.history.replaceState(null, "", "/?month=2026-10");
    render(<App />);
    // The months are read once setup has answered.
    await act(() => vi.advanceTimersByTimeAsync(0));
    await act(() => vi.advanceTimersByTimeAsync(10_000));
    await act(async () => void window.dispatchEvent(new Event("focus")));
    expect(reads()).toBe(1);
    await act(() => vi.advanceTimersByTimeAsync(20_000));
    await act(async () => void window.dispatchEvent(new Event("focus")));
    expect(reads()).toBe(2);

    answers["/api/lock"] = () => Response.json({ state: "free" });
    await act(() => vi.advanceTimersByTimeAsync(20_000));
    expect(reads()).toBe(3);
  });

  it("is when the admin comes back to it from another page, and it only ever reads", async () => {
    const user = userEvent.setup();
    await openOctober();
    await user.click(screen.getByRole("link", { name: "Runs" }));
    expect(reads()).toBe(1);

    await user.click(screen.getByRole("link", { name: /^Months/ }));

    expect(await title("October 2026")).toBeTruthy();
    await waitFor(() => expect(reads()).toBe(2));
    expect(new Set(asked.map((a) => a.method))).toEqual(new Set(["GET"]));
  });
});

describe("Months", () => {
  it("says what its numbers count, and what more needs the admin", async () => {
    render(<App />);
    expect(await screen.findByText(/The tiles and the table count bank lines\./)).toBeTruthy();
    // The cash, three receipts and the line that is gone.
    expect(rowOf("October 2026").getByText("5 more items need you, on no bank line.")).toBeTruthy();
  });

  it("tags no month Done when the items that runs added couldn't be read", async () => {
    const month = { ...DONE.months[0]!, state: "done", stateLabel: "Done" } as const;
    months = () => Response.json({ ...DONE, months: [month], items: { ...DONE.items, unread: true } });
    render(<App />);
    await screen.findByRole("button", { name: "October 2026" });

    expect(rowOf("October 2026").getByText("Not Known")).toBeTruthy();
    expect(rowOf("October 2026").queryByText("Done")).toBeNull();
  });

  it("lists the items in no month under the server's sentence, each opening in place", async () => {
    const user = userEvent.setup();
    render(<App />);
    const none = within(await screen.findByRole("region", { name: "In No Month" }));
    expect(none.getByText("1 item is in no month, so no month's page lists it.")).toBeTruthy();

    await user.click(none.getByRole("button", { name: "A shared folder" }));

    expect(none.getByText("Label")).toBeTruthy();
    await user.click(none.getByRole("button", { name: "A shared folder" }));
    expect(none.queryByText("Label")).toBeNull();
  });
});

describe("the sidebar", () => {
  it("says how many items need the admin, as the server counts them, on every page", async () => {
    window.history.replaceState(null, "", "/runs");
    render(<App />);
    expect(await screen.findByRole("link", { name: `Months ${VIEW.items.needsYou} items need you` })).toBeTruthy();
  });

  it("has no count when nothing does", async () => {
    await openOctober(DONE);
    expect(screen.getByRole("link", { name: "Months" })).toBeTruthy();
  });
});

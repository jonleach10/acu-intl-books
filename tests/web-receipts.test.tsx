// Filing receipts in the browser's place (jsdom), in the whole app: what each click asks for and sends, that one press
// never files two, that the next receipt is there while the last one saves, where the focus goes, and that a filing goes on
// while the admin is elsewhere. What it says is app-receipts-view.test.ts's, on Node. Made-up data only.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ScanDetail, UndoPreview } from "../src/app/api";
import { App } from "../src/app/web/App";
import { TOO_SOON_MS } from "../src/app/web/receipts-view";
import { NO_ITEMS } from "./helpers/items-view";
import { bankLine, halfFiled, OFFER, scan, waits, withTip } from "./helpers/receipts-pile";
import { reportsOffered } from "./helpers/reports-offered";

const [A, B, C] = ["Bakery", "Cinema", "Florist"] as const;
const YES = "Yes, File It";
const FILED = () => Response.json({ change: "c1" });
const PREVIEW: UndoPreview = {
  entry: null,
  undo: [{ what: "Filed the receipt for Bakery", effect: "Clears Receipt" }],
  kept: [],
  confirm: "Undo Change",
  nothing: null,
  digest: "digest-1",
};

type Answer = () => Response | Promise<Response>;
let answers: Record<string, Answer>;
let asked: { path: string; method: string; body?: unknown }[];

const pileOf = (...names: string[]) =>
  Response.json({ receipts: names.map((n) => waits(n)), waiting: 0, missing: null });
const withScans = (...details: ScanDetail[]) => {
  for (const detail of details) answers[`GET /api/scans/${detail.id}`] = () => Response.json(detail);
};

beforeEach(() => {
  asked = [];
  window.history.replaceState(null, "", "/receipts");
  answers = {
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
    "GET /api/scans": () => pileOf(A, B, C),
    "GET /api/undo/changes/c1": () => Response.json(PREVIEW),
  };
  withScans(scan(A), scan(B), scan(C));
  vi.stubGlobal(
    "fetch",
    vi.fn(async (path: string, init?: RequestInit) => {
      const method = init?.method ?? "GET";
      asked.push({ path, method, body: typeof init?.body === "string" ? JSON.parse(init.body) : undefined });
      const answer = answers[`${method} ${path}`];
      if (answer === undefined) throw new Error(`Nothing answers ${method} ${path}`);
      return answer();
    }),
  );
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  window.history.replaceState(null, "", "/");
});

const count = (path: string) => asked.filter((a) => a.path === path && a.method === "GET").length;
const posts = () => asked.filter((a) => a.method === "POST");
const button = (name: string) => screen.findByRole("button", { name });
const line = () => within(screen.getByRole("region", { name: "Its bank line" }));
const pictures = () => [...document.querySelectorAll<HTMLImageElement>(".filing__pages img")];
const picture = (name: string) => pictures().find((img) => img.getAttribute("src") === `/api/scans/${name}/pages/1`)!;
const isInert = (el: HTMLElement) => el.getAttribute("aria-disabled") === "true";
const focused = () => document.activeElement?.textContent;

/** The receipt in front has been there for a moment. */
const moment = () => act(() => new Promise((resolve) => setTimeout(resolve, TOO_SOON_MS + 20)));
/** Every picture on the page is drawn, and the receipt has been there for a moment. */
async function drawn() {
  for (const img of pictures()) fireEvent.load(img);
  await moment();
}
/** Opens the screen, with the receipt in front and the next one on the page. */
async function openReceipts() {
  render(<App />);
  await waitFor(() => expect(pictures()).toHaveLength(2));
  await drawn();
  return userEvent.setup();
}
/** Holds the answer to a filing until the test sends it. */
function held(name: string) {
  let answer!: (res: Response) => void;
  answers[`POST /api/scans/${name}/file`] = () => new Promise((resolve) => (answer = resolve));
  return (res: Response) => act(async () => answer(res));
}

describe("the older receipts", () => {
  it("come up at a click, and the new ones again at another, each with the focus on what is in front", async () => {
    answers["GET /api/scans"] = () =>
      Response.json({ receipts: [waits(A), waits(B, { isOlder: true })], waiting: 0, missing: null });
    render(<App />);
    await waitFor(() => expect(pictures()).toHaveLength(1));
    const user = userEvent.setup();
    expect(line().getByText("Bakery")).toBeTruthy();
    await user.click(await button("Go Through Older Ones"));
    await waitFor(() => expect(line().getByText("Cinema")).toBeTruthy());
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("Older receipts: 1 to go");
    expect(document.activeElement?.closest(".filing__front")).not.toBeNull();
    await user.click(await button("Back to New Receipts"));
    await waitFor(() => expect(line().getByText("Bakery")).toBeTruthy());
    expect(posts()).toEqual([]);
  });
});

describe("another bank line", () => {
  const FIND = `GET /api/scans/${A}/bank-lines?q=flor`;
  const OFFERED = `GET /api/scans/${A}/offer?year=2026&key=key%20Florist`;
  const { year, key, name, vendor, date, amount, month, taken, takenBy } = bankLine(C);
  const FLORIST = { year, key, name, vendor, date, amount, month, taken, takenBy };
  const typeIn = async (user: ReturnType<typeof userEvent.setup>, text: string) =>
    user.type(await screen.findByRole("searchbox", { name: "Vendor, date or amount" }), text);

  it("is searched for once the typing stops, picked, and filed by Yes, File It with its own mark", async () => {
    answers[FIND] = () => Response.json({ lines: [FLORIST], says: null });
    answers[OFFERED] = () => Response.json({ offer: { ...OFFER, mark: "mark-florist" }, why: null });
    answers[`POST /api/scans/${A}/file`] = FILED;
    const user = await openReceipts();
    const another = await button("Another Line");
    expect(another.getAttribute("aria-expanded")).toBe("false");
    await user.click(another);
    expect(another.getAttribute("aria-expanded")).toBe("true");
    await typeIn(user, "flor");
    await user.click(await button("Pick This Line: Florist, 05.10.2026, €13.40"));
    expect(asked.filter((a) => a.path.includes("/bank-lines")).map((a) => a.path)).toEqual([FIND.slice(4)]);
    expect(posts()).toEqual([]);
    expect(focused()).toBe("This is the bank line you picked.");
    expect(line().getByText("Florist")).toBeTruthy();
    expect(screen.queryByRole("searchbox")).toBeNull();
    await moment();
    expect(count(OFFERED.slice(4))).toBe(1);
    await user.click(await button(YES));
    expect(posts().map(({ path, body }) => [path, body])).toEqual([
      [`/api/scans/${A}/file`, { line: { year: 2026, key: "key Florist" }, mark: "mark-florist" }],
    ]);
  });

  it("that got no offer can be picked again, and that it can't be filed on gives the search back", async () => {
    withScans(scan(A, { reason: "No text was found on this receipt.", bank: { says: null, lines: [] } }));
    answers[FIND] = () => Response.json({ lines: [FLORIST], says: null });
    answers[OFFERED] = () => Response.json({ error: "The app couldn't reach Google." }, { status: 502 });
    const user = await openReceipts();
    await typeIn(user, "flor");
    await user.click(await button("Pick This Line: Florist, 05.10.2026, €13.40"));
    const why = "That bank line has something under Receipt already.";
    expect(await line().findByText("The app couldn't reach Google.")).toBeTruthy();
    answers[OFFERED] = () => Response.json({ offer: null, why });
    await user.click(await button("Try Again"));
    expect(await line().findByText(why)).toBeTruthy();
    expect(focused()).toBe("This is the bank line you picked.");
    expect(screen.getByRole("searchbox")).toHaveProperty("value", "flor");
    expect(posts()).toEqual([]);
  });

  const UNREAD = scan(A, { reason: "No text was found on this receipt.", bank: { says: null, lines: [] } });
  const UNREACHED = () => Response.json({ error: "The app couldn't reach Google." }, { status: 502 });
  const FOUND = () => Response.json({ lines: [FLORIST], says: null });
  const OFFER_OF_IT = () => Response.json({ offer: { ...OFFER, mark: "mark-florist" }, why: null });
  const PICK = "Pick This Line: Florist, 05.10.2026, €13.40";

  it("keeps the focus on the picked line when its offer is asked for again and comes", async () => {
    withScans(UNREAD);
    answers[FIND] = FOUND;
    answers[OFFERED] = UNREACHED;
    const user = await openReceipts();
    await typeIn(user, "flor");
    await user.click(await button(PICK));
    await line().findByText("The app couldn't reach Google.");
    answers[OFFERED] = OFFER_OF_IT;
    await user.click(await button("Try Again"));
    await waitFor(() => expect(line().queryByText("The app couldn't reach Google.")).toBeNull());
    expect(focused()).toBe("This is the bank line you picked.");
  });

  it("keeps the focus in the search field when the search is tried again", async () => {
    withScans(UNREAD);
    answers[FIND] = UNREACHED;
    const user = await openReceipts();
    await typeIn(user, "flor");
    await line().findByText("The app couldn't reach Google.");
    answers[FIND] = FOUND;
    await user.click(await button("Try Again"));
    await button(PICK);
    expect(document.activeElement).toBe(screen.getByRole("searchbox"));
  });

  it("leaves the admin in the search field when the picked line's offer comes late and refuses", async () => {
    answers[FIND] = FOUND;
    let answer!: (res: Response) => void;
    answers[OFFERED] = () => new Promise((resolve) => (answer = resolve));
    const user = await openReceipts();
    await user.click(await button("Another Line"));
    await typeIn(user, "flor");
    await user.click(await button(PICK));
    await user.click(await button("Another Line"));
    const field = screen.getByRole("searchbox");
    await user.click(field);
    const why = "That bank line has something under Receipt already.";
    await act(async () => answer(Response.json({ offer: null, why })));
    expect(await line().findByText(why)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Another Line" })).toBeNull();
    expect(document.activeElement).toBe(field);
  });

  it("is said to be checked, and then that it's ready, in a status that was there before", async () => {
    withScans(UNREAD);
    answers[FIND] = FOUND;
    let answer!: (res: Response) => void;
    answers[OFFERED] = () => new Promise((resolve) => (answer = resolve));
    const user = await openReceipts();
    const [status] = line().getAllByRole("status");
    expect(status!.textContent).toBe("");
    await typeIn(user, "flor");
    await user.click(await button(PICK));
    await waitFor(() => expect(status!.textContent).toBe("Checking this bank line..."));
    await act(async () => answer(OFFER_OF_IT()));
    await moment();
    expect(status!.textContent).toBe("This bank line is ready. Click Yes, File It to file the receipt.");
    expect(line().getAllByRole("status")).toEqual([status]);
  });

  // A screen reader says only what is put into a region that is there already, and `display: none` takes it away. Its line
  // is kept free, so that what is under it stays where it is when the words come. How that looks is for the shots.
  it("keeps the search's status there, with its room, while it says nothing", () => {
    const css = readFileSync(join(import.meta.dirname, "../src/app/web/styles/app.css"), "utf8");
    expect(/\.line-choice > p \{([^}]*)\}/.exec(css)?.[1]).toMatch(/min-height:\s*1lh/);
    expect(css).not.toContain(".line-choice > p:empty");
  });
});

// The pages took the whole frame, so the notice under them ran out of it, over the text below. No test here has a layout:
// how it looks is for the shots.
it("leaves room in the receipt's frame for a notice under its pages", () => {
  const css = readFileSync(join(import.meta.dirname, "../src/app/web/styles/app.css"), "utf8");
  expect(/\.filing__receipt \{([^}]*)\}/.exec(css)?.[1]).toMatch(/display:\s*flex;\s*flex-direction:\s*column/);
  expect(/\.filing__pages \{([^}]*)\}/.exec(css)?.[1]).toMatch(/flex:\s*1 1 0/);
});

describe("filing", () => {
  it("sends the line and the mark on screen, and the next receipt is there at once, already asked for", async () => {
    const send = held(A);
    const user = await openReceipts();
    const next = picture(B);
    expect(next.closest<HTMLElement>(".filing__pages")!.hidden).toBe(true);
    await user.click(await button(YES));
    expect(posts().map(({ path, body }) => [path, body])).toEqual([
      ["/api/scans/Bakery/file", { line: { year: 2026, key: "key Bakery" }, mark: "mark-1" }],
    ]);
    // The same picture, not one that has to be fetched once more.
    expect(picture(B)).toBe(next);
    expect(next.closest<HTMLElement>(".filing__pages")!.hidden).toBe(false);
    expect(line().getByText("Cinema")).toBeTruthy();
    expect(await button("1 receipt is still being saved")).toBeTruthy();
    expect(count("/api/scans/Cinema")).toBe(1);

    await moment();
    expect(isInert(await button(YES))).toBe(false);
    await send(FILED());
    expect(screen.getByText("Filed")).toBeTruthy();
    expect(await button("Undo: Bakery, 05.10.2026, €13.40")).toBeTruthy();
  });

  it("waits for the receipt's own picture", async () => {
    render(<App />);
    await waitFor(() => expect(pictures()).toHaveLength(2));
    await moment();
    const user = userEvent.setup();
    expect(isInert(await button(YES))).toBe(true);
    fireEvent.load(picture(B));
    await user.click(await button(YES));
    expect(posts()).toEqual([]);
    fireEvent.load(picture(A));
    await user.click(await button(YES));
    expect(posts()).toHaveLength(1);
  });

  it("files one receipt for a double click, also when the answer comes between the two", async () => {
    answers["POST /api/scans/Bakery/file"] = FILED;
    answers["POST /api/scans/Cinema/file"] = FILED;
    const user = await openReceipts();
    // Before the screen is drawn again.
    const yes = await button(YES);
    act(() => {
      yes.click();
      yes.click();
    });
    expect(await screen.findByText("Filed")).toBeTruthy();
    // On the next receipt, a moment after it came up.
    await user.click(await button(YES));
    expect(posts().map((p) => p.path)).toEqual(["/api/scans/Bakery/file"]);
  });

  it("files one receipt for a key that is held down, and one more for the next press", async () => {
    answers["POST /api/scans/Bakery/file"] = FILED;
    answers["POST /api/scans/Cinema/file"] = FILED;
    const user = await openReceipts();
    expect(focused()).toBe(YES);
    await user.keyboard("{Enter}");
    expect(await screen.findByText("Filed")).toBeTruthy();
    expect(focused()).toBe(YES);
    await moment();
    // A browser clicks for each keydown that isn't refused, and marks those of a key that is held down.
    const goesOn = () => fireEvent.keyDown(document.activeElement!, { key: "Enter", repeat: true });
    expect(goesOn()).toBe(false);
    (await button("Leave for Later")).focus();
    expect(goesOn()).toBe(false);
    (await button(YES)).focus();
    await user.keyboard("{Enter}");
    expect(posts().map((p) => p.path)).toEqual(["/api/scans/Bakery/file", "/api/scans/Cinema/file"]);
  });

  it("asks why the amounts differ, and sends the reason", async () => {
    withScans(scan(A, { bank: { says: null, lines: [withTip(A)] } }));
    answers["POST /api/scans/Bakery/file"] = FILED;
    const user = await openReceipts();
    // Enter files nothing here before something is chosen.
    expect(focused()).toBe("This looks like its bank line.");
    await user.click(await button("Another Reason"));
    await user.type(await screen.findByRole("textbox", { name: "Reason" }), "A deposit was kept");
    await user.click(await button(YES));
    expect(posts()[0]!.body).toMatchObject({ reason: { kind: "other", text: "A deposit was kept" } });
  });

  it("asks before the window closes, only while one is being saved", async () => {
    const closing = () => !window.dispatchEvent(new Event("beforeunload", { cancelable: true }));
    const send = held(A);
    const user = await openReceipts();
    expect(closing()).toBe(false);
    await user.click(await button(YES));
    expect(closing()).toBe(true);
    await send(FILED());
    expect(closing()).toBe(false);
  });

  it("goes on while the admin is on another page, and the sidebar's count goes down", async () => {
    const send = held(A);
    const user = await openReceipts();
    expect(screen.getByText("3 receipts need you")).toBeTruthy();
    await user.click(await button(YES));
    await user.click(screen.getByRole("link", { name: /^Months/ }));
    answers["GET /api/scans"] = () => pileOf(B, C);
    await send(FILED());
    expect(screen.getByText("2 receipts need you")).toBeTruthy();
    expect(screen.getByText("Filed: Bakery, 05.10.2026, €13.40")).toBeTruthy();
    await user.click(screen.getByRole("link", { name: /^Receipts/ }));
    expect(line().getByText("Cinema")).toBeTruthy();
  });
});

describe("one that wasn't filed", () => {
  it("comes back in front with why, and what was typed on the other one stays", async () => {
    withScans(scan(B, { bank: { says: null, lines: [withTip(B)] } }));
    const send = held(A);
    const user = await openReceipts();
    await user.click(await button(YES));
    await user.click(await button("Another Reason"));
    await user.type(await screen.findByRole("textbox", { name: "Reason" }), "A deposit");
    await send(Response.json({ error: "Google didn't answer. Try again." }, { status: 502 }));

    expect(line().getByText("This wasn't filed: Google didn't answer. Try again.")).toBeTruthy();
    expect(line().getByText("Bakery")).toBeTruthy();
    expect([screen.queryByText("Filed"), focused()]).toEqual([null, "This looks like its bank line."]);
    // Its picture was taken off the page, and has to be drawn once more.
    expect(isInert(await button(YES))).toBe(true);
    await drawn();
    expect(isInert(await button(YES))).toBe(false);
    await user.click(await button("Leave for Later"));
    expect(screen.getByRole<HTMLInputElement>("textbox", { name: "Reason" }).value).toBe("A deposit");
  });

  describe("and the way to report it", () => {
    const REPORT = "/report-a-problem?problem=p1";
    const title = "Filing a receipt stopped half way";
    beforeEach(() => {
      const view = { problemId: "p1", sameAs: "p1", title, stuck: "Something went wrong.", kept: "", works: [] };
      answers["GET /api/problems/p1"] = () => Response.json({ ...view, canStartAgain: false });
      answers["GET /api/support"] = () => Response.json({ name: null, email: null, problemId: "p9", unsent: [] });
    });
    /** How many of a page's links and buttons come before this one. */
    const place = (el: Element) => [...document.querySelectorAll("a, button")].indexOf(el);
    /** The filing in front is sent, and gets this answer. */
    async function answeredWith(body: object, status = 502) {
      const send = held(A);
      const user = await openReceipts();
      await user.click(await button(YES));
      await send(Response.json(body, { status }));
      return user;
    }

    it("comes after Finish Filing when it stopped half way, and opens the report on that problem", async () => {
      const send = held(A);
      const user = await openReceipts();
      await user.click(await button(YES));
      withScans(halfFiled(A));
      await send(
        Response.json(
          { error: "It stopped half way.", done: [], left: ["Its item."], problemId: "p1" },
          { status: 502 },
        ),
      );
      const finish = await button("Finish Filing");
      const report = await screen.findByRole("link", { name: `Report a Problem: ${title}` });
      expect([report.textContent, reportsOffered()]).toEqual(["Report a Problem", [REPORT]]);
      expect(place(report)).toBeGreaterThan(place(finish));

      await user.click(report);
      expect(window.location.pathname + window.location.search).toBe(REPORT);
      expect(await screen.findByText(title)).toBeTruthy();
      // The sidebar's opens on it too, and not on the latest of the app's.
      await user.click(screen.getByRole("link", { name: "Runs" }));
      await user.click(screen.getByRole("link", { name: "Report a Problem" }));
      expect(await screen.findByText(title)).toBeTruthy();
    });

    it("stands beside the sentence when nothing was filed, before the button that files it", async () => {
      await answeredWith({ error: "The app couldn't reach Google.", problemId: "p1" });
      const report = await screen.findByRole("link", { name: `Report a Problem: ${title}` });
      expect(reportsOffered()).toEqual([REPORT]);
      expect(place(report)).toBeLessThan(place(await button(YES)));
    });

    it.each<[string, number, object]>([
      ["a line that changed", 409, { error: "It changed.", offer: null }],
      ["a total that isn't sure", 422, { error: "Look at the total." }],
    ])("isn't there for %s", async (_what, status, body) => {
      await answeredWith(body, status);
      expect(await line().findByText(/^This wasn't filed: /)).toBeTruthy();
      expect(reportsOffered()).toEqual([]);
    });

    it("isn't there for a run that is going: the receipt waits for its end", async () => {
      await answeredWith({ error: "A run is going.", runGoing: true }, 409);
      expect(await button("1 receipt waits for the run to end")).toBeTruthy();
      expect(reportsOffered()).toEqual([]);
    });

    it("stands beside a receipt that couldn't be read, once, and goes when it is read", async () => {
      answers["GET /api/scans/Bakery"] = () =>
        Response.json({ error: "Couldn't read the receipts.", problemId: "p1" }, { status: 502 });
      render(<App />);
      expect((await screen.findByRole("alert")).textContent).toBe("Couldn't read the receipts.");
      expect(reportsOffered()).toEqual([REPORT]);
      withScans(scan(A));
      await userEvent.setup().click(await button("Try Again"));
      await waitFor(() => expect(reportsOffered()).toEqual([]));
    });
  });

  it("is read again when no answer came, and is told as filed only once it is", async () => {
    answers["POST /api/scans/Bakery/file"] = () => Promise.reject(new TypeError("Failed to fetch"));
    const user = await openReceipts();
    let read!: (res: Response) => void;
    answers["GET /api/scans/Bakery"] = () => new Promise((resolve) => (read = resolve));
    await user.click(await button(YES));
    expect(await line().findByText(/^No answer came, so it isn't known/)).toBeTruthy();
    expect(screen.queryByText("Filed")).toBeNull();
    await act(async () => read(Response.json({ ...halfFiled(A), finish: null })));
    expect(screen.getByText("Filed")).toBeTruthy();
    expect(line().getByText("Cinema")).toBeTruthy();
  });
});

describe("the line of those being saved", () => {
  const paths = () => posts().map((p) => p.path.replace("/api/scans/", "").replace("/file", ""));
  /** Files the receipts in front, as many as there are names, one click after the other. */
  async function file(user: ReturnType<typeof userEvent.setup>, ...names: string[]) {
    for (const name of names) {
      expect(line().getByText(name)).toBeTruthy();
      await drawn();
      await user.click(await button(YES));
    }
  }

  it("sends one at a time, in order, and tells the server which had others before it", async () => {
    const [sendA, sendB, sendC] = [A, B, C].map(held);
    const user = await openReceipts();
    await file(user, A, B, C);
    expect(screen.getByText("Saving the last 3...")).toBeTruthy();
    expect(paths()).toEqual([A]);
    await sendA!(FILED());
    expect(paths()).toEqual([A, B]);
    await sendB!(FILED());
    expect(paths()).toEqual([A, B, C]);
    await sendC!(FILED());
    expect(screen.getByText("All done")).toBeTruthy();
    expect(posts().map((p) => (p.body as { behind?: true }).behind)).toEqual([undefined, true, true]);
  });

  it("sends none after one that got no answer, and has them in the pile again", async () => {
    const user = await openReceipts();
    let fail!: (err: Error) => void;
    answers[`POST /api/scans/${A}/file`] = () => new Promise((_, reject) => (fail = reject));
    await file(user, A, B);
    await act(async () => fail(new TypeError("Failed to fetch")));
    expect(await screen.findByText("3 receipts to go")).toBeTruthy();
    expect(line().getByText("Bakery")).toBeTruthy();
    expect([paths(), screen.queryByText(/still being saved/)]).toEqual([[A], null]);
  });

  it("says on another page that they are back in the pile, until the Receipts page is opened", async () => {
    const send = held(A);
    const user = await openReceipts();
    await file(user, A, B);
    await user.click(screen.getByRole("link", { name: /^Runs/ }));
    const back = () => screen.queryByText(/are back on the Receipts page, which says why\./);
    expect(back()).toBeNull();
    await send(Response.json({ error: "The app couldn't reach Google." }, { status: 502 }));
    expect(back()?.textContent).toContain("2 receipts are back");
    await user.click(screen.getByRole("link", { name: "Open Receipts" }));
    expect(await line().findByText(/^This wasn't filed: /)).toBeTruthy();
    expect(back()).toBeNull();
    await user.click(screen.getByRole("link", { name: /^Runs/ }));
    expect(back()).toBeNull();
  });

  it("gives one back on Take Back, asks the server for nothing but the receipt, and never sends it", async () => {
    const send = held(A);
    answers[`POST /api/scans/${C}/file`] = FILED;
    const user = await openReceipts();
    await file(user, A, B, C);
    await user.click(await button("3 receipts are still being saved"));
    expect(screen.queryByRole("button", { name: /^Take Back: Bakery/ })).toBeNull();
    expect(screen.getByText("Saving...")).toBeTruthy();
    await user.click(await button("Take Back: Cinema, 05.10.2026, €13.40"));
    expect(line().getByText("Cinema")).toBeTruthy();
    // Read afresh.
    await waitFor(() => expect(count(`/api/scans/${B}`)).toBe(2));
    await send(FILED());
    expect(paths()).toEqual([A, C]);
  });

  it("waits for a run that was in the way, and shows its banner at once", async () => {
    const HELD = () => Response.json({ state: "held", ours: false, banner: "A run is going." });
    answers["POST /api/scans/Bakery/file"] = () => {
      answers["GET /api/lock"] = HELD;
      return Response.json({ error: "A run is going.", runGoing: true }, { status: 409 });
    };
    const user = await openReceipts();
    await user.click(await button(YES));
    expect(await screen.findByText("A run is going.")).toBeTruthy();
    expect(await button("1 receipt waits for the run to end")).toBeTruthy();
    await drawn();
    expect(line().getByText("A run is going. This is saved once it ends.")).toBeTruthy();
    await user.click(await button(YES));
    expect(await button("2 receipts wait for the run to end")).toBeTruthy();
    expect(paths()).toEqual([A]);
  });

  it("goes on by itself once the run in the way is over, and asks nothing before that", async () => {
    vi.useFakeTimers();
    try {
      const pass = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));
      answers["POST /api/scans/Bakery/file"] = () => {
        answers["GET /api/lock"] = () => Response.json({ state: "held", ours: false, banner: "A run is going." });
        return Response.json({ error: "A run is going.", runGoing: true }, { status: 409 });
      };
      render(<App />);
      await pass(100);
      for (const img of pictures()) fireEvent.load(img);
      await pass(TOO_SOON_MS + 20);
      fireEvent.click(screen.getByRole("button", { name: YES }));
      // The page is drawn again only between two passes.
      for (let i = 0; i < 10; i++) await pass(10_000);
      expect(paths()).toEqual([A]);
      answers["GET /api/lock"] = () => Response.json({ state: "free" });
      answers["POST /api/scans/Bakery/file"] = FILED;
      for (let i = 0; i < 3; i++) await pass(10_000);
      expect(paths()).toEqual([A, A]);
      expect(screen.getByText("Filed")).toBeTruthy();
    } finally {
      vi.useRealTimers();
    }
  });

  it.each(["failed", "stopped"] as const)("goes on by itself after this app's own run %s", async (outcome) => {
    // Not all of them: a stream's reads need some.
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
    try {
      const pass = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));
      const run = { runId: "r1", kind: "mark-no-receipt", what: "Mark rows", step: null, message: null };
      let events!: ReadableStreamDefaultController<Uint8Array>;
      answers["GET /api/lock"] = () => Response.json({ state: "held", ours: true, banner: "A run is going." });
      answers["GET /api/runs/current"] = () => Response.json({ ...run, state: "running", outcome: null });
      answers["GET /api/runs/r1/events"] = () =>
        new Response(new ReadableStream<Uint8Array>({ start: (c) => void (events = c) }));
      answers["POST /api/scans/Bakery/file"] = FILED;
      render(<App />);
      await pass(100);
      for (const img of pictures()) fireEvent.load(img);
      await pass(TOO_SOON_MS + 20);
      fireEvent.click(screen.getByRole("button", { name: YES }));
      for (let i = 0; i < 4; i++) await pass(10_000);
      expect(paths()).toEqual([]);

      answers["GET /api/lock"] = () => Response.json({ state: "free" });
      answers["GET /api/runs/current"] = () =>
        Response.json({ ...run, state: "done", outcome, message: "It ended.", problemId: null });
      const done = JSON.stringify({ type: "done", outcome, counts: {}, message: "It ended." });
      await act(async () => {
        events.enqueue(new TextEncoder().encode(`data: ${done}\n\n`));
        events.close();
      });
      for (let i = 0; i < 3; i++) await pass(10_000);
      expect(paths()).toEqual([A]);
      expect(screen.queryByText(/for the run to end/)).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it("sends one whose turn it isn't yet again after the time the server gave, and not sooner", async () => {
    vi.useFakeTimers();
    try {
      const pass = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));
      const sendA = held(A);
      answers[`POST /api/scans/${B}/file`] = () =>
        Response.json({ error: "Not yet.", notYetMs: 20_000 }, { status: 409 });
      render(<App />);
      await pass(100);
      for (let i = 0; i < 2; i++) {
        for (const img of pictures()) fireEvent.load(img);
        await pass(TOO_SOON_MS + 20);
        fireEvent.click(screen.getByRole("button", { name: YES }));
        await pass(10);
      }
      await sendA(FILED());
      await pass(19_000);
      expect(paths()).toEqual([A, B]);
      expect(screen.getByRole("button", { name: "1 receipt is still being saved" })).toBeTruthy();
      // The same time once more: a second pause as long as the first.
      await pass(2_000);
      expect(paths()).toEqual([A, B, B]);
      answers[`POST /api/scans/${B}/file`] = FILED;
      await pass(20_100);
      await pass(10);
      expect(paths()).toEqual([A, B, B, B]);
      expect(screen.queryByText(/still being saved/)).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it("holds back a run's start with the reason", async () => {
    const send = held(A);
    const user = await openReceipts();
    await user.click(await button(YES));
    await user.click(screen.getByRole("link", { name: /^Months/ }));
    const start = await button("Bring In Receipts");
    expect(start).toHaveProperty("disabled", true);
    expect(screen.getAllByText("1 receipt is still being saved. Try again once it is.").length).toBeGreaterThan(0);
    await send(FILED());
    expect(start).toHaveProperty("disabled", false);
  });
});

describe("what the browser keeps for the next start", () => {
  const CLOSED = "The app closed while 1 receipt was still being saved. If it wasn't saved, it's here again.";
  /** The page goes without a word, as in a crash, and opens again. */
  const startAgain = async () => {
    cleanup();
    return openReceipts();
  };

  it("is a number alone while one isn't saved, and nothing once it is", async () => {
    const send = held(A);
    const user = await openReceipts();
    expect(localStorage).toHaveLength(0);
    await user.click(await button(YES));
    expect(Object.entries(localStorage)).toEqual([["receipts-not-saved", "1"]]);
    await send(FILED());
    expect(localStorage).toHaveLength(0);
  });

  it("is said once after a crash", async () => {
    held(A);
    const user = await openReceipts();
    await user.click(await button(YES));
    const next = await startAgain();
    expect(screen.getByText(CLOSED)).toBeTruthy();
    expect(localStorage).toHaveLength(0);
    await next.click(screen.getByRole("link", { name: "Runs" }));
    await next.click(screen.getByRole("link", { name: /^Receipts/ }));
    expect(screen.queryByText(CLOSED)).toBeNull();
  });

  it("breaks nothing when the browser refuses it", async () => {
    for (const does of ["getItem", "setItem", "removeItem"] as const)
      vi.spyOn(Storage.prototype, does).mockImplementation(() => {
        throw new DOMException("No", "SecurityError");
      });
    answers["POST /api/scans/Bakery/file"] = FILED;
    const user = await openReceipts();
    await user.click(await button(YES));
    expect(await screen.findByText("Filed")).toBeTruthy();
  });
});

describe("Quit while receipts are being saved", () => {
  beforeEach(() => {
    // jsdom draws no modal dialog.
    HTMLDialogElement.prototype.showModal = function () {
      this.open = true;
    };
    HTMLDialogElement.prototype.close = function () {
      this.open = false;
    };
  });
  const quits = () => posts().filter((p) => p.path === "/api/quit").length;
  async function twoInLine() {
    const send = held(A);
    answers["POST /api/quit"] = () => new Response(null, { status: 202 });
    const user = await openReceipts();
    await user.click(await button(YES));
    await drawn();
    await user.click(await button(YES));
    await user.click(await button("Quit"));
    return { send, user };
  }

  it("asks first, and quits without those that wait once the one on its way is saved", async () => {
    const { send, user } = await twoInLine();
    expect(await screen.findByText("2 receipts aren't saved yet")).toBeTruthy();
    expect(quits()).toBe(0);
    await user.click(await button("Quit Without It"));
    expect(quits()).toBe(0);
    await send(FILED());
    expect(quits()).toBe(1);
    expect(posts().map((p) => p.path)).not.toContain(`/api/scans/${B}/file`);
    // The admin knows already.
    expect(localStorage).toHaveLength(0);
    expect(await screen.findByText("Open it from the Dock.")).toBeTruthy();
  });

  it("stays open when the one on its way is refused, shows why, and goes on with the other", async () => {
    answers[`POST /api/scans/${B}/file`] = FILED;
    const { send, user } = await twoInLine();
    await user.click(await button("Quit Without It"));
    await send(Response.json({ error: "It changed.", offer: null }, { status: 409 }));
    expect(line().getByText("This wasn't filed: It changed.")).toBeTruthy();
    await waitFor(() => expect(posts().at(-1)?.path).toBe(`/api/scans/${B}/file`));
    expect([quits(), document.querySelector("dialog[open]")]).toEqual([0, null]);
  });

  it("goes on with the line when the admin keeps the app open, and when the server refuses", async () => {
    answers[`POST /api/scans/${B}/file`] = FILED;
    const kept = await twoInLine();
    await kept.user.click(await button("Keep the App Open"));
    expect(screen.queryByText("2 receipts aren't saved yet")).toBeNull();
    await kept.user.click(await button("Quit"));
    answers["POST /api/quit"] = () => Response.json({ error: "A run is going. Wait." }, { status: 409 });
    await kept.user.click(await button("Quit Without It"));
    await kept.send(FILED());
    expect(await screen.findByText("A run is going. Wait.")).toBeTruthy();
    await waitFor(() => expect(posts().at(-1)?.path).toBe(`/api/scans/${B}/file`));
    expect(quits()).toBe(1);
  });
});

describe("setting a receipt aside", () => {
  const ASIDE = { mark: "mark-a", rest: null };
  const lineless = (name: string) => scan(name, { aside: ASIDE, bank: { says: "No bank line fits yet.", lines: [] } });
  const TO = `POST /api/scans/${A}/set-aside`;

  it("sends the reason on one press, never twice, and its Undo puts it back in the pile", async () => {
    withScans(lineless(A), lineless(B), lineless(C));
    answers[TO] = () => Response.json({ change: "c1" });
    answers["POST /api/undo/changes/c1"] = () => {
      answers["GET /api/scans"] = () => pileOf(A, B, C);
      return Response.json({ summary: "Undid 1 change", undone: ["Set it aside"], kept: [], missed: [] });
    };
    const user = await openReceipts();
    expect(screen.queryByRole("button", { name: YES })).toBeNull();
    await user.dblClick(await button("Not a Receipt"));
    expect(posts().map(({ path, body }) => [path, body])).toEqual([
      [`/api/scans/${A}/set-aside`, { reason: "not-a-receipt", mark: "mark-a" }],
    ]);
    expect(await screen.findByText("Set aside")).toBeTruthy();
    expect(screen.getByText("2 receipts to go")).toBeTruthy();
    answers["GET /api/scans"] = () => pileOf(B, C);
    await user.click(await button("Undo: Not a receipt"));
    await user.click(await button("Undo Change"));
    expect(await screen.findByText("3 receipts to go")).toBeTruthy();
  });

  it("as a copy asks what of, keeps the focus on its button, and sends the one that is picked", async () => {
    withScans(lineless(A), lineless(B), lineless(C));
    const { year, key, name, vendor, date, amount, month } = bankLine("Trams");
    const taken = { year, key, name, vendor, date, amount, month, taken: "It has a receipt already.", takenBy: "f" };
    answers[`GET /api/scans/${A}/bank-lines?q=tram&taken=1`] = () => Response.json({ lines: [taken], says: null });
    answers[TO] = () => Response.json({ change: "c1" });
    const user = await openReceipts();
    await user.click(await button("A Copy"));
    expect([posts(), focused()]).toEqual([[], "A Copy"]);
    const pdf = screen.getByRole("link", { name: /^Open the PDF: Cinema/ });
    expect(pdf.getAttribute("href")).toBe("/api/scans/Cinema/pdf");
    await user.type(screen.getByRole("searchbox", { name: "Vendor, date or amount" }), "tram");
    await user.click(await button("It's a Copy of This: Trams, 05.10.2026, €13.40"));
    expect(posts().map((p) => p.body)).toEqual([
      { reason: "copy", mark: "mark-a", copyOf: { year: 2026, key: "key Trams" } },
    ]);
  });

  it("is a quiet way beside Yes, File It when a line is suggested, and nothing at all when the app can't", async () => {
    withScans(scan(A, { aside: ASIDE }));
    const user = await openReceipts();
    const open = await button("It's Something Else");
    expect(screen.queryByRole("button", { name: "Not a Receipt" })).toBeNull();
    await user.click(open);
    expect([open.getAttribute("aria-expanded"), isInert(await button("Not a Receipt"))]).toEqual(["true", false]);
    await user.click(await button("Leave for Later"));
    // The next one's page has no `aside`.
    expect(line().getByText("Cinema")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "It's Something Else" })).toBeNull();
  });
});

describe("Undo", () => {
  it("says after 20 seconds that it still goes on, counted from the click on any page, and files the next meanwhile", async () => {
    vi.useFakeTimers();
    try {
      const pass = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));
      const click = async (role: "button" | "link", name: string | RegExp) => {
        fireEvent.click(screen.getByRole(role, { name }));
        await pass(10);
      };
      const ready = async () => {
        for (const img of pictures()) fireEvent.load(img);
        await pass(TOO_SOON_MS + 20);
      };
      answers["POST /api/scans/Bakery/file"] = FILED;
      answers["POST /api/undo/changes/c1"] = () => new Promise(() => {});
      answers["POST /api/scans/Cinema/file"] = () =>
        Response.json({ error: "Not yet.", notYetMs: 1000 }, { status: 409 });
      render(<App />);
      await pass(100);
      await ready();
      await click("button", YES);
      await click("button", "Undo: Bakery, 05.10.2026, €13.40");
      await click("button", "Undo Change");
      const first = "Undoing the change... This can take a minute.";
      // One to see, and one for a screen reader.
      expect(screen.getAllByText(first)).toHaveLength(2);
      await click("link", /^Months/);
      await pass(15_000);
      await click("link", /^Receipts/);
      await ready();
      await click("button", YES);
      expect(posts().at(-1)).toMatchObject({ path: "/api/scans/Cinema/file", body: { behind: true } });
      expect(screen.getAllByText(first)).toHaveLength(2);
      await pass(5_000);
      expect(screen.getAllByText(/^Still undoing the change\. Google lets/)).toHaveLength(2);
      expect(screen.queryByText(first)).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it("shows the preview, sends its digest, and the receipt is in the pile again", async () => {
    answers["POST /api/scans/Bakery/file"] = FILED;
    answers["POST /api/undo/changes/c1"] = () => {
      answers["GET /api/scans"] = () => pileOf(A, B, C);
      return Response.json({ summary: "Undid 1 change", undone: ["Filed it"], kept: [], missed: [] });
    };
    const user = await openReceipts();
    await user.click(await button(YES));
    answers["GET /api/scans"] = () => pileOf(B, C);
    await user.click(await button("Undo: Bakery, 05.10.2026, €13.40"));
    expect(await screen.findByText("Clears Receipt")).toBeTruthy();
    expect(screen.getByText("2 receipts to go")).toBeTruthy();
    await user.click(await button("Undo Change"));
    expect(posts().at(-1)).toMatchObject({ path: "/api/undo/changes/c1", body: { digest: "digest-1" } });
    expect(await screen.findByText("Undid 1 change")).toBeTruthy();
    expect(await screen.findByText("3 receipts to go")).toBeTruthy();
    expect(line().getByText("Cinema")).toBeTruthy();
    await user.click(await button("Close"));
    expect(focused()).toBe("3 receipts to go");
  });
});

describe("the rest", () => {
  it("leaves receipts for later, and brings them back at the end and on the next visit, writing nothing", async () => {
    answers["GET /api/scans"] = () => pileOf(A, B);
    const user = await openReceipts();
    await user.click(await button("Leave for Later"));
    expect(line().getByText("Cinema")).toBeTruthy();
    await drawn();
    await user.click(await button("Leave for Later"));
    expect(screen.getByText("2 left for later.")).toBeTruthy();
    await user.click(await button("Look at Those You Left"));
    expect(line().getByText("Bakery")).toBeTruthy();
    await drawn();
    await user.click(await button("Leave for Later"));
    await user.click(screen.getByRole("link", { name: "Runs" }));
    await user.click(screen.getByRole("link", { name: /^Receipts/ }));
    expect(screen.getByText("2 receipts to go")).toBeTruthy();
    expect(posts()).toEqual([]);
  });

  it("says why the receipts couldn't be read, and reads them on Read Again", async () => {
    answers["GET /api/scans"] = () =>
      Response.json({ error: "Couldn't read the receipts.", problemId: "p1" }, { status: 502 });
    render(<App />);
    expect((await screen.findByRole("alert")).textContent).toBe("Couldn't read the receipts.");
    expect(reportsOffered()).toEqual(["/report-a-problem?problem=p1"]);
    answers["GET /api/scans"] = () => pileOf(A);
    await userEvent.setup().click(await button("Read Again"));
    expect(await screen.findByText("1 receipt to go")).toBeTruthy();
    expect(reportsOffered()).toEqual([]);
  });

  it("reads a receipt again that the Mac was still reading, and then files it by the picture that stayed", async () => {
    const reason = "This receipt is taking a long time to read.";
    withScans(scan(A, { reason, stillReading: true, bank: { says: null, lines: [] } }));
    const user = await openReceipts();
    expect(screen.getByText(reason)).toBeTruthy();
    const shown = picture(A);
    withScans(scan(A));
    await user.click(await button("Try Again"));
    await waitFor(async () => expect(isInert(await button(YES))).toBe(false));
    expect([picture(A) === shown, screen.queryByText(reason)]).toEqual([true, null]);
  });

  it("says why a picture couldn't be fetched, with Report a Problem, until Try Again brings it", async () => {
    const says = "The app isn't signed in to Google any more.";
    answers[`GET /api/scans/${A}/pages/1`] = () => Response.json({ error: says, problemId: "p1" }, { status: 502 });
    const user = await openReceipts();
    expect(count(`/api/scans/${A}/pages/1`)).toBe(0);
    fireEvent.error(picture(A));
    await waitFor(() => expect(screen.getByRole("alert").textContent).toBe(says));
    expect(reportsOffered()).toEqual(["/report-a-problem?problem=p1"]);
    expect(count(`/api/scans/${A}/pages/1`)).toBe(1);
    await user.click(await button("Try Again"));
    await waitFor(() => expect(picture(A)).toBeTruthy());
    await drawn();
    expect([screen.queryByRole("alert"), reportsOffered()]).toEqual([null, []]);
  });

  it("offers Report a Problem for a receipt that came with no page to show", async () => {
    withScans(scan(A, { pages: 0 }));
    answers[`GET /api/scans/${A}/pages/1`] = () => Response.json({ error: "Gone.", problemId: "p1" }, { status: 502 });
    render(<App />);
    await waitFor(() => expect(reportsOffered()).toEqual(["/report-a-problem?problem=p1"]));
    expect(screen.getByRole("alert").textContent).toBe("Gone.");
  });

  it("offers the PDF, and no filing or report, for a receipt that can't be drawn", async () => {
    answers[`GET /api/scans/${A}/pages/1`] = () => Response.json({ error: "Not drawn." }, { status: 422 });
    const user = await openReceipts();
    fireEvent.error(picture(A));
    await waitFor(() => expect(count(`/api/scans/${A}/pages/1`)).toBe(1));
    await moment();
    expect(screen.getByRole("alert").textContent).toMatch(/can't be shown here/);
    expect(reportsOffered()).toEqual([]);
    expect(screen.queryByRole("button", { name: YES })).toBeNull();
    expect(screen.getByRole("link", { name: "Open the PDF" }).getAttribute("href")).toBe("/api/scans/Bakery/pdf");
    await user.click(await button("Try Again"));
    await waitFor(() => expect(picture(A)).toBeTruthy());
    await drawn();
    expect(isInert(await button(YES))).toBe(false);
  });
});

// A bank line's Category and Tag in the browser's place (jsdom), in the whole app: setting, changing and clearing them
// from the keyboard and with the mouse, that a save goes once, where its result and the focus go, that it goes on while
// the admin is elsewhere, and what is read again. What it says is app-line-form.test.ts's, on Node. Made-up data only.

import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent, { type UserEvent } from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ItemView, LineDetail, MonthBankLine, MonthsView, UndoPreview } from "../src/app/api";
import { App } from "../src/app/web/App";
import { FILING, filingUnderWay } from "./helpers/filing-under-way";
import { reportsOffered } from "./helpers/reports-offered";
import { bankLine, detailOf, lineDetail, octoberView, onLine } from "./helpers/month-items";
import { noOfferBecause } from "./helpers/rule-offer";

const KIOSK = bankLine({ vendor: "Example Kiosk", state: "needs-you", category: "" });
const CAFE = bankLine({ vendor: "Example Cafe", state: "needs-you", category: "" });
const BOOKS = bankLine({ vendor: "Example Books" });
const KIOSK_NAME = "Example Kiosk, 03.10.2026, €24.90";
const CHANGED = "This bank line changed since you opened it. Here is how it is now.";
const REFUSED = "The app couldn't reach Google. Nothing was changed.";

type Answer = () => Response | Promise<Response>;
/** The month's lines as the sheet has them. */
let lines: MonthBankLine[];
/** What each line's answer has beside its cells, by key. */
let more: Record<string, Partial<LineDetail> & { tags?: string[] }>;
let answers: Record<string, Answer>;
let asked: { path: string; method: string; body?: unknown }[];

const json = (body: unknown, status = 200) => Response.json(body, { status });
const pathOf = ({ key }: MonthBankLine) => `/api/lines/${encodeURIComponent(key!)}`;
const noCategory = (line: MonthBankLine, place: number): ItemView =>
  onLine(
    place,
    line,
    { kind: 7, kindName: "No Category", says: ["It has no Category."] },
    { missingReceipt: false, noCategory: true },
  );
const view = (): MonthsView =>
  octoberView({
    lines,
    open: lines.flatMap((line, i) => (line.category === "" ? [noCategory(line, i + 1)] : [])),
  });
/** Somebody, or a save, sets a line's Category in the sheet. */
function inSheet(line: MonthBankLine, category: string) {
  const state = category === "" ? "needs-you" : "done";
  lines = lines.map((l) => (l.key === line.key ? { ...l, category, state } : l));
}

beforeEach(() => {
  asked = [];
  more = {};
  lines = [KIOSK, CAFE, BOOKS];
  answers = {
    "GET /api/setup": () => json({ step: "ready" }),
    "GET /api/about": () => json({ version: "0.1.0", update: null, unreachable: false }),
    "GET /api/lock": () => json({ state: "free" }),
    "GET /api/runs/current": () => json(null),
    "GET /api/amazon": () => json({ state: "signed-in", runRefused: null }),
    "GET /api/log": () => json({ state: "ready", entries: [], more: false, last: null, logUrl: null }),
    "GET /api/months": () => json(view()),
  };
  vi.stubGlobal(
    "fetch",
    vi.fn(async (path: string, init?: RequestInit) => {
      const method = init?.method ?? "GET";
      const body = typeof init?.body === "string" ? (JSON.parse(init.body) as Record<string, unknown>) : undefined;
      asked.push({ path, method, body });
      const answer = answers[`${method} ${path}`];
      if (answer !== undefined) return answer();
      const line = lines.find((l) => path.startsWith(pathOf(l)));
      if (line && method === "GET") return json(lineDetail(line, more[line.key!]));
      if (line && path.endsWith("/offer")) return json(noOfferBecause());
      if (line) {
        if (typeof body?.category === "string") inSheet(line, body.category);
        return json({ saved: true });
      }
      const item = view().items.open.find((i) => path === `/api/items/${encodeURIComponent(i.id!)}`);
      if (item) return json(detailOf(item));
      throw new Error(`Nothing answers ${method} ${path}`);
    }),
  );
  window.history.replaceState(null, "", "/?month=2026-10");
});
afterEach(() => {
  vi.unstubAllGlobals();
  window.history.replaceState(null, "", "/");
});

const count = (path: string) => asked.filter((a) => a.path === path && a.method === "GET").length;
/** What was sent, but what asks for the rule that a save may be worth: that only reads (web-rule-offer.test.tsx). */
const posts = () =>
  asked.filter((a) => a.method === "POST" && !a.path.endsWith("/offer")).map(({ path, body }) => [path, body]);
const button = (name: string) => screen.findByRole<HTMLButtonElement>("button", { name });
const form = (name: string) => screen.findByRole("form", { name: `Category and Tag, ${name}` });
const field = () => screen.findByRole<HTMLInputElement>("combobox", { name: "Category" });
const rowOf = async (name: string) => within((await button(name)).closest("tr")!);
const apart = () => screen.findByRole("region", { name: KIOSK_NAME });
/** An answer the test sends when it wants to. */
function held() {
  let send!: (res: Response) => void;
  const answer = () => new Promise<Response>((resolve) => (send = resolve));
  return { answer, send: (body: unknown, status = 200) => act(async () => send(json(body, status))) };
}

/** Opens October and, on it, the line with this button. */
async function openLine(name: string): Promise<UserEvent> {
  const user = userEvent.setup();
  render(<App />);
  if (name === "Example Books") await user.click(await button("1 Finished Line"));
  await user.click(await button(name));
  await field();
  return user;
}

it("is saved while a receipt is still being filed", async () => {
  const { user } = await filingUnderWay(<App />, answers, /^Months/);
  await user.click(await button("Example Kiosk"));
  await user.type(await field(), "tr{Enter}{Enter}");
  expect(posts().map(([path]) => path)).toEqual([FILING, `${pathOf(KIOSK)}/category`]);
  expect(await within(await form("Example Kiosk")).findByText("Saved. Its Category is Travel now.")).toBeTruthy();
});

describe("a line with no Category", () => {
  it("is set from the keyboard alone: its start, Enter to take it, Enter to save, and Tab to the next line", async () => {
    const user = userEvent.setup();
    render(<App />);
    (await button("Example Kiosk")).focus();
    await user.keyboard("{Enter}");
    await waitFor(async () => expect(document.activeElement).toBe(await field()));

    await user.keyboard("tr");
    expect(screen.getAllByRole("option").map((o) => o.textContent)).toEqual(["Travel", "Transport"]);
    await user.keyboard("{Enter}");
    expect((await field()).value).toBe("Travel");
    expect(screen.queryByRole("listbox")).toBeNull();
    expect(posts()).toEqual([]);
    await user.keyboard("{Enter}");

    expect(posts()).toEqual([[`${pathOf(KIOSK)}/category`, { category: "Travel", seen: "seen--" }]]);
    expect(await within(await form("Example Kiosk")).findByText("Saved. Its Category is Travel now.")).toBeTruthy();
    await waitFor(() => expect(count("/api/months")).toBe(2));
    // When it was opened, after the save, and beside the months.
    await waitFor(() => expect(count(pathOf(KIOSK))).toBe(3));
    expect((await rowOf("Example Kiosk")).getByText("Travel")).toBeTruthy();
    // It stays where it is until another is opened, and is counted as finished.
    expect((await button("Example Kiosk")).getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByText("2 of 3 bank lines are finished.")).toBeTruthy();
    await user.click(await button("Example Cafe"));
    expect(screen.queryByRole("button", { name: "Example Kiosk" })).toBeNull();
    expect(await button("2 Finished Lines")).toBeTruthy();
    expect(screen.queryByText(/^Saved\./)).toBeNull();
  });

  it("is set with the mouse from the whole list", async () => {
    const user = await openLine("Example Kiosk");
    await user.click(await field());
    expect(screen.getAllByRole("option")).toHaveLength(4);
    await user.click(screen.getByRole("option", { name: "Meals" }));
    expect(document.activeElement).toBe(await field());
    await user.click(await button("Save"));
    expect(posts()).toEqual([[`${pathOf(KIOSK)}/category`, { category: "Meals", seen: "seen--" }]]);
  });

  it("takes what the vendor rules give in one press, and the focus goes to Save", async () => {
    more[KIOSK.key!] = { rules: { category: "Travel", tags: [], says: "Matched by the Vendor column" } };
    const user = await openLine("Example Kiosk");
    expect(screen.getByText(/The vendor rules give this bank line Travel\./)).toBeTruthy();
    await user.click(await button("Save Travel"));
    expect(posts()).toEqual([[`${pathOf(KIOSK)}/category`, { category: "Travel", seen: "seen--" }]]);
    expect(document.activeElement).toBe(await button("Save"));
    expect(await screen.findByText("Saved. Its Category is Travel now.")).toBeTruthy();
  });

  it("doesn't take the focus from where the admin went while it was read", async () => {
    const read = held();
    answers[`GET ${pathOf(KIOSK)}`] = read.answer;
    const user = userEvent.setup();
    render(<App />);
    await user.click(await button("Example Kiosk"));
    (await button("Read Again")).focus();
    await read.send(lineDetail(KIOSK));
    expect(await field()).toBeTruthy();
    expect(document.activeElement).toBe(await button("Read Again"));
  });
});

describe("the field for a screen reader", () => {
  it("is a combo box that names its list and the option Enter takes, and says when nothing fits", async () => {
    const user = await openLine("Example Kiosk");
    const box = await field();
    expect([box.getAttribute("aria-expanded"), box.getAttribute("aria-controls")]).toEqual(["false", null]);
    await user.type(box, "tr");
    const list = screen.getByRole("listbox", { name: "Category" });
    expect([box.getAttribute("aria-expanded"), box.getAttribute("aria-controls")]).toEqual(["true", list.id]);
    const active = () => document.getElementById(box.getAttribute("aria-activedescendant")!)?.textContent;
    expect(active()).toBe("Travel");
    await user.keyboard("{ArrowDown}");
    expect(active()).toBe("Transport");
    await user.keyboard("x");
    const none = screen.getByText('No Category starts with "trx".');
    expect(none.getAttribute("role")).toBe("status");
    expect(box.getAttribute("aria-activedescendant")).toBeNull();
    // Enter sends nothing then, and Save says what to do.
    await user.keyboard("{Enter}");
    expect(posts()).toEqual([]);
    const why = screen.getByText("Choose a Category from the list, or empty the field.");
    expect((await button("Save")).getAttribute("aria-describedby")).toBe(why.id);
    await user.keyboard("{Escape}");
    expect(box.value).toBe("");
  });

  it("has the option Enter takes selected, and says in words which one is held", async () => {
    const user = await openLine("Example Books");
    await user.click(await field());
    const selected = () => screen.getAllByRole("option", { selected: true }).map((o) => o.textContent);
    expect(selected()).toEqual(["Books, chosen"]);
    await user.keyboard("{ArrowDown}");
    expect(selected()).toEqual(["Meals"]);
    expect(screen.getByRole("option", { name: "Books, chosen" })).toBeTruthy();
  });

  it("stays open when its scrollbar or its edge is pressed", async () => {
    const user = await openLine("Example Kiosk");
    await user.click(await field());
    await user.click(screen.getByRole("listbox"));
    expect(document.activeElement).toBe(await field());
    expect(screen.getAllByRole("option")).toHaveLength(4);
  });
});

describe("a finished line", () => {
  it("is changed the same way, and its tags put on and off", async () => {
    more[BOOKS.key!] = { tags: ["Events"] };
    const user = await openLine("Example Books");
    expect((await field()).value).toBe("Books");
    // Nothing takes the focus of a line that has its Category.
    expect(document.activeElement).toBe(await button("Example Books"));
    await user.click(await button("Save"));
    expect(posts()).toEqual([]);

    await user.type(await field(), "me{Tab}");
    const events = await button("Events");
    expect(document.activeElement).toBe(events);
    expect(events.getAttribute("aria-pressed")).toBe("true");
    await user.keyboard(" ");
    await user.click(await button("Term 1"));
    expect(screen.getByText("It is Books until you save.")).toBeTruthy();
    await user.click(await button("Save"));
    expect(posts()).toEqual([
      [`${pathOf(BOOKS)}/category`, { category: "Meals", tags: ["Term 1"], seen: "seen-Books-Events" }],
    ]);
  });

  it("is cleared, and what was picked can be put back first", async () => {
    const user = await openLine("Example Books");
    await user.clear(await field());
    await user.click(await button("Cancel"));
    expect((await field()).value).toBe("Books");
    expect(document.activeElement).toBe(await field());
    await user.clear(await field());
    await user.click(await button("Save"));
    expect(posts()).toEqual([[`${pathOf(BOOKS)}/category`, { category: "", seen: "seen-Books-" }]]);
    expect(await screen.findByText("Saved. It has no Category now.")).toBeTruthy();
  });
});

describe("while a save is on its way", () => {
  it("it isn't sent twice, another line can be filled in, and that one is saved next", async () => {
    const post = held();
    answers[`POST ${pathOf(KIOSK)}/category`] = post.answer;
    const user = await openLine("Example Kiosk");
    await user.type(await field(), "travel{Enter}");
    await user.click(await button("Save"));
    await user.click(await button("Save"));
    expect(screen.getAllByText("Saving...").map((e) => e.getAttribute("role"))).toEqual(["status", null]);
    expect((await field()).readOnly).toBe(true);

    await user.click(await button("Example Cafe"));
    await within(await form("Example Cafe")).findByRole("combobox");
    expect(within(await apart()).getByText("Saving...")).toBeTruthy();
    await user.type(await field(), "me{Enter}{Enter}");
    expect(screen.getByText("Save is unavailable. The app is still busy with your last click.")).toBeTruthy();
    expect(posts()).toHaveLength(1);

    inSheet(KIOSK, "Travel");
    await post.send({ saved: true });
    expect(within(await apart()).getByText("Saved. Its Category is Travel now.")).toBeTruthy();
    expect((await field()).value).toBe("Meals");
    await user.click(await button("Save"));
    expect(posts().at(-1)).toEqual([`${pathOf(CAFE)}/category`, { category: "Meals", seen: "seen--" }]);
  });

  it("the item's buttons wait too", async () => {
    const post = held();
    answers[`POST ${pathOf(KIOSK)}/category`] = post.answer;
    const user = await openLine("Example Kiosk");
    await user.type(await field(), "travel{Enter}{Enter}");
    await user.click(await button("Ask Someone"));
    expect(screen.getByText("Label is unavailable. The app is still busy with your last click.")).toBeTruthy();
    expect(posts()).toHaveLength(1);
  });

  it("the admin can leave the page, hears its end there, and finds it on coming back", async () => {
    const post = held();
    answers[`POST ${pathOf(KIOSK)}/category`] = post.answer;
    const user = await openLine("Example Kiosk");
    await user.type(await field(), "travel{Enter}{Enter}");
    await user.click(screen.getByRole("link", { name: "Runs" }));
    expect(screen.getByText("Saving...").getAttribute("role")).toBe("status");
    inSheet(KIOSK, "Travel");
    await post.send({ saved: true });
    const said = `${KIOSK_NAME}: Saved. Its Category is Travel now.`;
    expect(screen.getByText(said).getAttribute("role")).toBe("status");

    await user.click(screen.getByRole("link", { name: /^Months/ }));
    await user.click(within(await apart()).getByRole("button", { name: "Show Line" }));
    // It is a finished line by now, so its fold opens.
    expect((await button("Example Kiosk")).getAttribute("aria-expanded")).toBe("true");
    expect(within(await form("Example Kiosk")).getByText("Saved. Its Category is Travel now.")).toBe(
      document.activeElement,
    );
  });
});

describe("a save that didn't go as asked", () => {
  it("says why in the server's words, keeps what was picked, and can be sent again", async () => {
    answers[`POST ${pathOf(KIOSK)}/category`] = () => json({ error: REFUSED, problemId: "p1" }, 502);
    const user = await openLine("Example Kiosk");
    await user.type(await field(), "travel{Enter}{Enter}");
    expect((await screen.findByRole("alert")).textContent).toBe(REFUSED);
    expect(reportsOffered()).toEqual(["/report-a-problem?problem=p1"]);
    await waitFor(() => expect([count(pathOf(KIOSK)), count("/api/months")]).toEqual([3, 2]));
    delete answers[`POST ${pathOf(KIOSK)}/category`];
    await user.click(await button("Save Again"));
    expect(await screen.findByText("Saved. Its Category is Travel now.")).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(posts()).toHaveLength(2);
  });

  it("because the line changed shows it as it is now, with what was picked still there", async () => {
    answers[`POST ${pathOf(KIOSK)}/category`] = () => {
      inSheet(KIOSK, "Meals");
      return json({ error: "Read it again.", line: lineDetail({ ...KIOSK, category: "Meals" }) }, 409);
    };
    const user = await openLine("Example Kiosk");
    await user.type(await field(), "travel{Enter}{Enter}");
    expect((await screen.findByRole("alert")).textContent).toBe(CHANGED);
    expect(screen.getByText("It is Meals until you save.")).toBeTruthy();
    expect((await field()).value).toBe("Travel");
    delete answers[`POST ${pathOf(KIOSK)}/category`];
    await user.click(await button("Save"));
    expect(posts().at(-1)![1]).toEqual({ category: "Travel", seen: "seen-Meals-" });
  });

  it("half done says what isn't, and Save Again sends the same values", async () => {
    const missed = "The Category is saved, but the Needs attention tab couldn't be updated. Save it again to finish.";
    answers[`POST ${pathOf(KIOSK)}/category`] = () => {
      inSheet(KIOSK, "Travel");
      return json({ saved: true, missed, problemId: "p1" });
    };
    const user = await openLine("Example Kiosk");
    await user.type(await field(), "travel{Enter}{Enter}");
    expect((await screen.findByRole("alert")).textContent).toBe(missed);
    expect(reportsOffered()).toEqual(["/report-a-problem?problem=p1"]);
    delete answers[`POST ${pathOf(KIOSK)}/category`];
    await waitFor(async () => expect((await button("Save Again")).getAttribute("aria-disabled")).toBeNull());
    await user.click(await button("Save Again"));
    expect(posts().map(([, body]) => body)).toEqual([
      { category: "Travel", seen: "seen--" },
      { category: "Travel", seen: "seen-Travel-" },
    ]);
    expect(await screen.findByText("Saved. Its Category is Travel now.")).toBeTruthy();
  });

  it("with no answer says that it isn't known, and reads the line again", async () => {
    answers[`POST ${pathOf(KIOSK)}/category`] = () => {
      inSheet(KIOSK, "Travel");
      throw new TypeError("Failed to fetch");
    };
    const user = await openLine("Example Kiosk");
    await user.type(await field(), "travel{Enter}{Enter}");
    expect((await screen.findByRole("alert")).textContent).toMatch(/it isn't known whether this was saved/);
    await waitFor(async () => expect((await rowOf("Example Kiosk")).getByText("Travel")).toBeTruthy());
    // Opening another line doesn't lose it: it is there to be sent again.
    await user.click(await button("Example Cafe"));
    expect(within(await apart()).getByRole("alert").textContent).toMatch(/it isn't known/);
    await user.click(within(await apart()).getByRole("button", { name: "Show Line" }));
    delete answers[`POST ${pathOf(KIOSK)}/category`];
    await waitFor(async () => expect((await button("Save Again")).getAttribute("aria-disabled")).toBeNull());
    await user.click(await button("Save Again"));
    expect(await screen.findByText("Saved. Its Category is Travel now.")).toBeTruthy();
  });

  it("because a run was in the way reads the lock before the months, and says so though that run is over", async () => {
    const error = "A run is going on another Mac.";
    answers[`POST ${pathOf(KIOSK)}/category`] = () => json({ error, runGoing: true }, 409);
    const user = await openLine("Example Kiosk");
    const lock = held();
    answers["GET /api/lock"] = lock.answer;
    await user.type(await field(), "travel{Enter}{Enter}");
    expect((await screen.findByRole("alert")).textContent).toBe(error);
    expect(count("/api/months")).toBe(1);
    await lock.send({ state: "free" });
    await waitFor(() => expect(count("/api/months")).toBe(2));
    await waitFor(() => expect(count(pathOf(KIOSK))).toBe(3));
    expect(screen.getByRole("alert").textContent).toBe(error);
    await user.type(await field(), "me{Enter}");
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("stays at the top with its words once another line is opened, until Close", async () => {
    const post = held();
    answers[`POST ${pathOf(KIOSK)}/category`] = post.answer;
    const user = await openLine("Example Kiosk");
    await user.type(await field(), "travel{Enter}{Enter}");
    await user.click(await button("Example Cafe"));
    await post.send({ error: REFUSED }, 502);
    expect(within(await apart()).getByRole("alert").textContent).toBe(REFUSED);
    await user.click(within(await apart()).getByRole("button", { name: "Close" }));
    expect(screen.queryByText(REFUSED)).toBeNull();
    expect(document.activeElement?.textContent).toBe("October 2026");
  });
});

describe("while nothing can be saved", () => {
  it.each([
    [{ state: "held", ours: false, banner: "A run is going: Filing." }, "A run is going."],
    [{ state: "unavailable", message: "Signer: Fill in its Value." }, "Signer: Fill in its Value."],
  ])("Save says why, and what is picked stays: %o", async (lock, reason) => {
    answers["GET /api/lock"] = () => json(lock);
    const user = await openLine("Example Kiosk");
    await user.type(await field(), "travel{Enter}");
    await user.click(await button("Save"));
    const why = screen.getByText(`Save is unavailable. ${reason}`);
    const save = await button("Save");
    expect([save.getAttribute("aria-disabled"), save.getAttribute("aria-describedby")]).toEqual(["true", why.id]);
    expect(posts()).toEqual([]);
    expect((await field()).value).toBe("Travel");
  });

  it("the banner alone says which run is going", async () => {
    const banner = "A run is going on another Mac: Filing, started by Support.";
    answers["GET /api/lock"] = () => json({ state: "held", ours: false, banner });
    await openLine("Example Kiosk");
    expect(await screen.findByText("Label is unavailable. A run is going.")).toBeTruthy();
    expect(screen.getByText("Save is unavailable. A run is going.")).toBeTruthy();
    expect(screen.getAllByText(/started by Support/)).toHaveLength(1);
  });

  it("a line that couldn't be read says why, and is asked for again", async () => {
    answers[`GET ${pathOf(KIOSK)}`] = () => json({ error: "Couldn't read the sheet.", problemId: "p1" }, 502);
    const user = userEvent.setup();
    render(<App />);
    await user.click(await button("Example Kiosk"));
    expect((await screen.findByRole("alert")).textContent).toBe("Couldn't read the sheet.");
    expect(reportsOffered()).toEqual(["/report-a-problem?problem=p1"]);
    const read = held();
    answers[`GET ${pathOf(KIOSK)}`] = read.answer;
    await user.click(await button("Try Again"));
    // The button is gone, so the focus waits on the form, then goes to the field.
    expect(document.activeElement).toBe(await form("Example Kiosk"));
    await read.send(lineDetail(KIOSK));
    expect(document.activeElement).toBe(await field());
  });
});

describe("a line that somebody changes in the sheet", () => {
  it("shows what the sheet has once the months are read again, and no more that it was saved", async () => {
    const user = await openLine("Example Kiosk");
    await user.type(await field(), "travel{Enter}{Enter}");
    expect(await screen.findByText("Saved. Its Category is Travel now.")).toBeTruthy();
    await waitFor(() => expect(count(pathOf(KIOSK))).toBe(3));

    inSheet(KIOSK, "");
    more[KIOSK.key!] = { tags: ["Events"] };
    await user.click(await button("Read Again"));

    await waitFor(async () => expect((await rowOf("Example Kiosk")).getByText("No Category")).toBeTruthy());
    await waitFor(async () => expect((await field()).value).toBe(""));
    expect((await button("Events")).getAttribute("aria-pressed")).toBe("true");
    expect(screen.queryByText(/^Saved\./)).toBeNull();
  });

  it("shows it on the line too while that is closed", async () => {
    const user = await openLine("Example Kiosk");
    // The line's own answer is the newer one, until the months are read again.
    inSheet(KIOSK, "Travel");
    await user.click(await button("Example Cafe"));
    await user.click(await button("Example Kiosk"));
    await waitFor(async () => expect((await field()).value).toBe("Travel"));
    await user.click(await button("Example Cafe"));
    inSheet(KIOSK, "");
    await user.click(await button("Read Again"));
    await waitFor(async () => expect((await rowOf("Example Kiosk")).getByText("No Category")).toBeTruthy());
  });
});

describe("the undo of a save", () => {
  const PREVIEW: UndoPreview = {
    entry: null,
    undo: [{ what: "Set the Category of Example Kiosk", effect: "Clears Category" }],
    kept: [],
    confirm: "Undo Change",
    nothing: null,
    digest: "digest-1",
  };
  const PATH = "/api/undo/changes/c1";

  async function savedLine(): Promise<UserEvent> {
    answers[`POST ${pathOf(KIOSK)}/category`] = () => {
      inSheet(KIOSK, "Travel");
      return json({ saved: true, change: "c1" });
    };
    answers[`GET ${PATH}`] = () => json(PREVIEW);
    const user = await openLine("Example Kiosk");
    await user.type(await field(), "travel{Enter}{Enter}");
    await waitFor(async () => expect((await button("Undo...")).getAttribute("aria-disabled")).toBeNull());
    return user;
  }

  it("shows what goes back first, then undoes it, and the line is open again", async () => {
    const user = await savedLine();
    const sent = posts().length;
    await user.click(await button("Undo..."));
    const step = within(await screen.findByRole("group", { name: "Undo This Change" }));
    expect(document.activeElement?.textContent).toBe("Undo This Change");
    expect(await step.findByText("Clears Category")).toBeTruthy();
    expect(posts()).toHaveLength(sent);
    expect(screen.queryByRole("button", { name: "Save" })).toBeNull();

    answers[`POST ${PATH}`] = () => {
      inSheet(KIOSK, "");
      return json({ summary: "Undid 1 change", undone: ["Set the Category"], kept: [], missed: [] });
    };
    const months = count("/api/months");
    await user.click(step.getByRole("button", { name: "Undo Change" }));

    expect(posts().at(-1)).toEqual([PATH, { digest: "digest-1" }]);
    expect(await screen.findByText("Undid 1 change.")).toBe(document.activeElement);
    await waitFor(() => expect(count("/api/months")).toBe(months + 1));
    await waitFor(async () => expect((await rowOf("Example Kiosk")).getByText("No Category")).toBeTruthy());
    expect((await field()).value).toBe("");
    expect(screen.queryByRole("button", { name: "Undo..." })).toBeNull();
  });

  it("can be cancelled, which writes nothing and gives the focus back", async () => {
    const user = await savedLine();
    const sent = posts().length;
    await user.click(await button("Undo..."));
    await screen.findByText("Clears Category");
    await user.click(await button("Cancel"));
    expect(document.activeElement).toBe(await button("Undo..."));
    expect(screen.getByText("Saved. Its Category is Travel now.")).toBeTruthy();
    expect(posts()).toHaveLength(sent);
  });

  it("goes through the one click at a time: the item's buttons and another line wait for it", async () => {
    const user = await savedLine();
    await user.click(await button("Undo..."));
    await screen.findByText("Clears Category");
    const undo = held();
    answers[`POST ${PATH}`] = undo.answer;
    await user.click(await button("Undo Change"));
    await user.click(await button("Undo Change"));
    expect(posts().filter(([path]) => path === PATH)).toHaveLength(1);
    await user.click(await button("Example Cafe"));
    await within(await form("Example Cafe")).findByRole("combobox");
    expect(within(await apart()).getByText("Undoing the change... This can take a minute.")).toBeTruthy();
    await user.type(await field(), "me{Enter}");
    expect(screen.getByText("Save is unavailable. The app is still busy with your last click.")).toBeTruthy();
    expect(screen.getByText("Label is unavailable. The app is still busy with your last click.")).toBeTruthy();
    await undo.send({ error: REFUSED }, 502);
    expect(within(await apart()).getByRole("alert").textContent).toBe(REFUSED);
  });
});

describe("what is typed and picked", () => {
  it("stays in its line while another is open, and beside a label", async () => {
    const user = await openLine("Example Kiosk");
    await user.type(await field(), "tr");
    await user.click(await button("Example Cafe"));
    await within(await form("Example Cafe")).findByRole("combobox");
    expect((await field()).value).toBe("");
    await user.click(await button("Example Kiosk"));
    expect((await field()).value).toBe("tr");

    answers["POST /api/items/item-Example%20Kiosk/label"] = () => json({ saved: true });
    await user.click(await button("Ask Someone"));
    expect(await screen.findByText("Saved. Its label is Ask Someone now.")).toBeTruthy();
    expect((await field()).value).toBe("tr");
  });
});

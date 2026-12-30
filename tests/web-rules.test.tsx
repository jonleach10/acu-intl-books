// The Rules page in the browser's place (jsdom), in the whole app: adding, editing, turning off, turning on, cancelling and
// undoing from the keyboard and with the mouse, a refusal, when the server is asked, that a save goes once, where the focus
// goes, and what stays while the admin is elsewhere. What it says is app-rule-form.test.ts's and app-rules-view.test.ts's,
// on Node. Made-up data only.

import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent, { type UserEvent } from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { RuleChangeBody, RulesView, UndoPreview, VendorRuleView } from "../src/app/api";
import { App } from "../src/app/web/App";
import { FILING, filingUnderWay } from "./helpers/filing-under-way";
import { reportsOffered } from "./helpers/reports-offered";
import { octoberView } from "./helpers/month-items";
import { BOOKS, CAFE, fills, GYM, rulesRead, tagRule, vendorRule } from "./helpers/rules-page";

type Answer = (body?: RuleChangeBody) => Response | Promise<Response>;
let view: RulesView;
let answers: Record<string, Answer>;
let asked: { path: string; method: string; body?: unknown }[];

const PREVIEW = "/api/rules/preview";
const CHANGE = "/api/rules/change";
const UNDO = "/api/undo/changes/c1";
const FILLED = "3 bank lines are filled as this rule says.";
const json = (body: unknown, status = 200) => Response.json(body, { status });
const saved = (says: string | null = FILLED) =>
  json({ saved: true, filled: 3, leftAlone: 0, notFilled: 0, notSure: 0, says, change: "c1" });
/** The sheet has these vendor rules from now on. */
const inSheet = (...vendors: VendorRuleView[]) => void (view = rulesRead({ vendors }));

beforeEach(() => {
  asked = [];
  view = rulesRead();
  answers = {
    "GET /api/setup": () => json({ step: "ready" }),
    "GET /api/about": () => json({ version: "0.1.0", update: null, unreachable: false }),
    "GET /api/lock": () => json({ state: "free" }),
    "GET /api/runs/current": () => json(null),
    "GET /api/amazon": () => json({ state: "signed-in", runRefused: null }),
    "GET /api/log": () => json({ state: "ready", entries: [], more: false, last: null, logUrl: null }),
    "GET /api/months": () => json(octoberView()),
    "GET /api/rules": () => json(view),
    [`POST ${PREVIEW}`]: () => json(fills(3)),
    [`POST ${CHANGE}`]: () => saved(),
  };
  vi.stubGlobal(
    "fetch",
    vi.fn(async (path: string, init?: RequestInit) => {
      const method = init?.method ?? "GET";
      const body = typeof init?.body === "string" ? (JSON.parse(init.body) as RuleChangeBody) : undefined;
      asked.push({ path, method, body });
      const answer = answers[`${method} ${path}`];
      if (answer === undefined) throw new Error(`Nothing answers ${method} ${path}`);
      return answer(body);
    }),
  );
  window.history.replaceState(null, "", "/rules");
});
afterEach(() => {
  vi.unstubAllGlobals();
  window.history.replaceState(null, "", "/");
});

const sent = (path: string) => asked.filter((a) => a.method === "POST" && a.path === path).map((a) => a.body);
const count = (path: string) => asked.filter((a) => a.method === "GET" && a.path === path).length;
const button = (name: string) => screen.findByRole<HTMLButtonElement>("button", { name });
const field = (name: string) => screen.findByRole<HTMLInputElement>("textbox", { name });
const category = () => screen.findByRole<HTMLInputElement>("combobox", { name: "Category for payments out" });
const rowOf = (name: string) => within(screen.getByText(name, { selector: "td span" }).closest("tr")!);
function held() {
  let send!: (res: Response) => void;
  const answer = () => new Promise<Response>((resolve) => (send = resolve));
  return { answer, send: (res: Response) => act(async () => send(res)) };
}

async function openPage(): Promise<UserEvent> {
  const user = userEvent.setup();
  render(<App />);
  await button("Edit EXAMPLE CAFE");
  return user;
}
/** Opens the cafe's rule and gives it a Category, ready to be saved. */
async function pickMeals(): Promise<UserEvent> {
  const user = await openPage();
  await user.click(await button("Edit EXAMPLE CAFE"));
  await user.type(await category(), "me{Enter}");
  await screen.findByText("This fills 3 bank lines with no Category.");
  return user;
}

describe("editing a rule", () => {
  it("is saved while a receipt is still being filed", async () => {
    const { user } = await filingUnderWay(<App />, answers, /^Rules/);
    await user.click(await button("Edit EXAMPLE CAFE"));
    await user.type(await category(), "me{Enter}");
    await screen.findByText("This fills 3 bank lines with no Category.");
    await user.click(await button("Save"));
    expect([sent(FILING), sent(CHANGE)].map((posts) => posts.length)).toEqual([1, 1]);
    expect(await screen.findByText(`Saved. ${FILLED}`)).toBeTruthy();
  });

  it("goes from the keyboard alone: what it fills is said first, then saved, and the row has it", async () => {
    const user = userEvent.setup();
    render(<App />);
    (await button("Edit EXAMPLE CAFE")).focus();
    await user.keyboard("{Enter}");
    expect(document.activeElement).toBe(await category());
    await user.keyboard("me{Enter}");
    expect((await screen.findByText("This fills 3 bank lines with no Category.")).getAttribute("role")).toBe("status");
    expect(sent(CHANGE)).toEqual([]);
    const change = {
      ...{ do: "edit", tab: "Vendors", fields: { Category: "Meals" } },
      rule: { id: "example cafe", shows: CAFE.shows },
    };
    expect(sent(PREVIEW).at(-1)).toEqual(change);

    inSheet(GYM, BOOKS, vendorRule("EXAMPLE CAFE", "Café Example", "Meals"));
    const months = count("/api/months");
    await user.keyboard("{Enter}");

    expect(sent(CHANGE)).toEqual([{ ...change, digest: "digest-3" }]);
    expect(await screen.findByText(`Saved. ${FILLED}`)).toBe(document.activeElement);
    expect(rowOf("Café Example").getByText("Meals")).toBeTruthy();
    expect(screen.queryByRole("form")).toBeNull();
    // The bank lines it filled are the months' too.
    await waitFor(() => expect(count("/api/months")).toBe(months + 1));
  });

  it("opens from anywhere on its row, and one at a time", async () => {
    const user = await openPage();
    await user.click(screen.getByText("Example Books"));
    expect((await field("Vendor")).value).toBe("Example Books");
    await user.click(screen.getByText("Café Example"));
    expect((await field("Vendor")).value).toBe("Café Example");
    expect(screen.getAllByRole("form")).toHaveLength(1);
  });

  it("asks what is typed once, when the field is left, and waits with Save until then", async () => {
    const user = await openPage();
    await user.click(await button("Edit EXAMPLE CAFE"));
    await waitFor(() => expect(sent(PREVIEW)).toHaveLength(1));
    await user.type(await field("Vendor"), " Shop");
    expect(sent(PREVIEW)).toHaveLength(1);
    const save = await button("Save");
    const why = screen.getByText("Save is available once that is known.");
    expect(save.getAttribute("aria-disabled")).toBe("true");
    expect(save.getAttribute("aria-describedby")).toContain(why.id);
    await user.click(save);
    expect(sent(CHANGE)).toEqual([]);
    await waitFor(() => expect(sent(PREVIEW)).toHaveLength(2));
    expect(sent(PREVIEW)[1]).toMatchObject({ fields: { Vendor: "Café Example Shop" } });
    await waitFor(() => expect(save.getAttribute("aria-disabled")).toBeNull());
  });

  it("can be cancelled, which sends nothing and gives the focus back", async () => {
    const user = await pickMeals();
    await user.click(await button("Cancel"));
    expect(screen.queryByRole("form")).toBeNull();
    expect(document.activeElement).toBe(await button("Edit EXAMPLE CAFE"));
    await user.keyboard("{Enter}");
    expect((await category()).value).toBe("");
    expect(sent(CHANGE)).toEqual([]);
  });

  it("goes once, however often Save is clicked", async () => {
    const user = await pickMeals();
    const post = held();
    answers[`POST ${CHANGE}`] = post.answer;
    await user.click(await button("Save"));
    await user.click(await button("Save"));
    expect(sent(CHANGE)).toHaveLength(1);
    expect((await field("Vendor")).readOnly).toBe(true);
    await post.send(saved());
    expect(await screen.findByText(`Saved. ${FILLED}`)).toBeTruthy();
  });
});

describe("adding a rule", () => {
  it("is refused beside its field in the server's words, then added", async () => {
    const sentence = "A rule already has this bank text. Change that rule instead.";
    answers[`POST ${PREVIEW}`] = (body) =>
      "fields" in body! && body.fields["Bank text starts with"] === "EXAMPLE BOOKS"
        ? json({ error: sentence, refusals: [{ field: "Bank text starts with", sentence }] }, 422)
        : json(fills(3));
    const user = await openPage();
    await user.click(await button("Add Rule"));
    expect(document.activeElement).toBe(await field("Vendor"));
    await user.keyboard("Example Shop{Tab}EXAMPLE BOOKS{Tab}");
    expect((await screen.findByRole("alert")).textContent).toBe(sentence);
    const bankText = await field("Bank Text Starts With");
    expect(bankText.getAttribute("aria-invalid")).toBe("true");
    expect(document.getElementById(bankText.getAttribute("aria-describedby")!)!.textContent).toContain(sentence);

    await user.clear(bankText);
    await user.type(bankText, "EXAMPLE SHOP{Tab}");
    await screen.findByText("This fills 3 bank lines with no Category.");
    expect(screen.queryByRole("alert")).toBeNull();
    inSheet(BOOKS, vendorRule("EXAMPLE SHOP", "Example Shop"));
    await user.click(await button("Add Rule"));
    expect(sent(CHANGE)).toMatchObject([{ do: "add", fields: { "Bank text starts with": "EXAMPLE SHOP" } }]);
    // It says so on the new rule's own row.
    const says = await screen.findByText(`Added. ${FILLED}`);
    expect(says.closest("tr")!.previousElementSibling!.textContent).toContain("EXAMPLE SHOP");
  });
});

describe("turning a rule off and on", () => {
  it("asks first, turns it off, and says since when", async () => {
    const user = await openPage();
    await user.click(await button("Edit EXAMPLE CAFE"));
    await user.click(await button("Turn Off..."));
    expect(document.activeElement?.textContent).toBe("Turn Off This Rule");
    expect(
      screen.getByText("New bank lines no longer use this rule. Lines already filled stay as they are."),
    ).toBeTruthy();
    expect(sent(CHANGE)).toEqual([]);
    const off = await button("Turn Off");
    await waitFor(() => expect(off.getAttribute("aria-disabled")).toBeNull());
    answers[`POST ${CHANGE}`] = () => saved(null);
    inSheet(vendorRule("EXAMPLE CAFE", "Café Example", "", { on: false, turnedOffOn: "02.11.2026" }));
    await user.click(off);
    expect(sent(CHANGE)).toMatchObject([{ do: "turn off", rule: { id: "example cafe" }, digest: "digest-3" }]);
    expect(await screen.findByText("Turned off.")).toBeTruthy();
    expect(screen.getByText("Turned off on 02.11.2026")).toBeTruthy();
    expect(await button("Turn On EXAMPLE CAFE")).toBeTruthy();
  });

  it("says what turning on fills before it is done", async () => {
    const user = await openPage();
    await user.click(await button("Turn On EXAMPLE GYM"));
    expect(await screen.findByText("This fills 3 bank lines with no Category.")).toBeTruthy();
    inSheet(vendorRule("EXAMPLE GYM", "Gym Example", "Events"));
    await user.click(await button("Turn On"));
    expect(sent(CHANGE)).toMatchObject([{ do: "turn on", rule: { id: "example gym" } }]);
    expect(await screen.findByText(`Turned on. ${FILLED}`)).toBeTruthy();
    expect(await button("Edit EXAMPLE GYM")).toBeTruthy();
  });
});

describe("what a change would fill", () => {
  it("that couldn't be worked out can be reported, and not when it was refused", async () => {
    const error = "Couldn't work out what this change would do.";
    answers[`POST ${PREVIEW}`] = () => json({ error, problemId: "p1" }, 502);
    const user = await openPage();
    await user.click(await button("Edit EXAMPLE CAFE"));
    expect(await screen.findByText(error)).toBeTruthy();
    expect(reportsOffered()).toEqual(["/report-a-problem?problem=p1"]);
    answers[`POST ${PREVIEW}`] = () => json({ error: "Settings need fixing." }, 422);
    await user.click(await button("Try Again"));
    expect(await screen.findByText("Settings need fixing.")).toBeTruthy();
    expect(reportsOffered()).toEqual([]);
  });
});

describe("the undo of a save", () => {
  const LOOK: UndoPreview = {
    ...{ entry: null, kept: [], confirm: "Undo 4 Changes", nothing: null, digest: "undo-1" },
    undo: [{ what: "Changed Category in Vendors", effect: "Clears Category" }],
  };
  async function savedRule(): Promise<UserEvent> {
    answers[`GET ${UNDO}`] = () => json(LOOK);
    const user = await pickMeals();
    inSheet(vendorRule("EXAMPLE CAFE", "Café Example", "Meals"));
    await user.click(await button("Save"));
    await user.click(await button("Undo..."));
    await screen.findByText("Clears Category");
    return user;
  }

  it("shows what goes back first, then undoes it, and the rule is as it was", async () => {
    const user = await savedRule();
    expect(document.activeElement?.textContent).toBe("Undo This Change");
    expect(sent(UNDO)).toEqual([]);
    answers[`POST ${UNDO}`] = () => json({ summary: "Undid 4 changes", undone: [], kept: [], missed: [] });
    inSheet(CAFE);
    await user.click(await button("Undo 4 Changes"));
    expect(sent(UNDO)).toEqual([{ digest: "undo-1" }]);
    expect(await screen.findByText("Undid 4 changes.")).toBe(document.activeElement);
    expect(rowOf("Café Example").getByText("No Category")).toBeTruthy();
    await user.click(await button("Close"));
    expect(document.activeElement).toBe(await button("Edit EXAMPLE CAFE"));
  });

  it("that failed can be reported, on its own problem", async () => {
    const user = await savedRule();
    answers[`POST ${UNDO}`] = () => json({ error: "The app couldn't reach Google.", problemId: "p1" }, 502);
    await user.click(await button("Undo 4 Changes"));
    expect(await screen.findByText("The app couldn't reach Google.")).toBeTruthy();
    expect(reportsOffered()).toEqual(["/report-a-problem?problem=p1"]);
  });

  it("can be cancelled, which gives the focus back", async () => {
    const user = await savedRule();
    await user.click(await button("Cancel"));
    expect(document.activeElement).toBe(await button("Undo..."));
    expect(screen.getByText(`Saved. ${FILLED}`)).toBeTruthy();
    expect(sent(UNDO)).toEqual([]);
  });
});

describe("a save that didn't go as asked", () => {
  it("because the rule changed shows it as it is now, with what was typed still there", async () => {
    const error = "This rule changed since you opened it. Here is how it is now.";
    const now = vendorRule("EXAMPLE CAFE", "Café Example", "Books");
    answers[`POST ${CHANGE}`] = () => {
      inSheet(now);
      return json({ error, rule: now }, 409);
    };
    const user = await pickMeals();
    await user.click(await button("Save"));
    expect((await screen.findByRole("alert")).textContent).toBe(error);
    expect((await category()).value).toBe("Meals");
    expect(screen.getByText("The rule says Books now.")).toBeTruthy();
    expect(rowOf("Café Example").getByText("Books")).toBeTruthy();
    await waitFor(() => expect(sent(PREVIEW).at(-1)).toMatchObject({ rule: { shows: { Category: "Books" } } }));
  });

  it("because a run was in the way says so until that run is over", async () => {
    const error = "A run is going on another Mac.";
    answers[`POST ${CHANGE}`] = () => json({ error }, 409);
    const lock = held();
    const user = await pickMeals();
    answers["GET /api/lock"] = lock.answer;
    await user.click(await button("Save"));
    expect((await screen.findByRole("alert")).textContent).toBe(error);
    await lock.send(json({ state: "free" }));
    expect(screen.getByRole("alert").textContent).toBe(error);
    expect((await category()).value).toBe("Meals");
  });

  it("half way says so, and Try Again sends the same request", async () => {
    const says = "It isn't known whether 3 bank lines were filled. Try again to finish the rest.";
    answers[`POST ${CHANGE}`] = () =>
      json({ saved: true, filled: 0, leftAlone: 0, notFilled: 0, notSure: 3, says, change: "c1", problemId: "p1" });
    const user = await pickMeals();
    await user.click(await button("Save"));
    expect((await screen.findByRole("alert")).textContent).toBe(`Saved. ${says}`);
    expect(reportsOffered()).toEqual(["/report-a-problem?problem=p1"]);
    answers[`POST ${CHANGE}`] = () => saved();
    await user.click(await button("Try Again"));
    expect(await screen.findByText(`Saved. ${FILLED}`)).toBeTruthy();
    expect(sent(CHANGE)[1]).toEqual(sent(CHANGE)[0]);
  });

  it("with no answer says that it isn't known, and Save Again sends the same request", async () => {
    answers[`POST ${CHANGE}`] = () => {
      throw new TypeError("Failed to fetch");
    };
    const user = await pickMeals();
    await user.click(await button("Save"));
    expect((await screen.findByRole("alert")).textContent).toMatch(/it isn't known whether this was saved/);
    answers[`POST ${CHANGE}`] = () => saved();
    await waitFor(async () => expect((await button("Save Again")).getAttribute("aria-disabled")).toBeNull());
    await user.click(await button("Save Again"));
    expect(await screen.findByText(`Saved. ${FILLED}`)).toBeTruthy();
    expect(sent(CHANGE)[1]).toEqual(sent(CHANGE)[0]);
  });
});

describe("while nothing can be saved", () => {
  it.each([
    [{ state: "held", ours: false, banner: "A run is going: Filing." }, "A run is going."],
    [{ state: "unavailable", message: "Signer: Fill in its Value." }, "Signer: Fill in its Value."],
  ])("Save says why, and what is typed stays: %o", async (lock, reason) => {
    answers["GET /api/lock"] = () => json(lock);
    const user = await pickMeals();
    await user.click(await button("Save"));
    expect(screen.getByText(`Save is unavailable. ${reason}`)).toBeTruthy();
    expect([sent(CHANGE), (await category()).value]).toEqual([[], "Meals"]);
  });

  it("every other click in the app waits for a save on its way", async () => {
    const post = held();
    answers[`POST ${CHANGE}`] = post.answer;
    const user = await pickMeals();
    await user.click(await button("Save"));
    await user.click(await button("Edit EXAMPLE BOOKS"));
    expect(await screen.findByText("Save is unavailable. The app is still busy with your last click.")).toBeTruthy();
    await post.send(saved());
    // Its own form is closed by then, and what it did stands under its rule.
    expect((await screen.findByText(`Saved. ${FILLED}`)).closest("tr")!.previousElementSibling!.textContent).toContain(
      "EXAMPLE CAFE",
    );
  });
});

describe("leaving the page", () => {
  it("keeps what was typed, the search and the list", async () => {
    const user = await pickMeals();
    await user.type(screen.getByRole("searchbox", { name: "Find a Rule" }), "cafe");
    await user.click(screen.getByRole("link", { name: "Runs" }));
    await user.click(screen.getByRole("link", { name: "Rules" }));
    expect((await category()).value).toBe("Meals");
    expect(screen.getByRole<HTMLInputElement>("searchbox").value).toBe("cafe");
    expect(screen.getByText("1 of 3 rules").getAttribute("role")).toBe("status");
  });

  it("doesn't stop a save, whose end is said there", async () => {
    const post = held();
    answers[`POST ${CHANGE}`] = post.answer;
    const user = await pickMeals();
    await user.click(await button("Save"));
    await user.click(screen.getByRole("link", { name: "Runs" }));
    await post.send(saved());
    expect(screen.getByText(`EXAMPLE CAFE: Saved. ${FILLED}`).getAttribute("role")).toBe("status");
    await user.click(screen.getByRole("link", { name: "Rules" }));
    expect(await screen.findByText(`Saved. ${FILLED}`)).toBeTruthy();
  });
});

describe("the lists", () => {
  it("are chosen by name, and an empty one says what it is for", async () => {
    view = rulesRead({ tags: [] });
    const user = await openPage();
    await user.click(screen.getByRole("button", { name: /^Tags/ }));
    expect(screen.getByRole("button", { name: /^Tags/ }).getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByText("No tags yet. A tag marks bank lines you want to find together.")).toBeTruthy();
    view = rulesRead({ tags: [tagRule("Term 1")] });
    await user.click(await button("Read Again"));
    expect(await button("Edit Term 1")).toBeTruthy();
  });

  it("say why they can't be read, and are read again on the next try", async () => {
    const error = "Couldn't read the rules. Try again, and call support if it keeps happening.";
    answers["GET /api/rules"] = () => json({ error, problemId: "p1" }, 502);
    const user = userEvent.setup();
    render(<App />);
    expect((await screen.findByRole("alert")).textContent).toBe(error);
    expect(reportsOffered()).toEqual(["/report-a-problem?problem=p1"]);
    answers["GET /api/rules"] = () => json(view);
    await user.click(await button("Read Again"));
    expect(await button("Edit EXAMPLE CAFE")).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(reportsOffered()).toEqual([]);
  });
});

// The rule offer under a bank line's form, in the browser's place (jsdom) and in the whole app: it comes with a save, its
// lines are counted again as the admin types, where the focus and the words for a screen reader go, and what taking,
// skipping, stopping, reading again and undoing send and read. What it says is app-offer-view.test.ts's. Made-up data only.

import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent, { type UserEvent } from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ItemView, MonthBankLine, RuleOfferAnswer } from "../src/app/api";
import { App } from "../src/app/web/App";
import { FILING, filingUnderWay } from "./helpers/filing-under-way";
import { bankLine, detailOf, lineDetail, octoberView, onLine } from "./helpers/month-items";
import { reportsOffered } from "./helpers/reports-offered";
import { changedRule, covered, coveredLines, noOfferBecause, offeredRule, offerOf } from "./helpers/rule-offer";

const KIOSK = bankLine({ vendor: "Example Kiosk", state: "needs-you", category: "" });
const CAFE = bankLine({ vendor: "Example Cafe", state: "needs-you", category: "" });
const SAVED = "Saved. Its Category is Travel now.";
const ADD = "Add a Rule for This Vendor";
const TAKEN = {
  ...{ saved: true, filled: 2, leftAlone: 0, notFilled: 0, notSure: 0, proposed: 1, change: "c2" },
  says: "2 bank lines are filled as this rule says.",
};
const ENDED = "The offer has ended. Read Again to see the bank lines as they are now.";

type Answer = (body: Record<string, unknown>) => Response | Promise<Response>;
let lines: MonthBankLine[];
let offer: RuleOfferAnswer;
let answers: Record<string, Answer>;
let asked: { path: string; method: string; body: Record<string, unknown> }[];

const json = (body: unknown, status = 200) => Response.json(body, { status });
const pathOf = ({ key }: MonthBankLine) => `/api/lines/${encodeURIComponent(key!)}`;
const noCategory = (line: MonthBankLine, place: number): ItemView =>
  onLine(
    place,
    line,
    { kind: 7, kindName: "No Category", says: ["It has no Category."] },
    { missingReceipt: false, noCategory: true },
  );
const view = () =>
  octoberView({ lines, open: lines.flatMap((line, i) => (line.category === "" ? [noCategory(line, i + 1)] : [])) });

beforeEach(() => {
  asked = [];
  lines = [KIOSK, CAFE];
  offer = offerOf();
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
      const body = typeof init?.body === "string" ? (JSON.parse(init.body) as Record<string, unknown>) : {};
      asked.push({ path, method, body });
      const answer = answers[`${method} ${path}`];
      if (answer !== undefined) return answer(body);
      const line = lines.find((l) => path.startsWith(pathOf(l)));
      if (line && method === "GET") return json(lineDetail(line));
      if (line && path.endsWith("/offer")) return json(offer);
      if (line) {
        const category = body.category as string;
        lines = lines.map((l) => (l.key === line.key ? { ...l, category, state: "done" } : l));
        return json({ saved: true, change: "c1" });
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

const OFFER = `POST ${pathOf(KIOSK)}/offer`;
const PREVIEW = "POST /api/offers/offer-1/preview";
const TAKE = "POST /api/offers/offer-1/take";
const count = (path: string) => asked.filter((a) => a.path === path && a.method === "GET").length;
const sentTo = (path: string) => asked.filter((a) => `${a.method} ${a.path}` === path).map((a) => a.body);
const button = (name: string | RegExp) => screen.findByRole<HTMLButtonElement>("button", { name });
const question = async (name = ADD) => within(await screen.findByRole("form", { name }));
const bankText = () => screen.getByRole<HTMLInputElement>("textbox", { name: "Bank Text Starts With" });
function held() {
  let send!: (res: Response) => void;
  const answer = () => new Promise<Response>((resolve) => (send = resolve));
  return { answer, send: (body: unknown, status = 200) => act(async () => send(json(body, status))) };
}
/** Each comes after the one before it on the page. */
const inOrder = (...places: Element[]) =>
  places.every((place, i) => i === 0 || !!(places[i - 1]!.compareDocumentPosition(place) & 4));
const pause = (ms: number) => act(async () => new Promise((resolve) => setTimeout(resolve, ms)));

/** Sets the kiosk's Category from the keyboard, which brings the offer. */
async function savedKiosk(): Promise<UserEvent> {
  const user = userEvent.setup();
  render(<App />);
  await user.click(await button("Example Kiosk"));
  await user.type(await screen.findByRole("combobox", { name: "Category" }), "travel{Enter}{Enter}");
  await screen.findByText(SAVED);
  // The line and the months are read again.
  await waitFor(() => expect(count(pathOf(KIOSK))).toBe(3));
  return user;
}

describe("a save that may be worth a rule", () => {
  it("asks for the offer, says first that the line is saved, and has one primary button", async () => {
    await savedKiosk();
    expect(sentTo(`POST ${pathOf(KIOSK)}/category`)).toEqual([{ category: "Travel", seen: "seen--" }]);
    expect(sentTo(OFFER)).toEqual([{ set: ["category"] }]);
    const form = await question();
    const saved = screen.getByText(SAVED);
    expect(saved.compareDocumentPosition(form.getByRole("heading", { name: ADD }))).toBe(
      Node.DOCUMENT_POSITION_FOLLOWING,
    );
    // Nothing takes the focus from where the admin saved, and a screen reader hears of the question.
    expect(document.activeElement).toBe(screen.getByRole("combobox", { name: "Category" }));
    expect(screen.getByText(/^Example Kiosk, .*: A vendor rule is offered\.$/).getAttribute("role")).toBe("status");
    const primary = screen.getAllByRole("button").filter((b) => b.classList.contains("btn--primary"));
    expect(primary.map((b) => b.textContent)).toEqual(["Add Rule"]);
  });

  it("has the three choices right under the count, before the bank lines, to see and by the keyboard", async () => {
    const user = await savedKiosk();
    const [add, skip, stop] = [
      await button("Add Rule"),
      await button("Skip"),
      await button("Don't Offer for This Vendor Again"),
    ];
    const fold = await button("Already Match, 1");
    const count = screen.getByText(/^Matches 4 bank lines/);
    expect(inOrder(bankText(), count, add, skip, stop, screen.getByText("Filled now"), fold)).toBe(true);
    add.focus();
    for (const next of [skip, stop, fold]) {
      await user.tab();
      expect(document.activeElement).toBe(next);
    }
  });

  it("folds the lines that match already", async () => {
    const user = await savedKiosk();
    const fold = await button("Already Match, 1");
    expect(fold.getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByText("Example Kiosk, 03.10.2026, €24.90")).toBeNull();
    await user.click(fold);
    expect(fold.getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByText("Example Kiosk, 03.10.2026, €24.90")).toBeTruthy();
  });

  it("shows every line it fills on a press, since a wrong one can be the last", async () => {
    const four = [1, 2, 3, 4].map((n) => covered(n === 4 ? "Example Kiosk Hotel" : "Example Kiosk"));
    offer = offerOf([offeredRule({ lines: { category: coveredLines({ filledNow: four }), tag: null } })]);
    const user = await savedKiosk();
    const all = await button("Show All 4, Filled now");
    expect(all.getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByText(/^Example Kiosk Hotel/)).toBeNull();
    await user.click(all);
    expect(screen.getByText(/^Example Kiosk Hotel/)).toBeTruthy();
    expect((await button("Show Fewer, Filled now")).getAttribute("aria-expanded")).toBe("true");
    expect(document.activeElement?.textContent).toBe("Show Fewer");
  });

  it("is quiet when there is no rule to offer, and says why only when the server does", async () => {
    offer = noOfferBecause("A turned-off vendor rule covers this bank text.");
    await savedKiosk();
    expect(screen.getByText("A turned-off vendor rule covers this bank text.").getAttribute("role")).toBeNull();
    expect(screen.queryByRole("form", { name: ADD })).toBeNull();
    expect((await button("Save")).classList.contains("btn--primary")).toBe(true);
  });

  it("goes with the undo of that save", async () => {
    const user = await savedKiosk();
    answers["GET /api/undo/changes/c1"] = () =>
      json({ entry: null, undo: [], kept: [], confirm: "Undo Change", nothing: null, digest: "d1" });
    answers["POST /api/undo/changes/c1"] = () => {
      lines = [KIOSK, CAFE];
      return json({ summary: "Undid 1 change", undone: [], kept: [], missed: [] });
    };
    await user.click(await button("Undo..."));
    await button("Undo Change");
    expect(screen.queryByRole("form", { name: ADD })).toBeNull();
    await user.click(await button("Cancel"));
    expect(await question()).toBeTruthy();
    await user.click(await button("Undo..."));
    await user.click(await button("Undo Change"));
    await screen.findByText("Undid 1 change.");
    await waitFor(() => expect(count(pathOf(KIOSK))).toBe(5));
    expect(screen.queryByRole("form", { name: ADD })).toBeNull();
  });
});

describe("while the offer is looked for", () => {
  const LOOKING = "Looking for a vendor rule...";
  const categoryField = () => screen.findByRole<HTMLInputElement>("combobox", { name: "Category" });

  it("the save is confirmed and can be undone, and the offer comes under it without the focus", async () => {
    const looking = held();
    answers[OFFER] = looking.answer;
    const user = await savedKiosk();
    expect(screen.getByText(LOOKING)).toBeTruthy();
    expect((await button("Undo...")).getAttribute("aria-disabled")).toBeNull();
    // The admin goes on in the form.
    await user.clear(await categoryField());
    await user.type(await categoryField(), "me");
    await looking.send(offerOf());
    expect(await question()).toBeTruthy();
    expect(screen.queryByText(LOOKING)).toBeNull();
    expect([document.activeElement, (await categoryField()).value]).toEqual([await categoryField(), "me"]);
  });

  it("the next line can be set and saved, the offer opens nothing there, and it waits on its own", async () => {
    const [first, second] = [held(), held()];
    answers[OFFER] = first.answer;
    answers[`POST ${pathOf(CAFE)}/offer`] = second.answer;
    const user = await savedKiosk();
    await user.click(await button("Example Cafe"));
    await user.type(await categoryField(), "me{Enter}");
    await first.send(offerOf());
    expect(screen.queryByRole("form", { name: ADD })).toBeNull();
    expect([document.activeElement, (await categoryField()).value]).toEqual([await categoryField(), "Meals"]);
    await user.keyboard("{Enter}");
    expect(await screen.findByText("Saved. Its Category is Meals now.")).toBeTruthy();
    await second.send(offerOf([changedRule()]));
    expect(await question("Change This Vendor's Rule")).toBeTruthy();

    // Back on the first one, which can be taken though another line was saved in between.
    await user.click(await button(/Finished Line/));
    await user.click(await button("Example Kiosk"));
    answers[TAKE] = () => json(TAKEN);
    await question();
    await user.click(await button("Add Rule"));
    expect(await screen.findByText(/^Added\./)).toBeTruthy();
    expect(sentTo(TAKE)).toEqual([{ rule: 0 }]);
  });

  it("the offer opens nothing over what the admin types beside the line, and Show Rule opens it", async () => {
    const looking = held();
    answers[OFFER] = looking.answer;
    const user = await savedKiosk();
    // Such as the reason for dismissing an item.
    const reason = document.body.appendChild(document.createElement("textarea"));
    reason.focus();
    await looking.send(offerOf());
    expect(document.activeElement).toBe(reason);
    expect(screen.getByText("A vendor rule is offered.")).toBeTruthy();
    expect(screen.queryByRole("form", { name: ADD })).toBeNull();
    reason.remove();
    await user.click(await button("Show Rule"));
    expect(document.activeElement).toBe((await question()).getByRole("heading", { name: ADD }));
  });

  it("one that came while the admin typed elsewhere is open when its line is opened again", async () => {
    const looking = held();
    answers[OFFER] = looking.answer;
    const user = await savedKiosk();
    await user.click(await button("Example Cafe"));
    const reason = document.body.appendChild(document.createElement("textarea"));
    reason.focus();
    await looking.send(offerOf());
    reason.remove();
    await user.click(await button(/Finished Line/));
    await user.click(await button("Example Kiosk"));
    expect(await question()).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Show Rule" })).toBeNull();
  });

  it("that fails is told quietly, and the line is saved all the same", async () => {
    answers[OFFER] = () => json({ error: "Couldn't work it out.", problemId: "p1" }, 502);
    await savedKiosk();
    expect((await screen.findByText("Couldn't work it out.")).getAttribute("role")).toBeNull();
    expect(screen.getByText(SAVED)).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(reportsOffered()).toEqual(["/report-a-problem?problem=p1"]);
  });
});

describe("typing in the offer", () => {
  it("counts the lines again once it stops, with the focus still in the field, and says the new count", async () => {
    const user = await savedKiosk();
    const preview = held();
    answers[PREVIEW] = preview.answer;
    const status = screen.getByText(/^Matches 4 bank lines/);
    expect(status.getAttribute("role")).toBe("status");
    await user.clear(bankText());
    await user.type(bankText(), "EXAMPLE");
    // Enter takes nothing while the count is of another text.
    await user.keyboard("{Enter}");
    expect(status.textContent).toBe("Counting the bank lines...");
    await waitFor(() => expect(sentTo(PREVIEW).at(-1)).toEqual({ bankText: "EXAMPLE" }));
    expect(document.activeElement).toBe(bankText());
    await preview.send(offerOf([offeredRule({ bankText: "EXAMPLE", lines: { category: coveredLines(), tag: null } })]));
    expect(status.textContent).toMatch(/^Matches 0 bank lines/);
    expect([document.activeElement, bankText().value]).toEqual([bankText(), "EXAMPLE"]);
    expect(sentTo(TAKE)).toEqual([]);
  });

  it("waits 300 ms after each letter, and asks nothing once the text is as it was", async () => {
    await savedKiosk();
    const timers = vi.spyOn(globalThis, "setTimeout");
    const type = (value: string) => fireEvent.change(bankText(), { target: { value } });
    type("EXAMPLE KIOSK 1");
    expect(timers.mock.calls.filter(([, ms]) => ms === 300)).toHaveLength(1);
    // Back before the time is up.
    type("EXAMPLE KIOSK 12");
    timers.mockRestore();
    await pause(400);
    expect(sentTo(PREVIEW)).toEqual([]);
  });

  it("says why a text can't be used, tied to its field", async () => {
    const user = await savedKiosk();
    const sentence = "A rule already has this bank text. Change that rule instead.";
    const refusals = [{ field: "Bank text starts with", sentence }];
    answers[PREVIEW] = () => json(offerOf([offeredRule({ refusals, lines: { category: null, tag: null } })]));
    await user.type(bankText(), "X");
    const refusal = await screen.findByText(sentence);
    expect(bankText().getAttribute("aria-invalid")).toBe("true");
    expect(document.getElementById(bankText().getAttribute("aria-describedby")!)!.contains(refusal)).toBe(true);
    await user.click(await button("Add Rule"));
    expect(sentTo(TAKE)).toEqual([]);
  });

  it("that can't be counted says why, and Try Again asks once more", async () => {
    const user = await savedKiosk();
    answers[PREVIEW] = () => {
      throw new TypeError("Failed to fetch");
    };
    await user.type(bankText(), "X");
    expect((await screen.findByRole("alert")).textContent).toMatch(/isn't running/);
    answers[PREVIEW] = () => json(offerOf());
    await user.click(await button("Try Again"));
    // The button is gone, and the focus isn't lost with it.
    expect(document.activeElement?.textContent).toBe(ADD);
    expect(await screen.findByText(/^Matches 4 bank lines/)).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("asks at once for the other payments", async () => {
    offer = offerOf([offeredRule()], { side: "out" });
    const user = await savedKiosk();
    answers[PREVIEW] = () => json(offerOf([offeredRule({ category: "", creditCategory: "Travel" })], { side: "out" }));
    const side = await button("Payments In");
    await user.click(side);
    expect(await screen.findByText("The rule gives payments in the Credit Category Travel.")).toBeTruthy();
    expect(side.getAttribute("aria-pressed")).toBe("true");
    expect(sentTo(PREVIEW)).toEqual([{ side: "in" }]);
  });
});

describe("the three choices", () => {
  it("is taken while a receipt is still being filed", async () => {
    answers[TAKE] = () => json(TAKEN);
    const { user } = await filingUnderWay(<App />, answers, /^Months/);
    await user.click(await button("Example Kiosk"));
    await user.type(await screen.findByRole("combobox", { name: "Category" }), "travel{Enter}{Enter}");
    await user.click(await button("Add Rule"));
    expect(await screen.findByText("Added. 2 bank lines are filled as this rule says.")).toBeTruthy();
    expect([sentTo(`POST ${FILING}`).length, sentTo(TAKE).length]).toEqual([1, 1]);
  });

  it("taking it sends it once, puts the focus on what it did, and reads the months and the line again", async () => {
    const user = await savedKiosk();
    const take = held();
    answers[TAKE] = take.answer;
    const months = count("/api/months");
    await user.click(await button("Add Rule"));
    await user.click(await button("Add Rule"));
    const going = screen.getAllByText("Adding the rule...");
    expect(going.map((e) => e.getAttribute("role"))).toEqual(["status", null]);
    // By the button, and not under all the bank lines.
    expect(inOrder(await button("Add Rule"), going[1]!, screen.getByText("Filled now"))).toBe(true);
    // Every other click waits for it.
    expect(screen.getByText(/^Save and Undo are unavailable\. The app is still busy/)).toBeTruthy();
    await take.send(TAKEN);
    const done = screen.getByText("Added. 2 bank lines are filled as this rule says.");
    expect(document.activeElement).toBe(done);
    expect(sentTo(TAKE)).toEqual([{ rule: 0 }]);
    expect(screen.queryByRole("form", { name: ADD })).toBeNull();
    // The line's own result stays beside it.
    expect(screen.getByText(SAVED)).toBeTruthy();
    await waitFor(() => expect(count("/api/months")).toBe(months + 1));
  });

  it("the rule can be undone from there", async () => {
    const user = await savedKiosk();
    answers[TAKE] = () => json(TAKEN);
    await user.click(await button("Add Rule"));
    const done = await screen.findByText(/^Added\./);
    answers["GET /api/undo/changes/c2"] = () => {
      const undo = [{ what: "Added the vendor rule", effect: "Clears the rule" }];
      return json({ entry: null, undo, kept: [], confirm: "Undo Change", nothing: null, digest: "d2" });
    };
    answers["POST /api/undo/changes/c2"] = () => json({ summary: "Undid 1 change", undone: [], kept: [], missed: [] });
    expect(done).toBeTruthy();
    await user.click(await button("Undo Rule..."));
    expect(document.activeElement?.textContent).toBe("Undo This Change");
    await screen.findByText("Clears the rule");
    const months = count("/api/months");
    await user.click(await button("Undo Change"));
    expect(await screen.findByText("Undid 1 change.")).toBe(document.activeElement);
    expect(sentTo("POST /api/undo/changes/c2")).toEqual([{ digest: "d2" }]);
    await waitFor(() => expect(count("/api/months")).toBe(months + 1));
  });

  it("half done says what is missing, and Try Again sends the same request", async () => {
    const user = await savedKiosk();
    const missed = "The proposals couldn't be added. Try again to finish.";
    answers[TAKE] = () => json({ ...TAKEN, missed, problemId: "p2" });
    await user.click(await button("Add Rule"));
    expect((await screen.findByRole("alert")).textContent).toBe(`Added. ${TAKEN.says} ${missed}`);
    expect(reportsOffered()).toEqual(["/report-a-problem?problem=p2"]);
    const take = held();
    answers[TAKE] = take.answer;
    await user.click(await button("Try Again"));
    // It keeps the focus while it goes, and the question doesn't come back.
    expect(document.activeElement).toBe(await button("Try Again"));
    expect(screen.queryByRole("form", { name: ADD })).toBeNull();
    await take.send(TAKEN);
    expect(await screen.findByText(`Added. ${TAKEN.says}`)).toBe(document.activeElement);
    expect(sentTo(TAKE)).toEqual([{ rule: 0 }, { rule: 0 }]);
  });

  it("Skip sends nothing and gives the focus back to Save", async () => {
    const user = await savedKiosk();
    const before = asked.length;
    await user.click(await button("Skip"));
    expect(screen.queryByRole("form", { name: ADD })).toBeNull();
    expect(document.activeElement).toBe(await button("Save"));
    expect(asked).toHaveLength(before);
  });

  it("Don't Offer for This Vendor Again sends that, and says so", async () => {
    const user = await savedKiosk();
    answers["POST /api/offers/offer-1/stop"] = () => json({ saved: true, change: "c3" });
    await user.click(await button("Don't Offer for This Vendor Again"));
    const said = "Saved. No rule is offered again for bank text that starts with EXAMPLE KIOSK 12.";
    expect(await screen.findByText(said)).toBe(document.activeElement);
    expect(sentTo("POST /api/offers/offer-1/stop")).toEqual([{ rule: 0 }]);
  });

  it("wait while a run is going, with the reason", async () => {
    const user = await savedKiosk();
    answers["GET /api/lock"] = () => json({ state: "held", ours: false, banner: "A run is going: Filing." });
    answers[TAKE] = () => json({ error: "A run is going: Filing.", runGoing: true }, 409);
    await user.click(await button("Add Rule"));
    expect((await screen.findByRole("alert")).textContent).toBe("A run is going: Filing.");
    const why = await screen.findByText("Add Rule is unavailable. A run is going.");
    const count = screen.getByText(/^Matches 4 bank lines/);
    expect((await button("Add Rule")).getAttribute("aria-describedby")).toBe(`${count.id} ${why.id}`);
    expect(inOrder(await button("Add Rule"), why, screen.getByText("Filled now"))).toBe(true);
    await user.click(await button("Add Rule"));
    expect(sentTo(TAKE)).toHaveLength(1);
  });
});

describe("Read Again", () => {
  it("asks for the line's offer anew, saves nothing, and goes to the new offer", async () => {
    const user = await savedKiosk();
    answers[TAKE] = () => json({ error: ENDED }, 410);
    await user.click(await button("Add Rule"));
    expect((await screen.findByRole("alert")).textContent).toBe(ENDED);
    // The button that had the focus is gone.
    expect(document.activeElement).toBe(screen.getByRole("alert"));
    expect(screen.queryByRole("button", { name: "Add Rule" })).toBeNull();
    offer = offerOf([changedRule()]);
    await user.click(within(screen.getByRole("form", { name: ADD })).getByRole("button", { name: "Read Again" }));
    await question("Change This Vendor's Rule");
    expect(document.activeElement?.textContent).toBe("Change This Vendor's Rule");
    expect(sentTo(OFFER)).toEqual([{ set: ["category"] }, { set: ["category"] }]);
    expect(sentTo(`POST ${pathOf(KIOSK)}/category`)).toHaveLength(1);
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.getByText(SAVED)).toBeTruthy();
  });

  it("is for the other rule once one of two is taken", async () => {
    offer = offerOf([changedRule(), changedRule({ says: ["The second rule."] })]);
    const user = await savedKiosk();
    expect(screen.queryByText("The second rule.")).toBeNull();
    answers[TAKE] = () => json(TAKEN);
    await user.click(await button("Change Rule"));
    expect(await screen.findByText(/^Changed\./)).toBe(document.activeElement);
    const second = await question("Change This Vendor's Rule");
    expect(second.getByText("The second rule.")).toBeTruthy();
    expect(second.queryByRole("button", { name: "Change Rule" })).toBeNull();
    const again = second.getByRole("button", { name: "Read Again" });
    expect(again.classList.contains("btn--primary")).toBe(true);
    offer = offerOf([changedRule({ says: ["The second rule."] })]);
    await user.click(again);
    expect(await button("Change Rule")).toBeTruthy();
    // The first one can still be undone.
    expect(screen.getByText(/^Changed\./)).toBeTruthy();
    expect(await button("Undo Rule...")).toBeTruthy();
  });
});

describe("an offer whose line is closed", () => {
  it("is still there when the line is opened again, with what was typed", async () => {
    const user = await savedKiosk();
    answers[PREVIEW] = () => json(offerOf());
    await user.type(bankText(), "X");
    await user.click(await button("Example Cafe"));
    expect(screen.queryByRole("form", { name: ADD })).toBeNull();
    await user.click(await button("1 Finished Line"));
    await user.click(await button("Example Kiosk"));
    await question();
    expect(bankText().value).toBe("EXAMPLE KIOSK 12X");
  });

  it("tells at the top of the page how taking it went", async () => {
    const user = await savedKiosk();
    const take = held();
    answers[TAKE] = take.answer;
    await user.click(await button("Add Rule"));
    await user.click(await button("Example Cafe"));
    await take.send(TAKEN);
    const card = within(screen.getByRole("region", { name: "Example Kiosk, 03.10.2026, €24.90" }));
    expect(card.getByText(/^Added\./)).toBeTruthy();
    await user.click(card.getByRole("button", { name: "Close" }));
    expect(screen.queryByText(/^Added\./)).toBeNull();
    expect(document.activeElement?.textContent).toBe("October 2026");
  });
});

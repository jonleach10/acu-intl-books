// Choosing another bank line on the Receipts screen (#630), on Node: when the choice is there, what the search and a pick
// ask for, that a pick files nothing, and that the offer on screen is always the picked line's own. Made-up data only.

import { describe, expect, it } from "vitest";
import type { FilingOffer, FoundBankLines, PossibleReceiptLine, ReceiptLine, ScanDetail } from "../src/app/api";
import type { LineAction } from "../src/app/web/line-choice";
import {
  type FileAnswer,
  type Held,
  linesToAsk,
  noReceipts,
  type ReceiptsAction,
  receiptsReducer,
  type ReceiptsState,
  receiptsStatus,
  receiptsToRead,
  receiptsView,
  receiptToFile,
} from "../src/app/web/receipts-view";
import { bankLine, halfFiled, OFFER, scan, waits, withTip } from "./helpers/receipts-pile";

const FREE: Held = { runIsGoing: false, noUndo: false };
const [A, B, C, D] = ["Example Bakery", "Example Cinema", "Example Florist", "Example Garage"] as const;
const TAKEN = "It has a receipt already.";
const WHY = "That bank line has something under Receipt already.";

const after = (state: ReceiptsState, ...actions: ReceiptsAction[]) => actions.reduce(receiptsReducer, state);
const stood = (state: ReceiptsState) => after(state, { type: "stands", scan: state.queue[0]! });

let n = 100;
function read(state: ReceiptsState, details: Record<string, ScanDetail>): ReceiptsState {
  const all = receiptsToRead(state).reduce((to, id) => {
    const asked = ++n;
    return after(
      to,
      { type: "asked", scan: id, n: asked },
      { type: "read", scan: id, n: asked, detail: details[id] ?? scan(id) },
      { type: "picture", scan: id, is: "shown" },
    );
  }, state);
  return stood(all);
}
const start = (detail: ScanDetail, ...more: string[]) =>
  read(
    after(
      noReceipts,
      { type: "pile-asked", n: 1 },
      {
        type: "pile-read",
        n: 1,
        pile: { receipts: [A, ...more].map((name) => waits(name)), waiting: 0, missing: null },
      },
    ),
    { [A]: detail },
  );
const front = (state: ReceiptsState) => receiptsView(state, FREE).front!;
const sends = (state: ReceiptsState) => receiptToFile(state, state.queue[0]!);
const lines = (state: ReceiptsState, ...actions: LineAction[]) =>
  after(state, ...actions.map((action) => ({ type: "lines" as const, scan: A, action })));

/** A line as the search gives it. */
function plain(vendor: string, over: Partial<ReceiptLine> = {}): ReceiptLine {
  const { year, key, name, date, amount, month, taken, takenBy } = bankLine(vendor);
  return { year, key, name, vendor, date, amount, month, taken, takenBy, ...over };
}
const possible = (vendor: string, over: Partial<PossibleReceiptLine> = {}) =>
  bankLine(vendor, { suggested: false, file: { ...OFFER, mark: `mark ${vendor}` }, ...over });
const idOf = (vendor: string) => `2026 key ${vendor}`;
const pick = (state: ReceiptsState, vendor: string) => lines(state, { type: "picked", line: idOf(vendor) });
const typed = (state: ReceiptsState, text: string) => lines(state, { type: "typed", text });
/** The search is asked and answered. */
function found(state: ReceiptsState, q: string, answer: FoundBankLines): ReceiptsState {
  const asked = ++n;
  return lines(typed(state, q), { type: "searching", n: asked, q }, { type: "found", n: asked, found: answer });
}
/** A picked line's offer is asked for, and this is the answer. */
function offered(state: ReceiptsState, offer: Partial<FilingOffer> | null): ReceiptsState {
  const asked = ++n;
  const answer = offer === null ? { offer: null, why: WHY } : { offer: { ...OFFER, ...offer }, why: null };
  return lines(state, { type: "offer-asked", n: asked }, { type: "offered", n: asked, answer });
}

const UNREAD = scan(A, { reason: "No text was found on this receipt.", bank: { says: null, lines: [] } });
const SEVERAL = scan(A, {
  readBy: "Read from its own text",
  bank: { says: "More than one bank line fits.", lines: [possible(B), possible(C), possible(D, { taken: TAKEN })] },
});
const SURE = scan(A, { bank: { says: null, lines: [bankLine(A), possible(B)] } });

describe("the choice of a line", () => {
  it("is folded behind Another Line where one is suggested, with the other lines that are near", () => {
    const state = start(SURE);
    expect(front(state)).toMatchObject({ another: { isOpen: false }, choose: null, lines: [{ vendor: A }] });
    const open = lines(state, { type: "another" });
    expect(front(open)).toMatchObject({
      another: { isOpen: true },
      choose: { lines: [{ line: { vendor: B }, canPick: true }], text: "", found: [], says: null },
      file: { inert: false },
    });
    expect(front(lines(open, { type: "another" })).choose).toBeNull();
  });

  it("is there at once where several fit, and one that has a receipt can't be picked", () => {
    const state = start(SEVERAL);
    expect(front(state)).toMatchObject({
      says: "More than one bank line fits.",
      notes: [],
      lines: [],
      another: null,
      file: null,
      choose: {
        lines: [
          { line: { vendor: B }, says: "The amount, the date and the vendor are on the receipt.", canPick: true },
          { line: { vendor: C }, canPick: true },
          { line: { vendor: D }, says: TAKEN, canPick: false },
        ],
      },
    });
    expect(pick(state, D)).toBe(state);
  });

  it("is a search alone for one that couldn't be read, and says what to search by", () => {
    expect(front(start(UNREAD))).toMatchObject({
      says: "No text was found on this receipt.",
      notes: ["Search by the date, the shop or the amount you can see."],
      choose: { lines: [], found: [] },
    });
  });

  it.each([
    ["is on its line, with the rest of filing it to do", halfFiled(A)],
    ["has a page missing", scan(A, { bank: null })],
    ["can't be shown", scan(A, { pages: 0 })],
  ])("isn't there for a receipt that %s", (_, detail) => {
    const state = lines(start(detail), { type: "another" });
    expect(front(state)).toMatchObject({ another: null, choose: null });
    expect(linesToAsk(state)).toBeNull();
  });
});

describe("the search", () => {
  const LINE = { lines: [plain(C), plain(D, { taken: TAKEN })], says: null };

  it("asks once the typing stops, and for the newest text only", () => {
    const state = start(UNREAD);
    expect(linesToAsk(state)?.search).toBeNull();
    expect(linesToAsk(typed(state, "  "))?.search).toBeNull();
    const first = typed(state, " flor ");
    expect(linesToAsk(first)?.search).toEqual({ q: "flor", afterMs: 300 });
    expect(front(first).choose!.says).toBe("Searching...");
    const asked = lines(first, { type: "searching", n: 5, q: "flor" });
    expect(linesToAsk(asked)?.search).toBeNull();
    // The answer for the text before comes late.
    const more = typed(asked, "florist");
    expect(lines(more, { type: "found", n: 5, found: LINE })).toBe(more);
    expect(linesToAsk(more)?.search?.q).toBe("florist");
  });

  it("shows those that have a receipt too, which can't be picked, and what the server says of them all", () => {
    const state = found(start(UNREAD), "october", { ...LINE, says: "The first 30 of 212 bank lines." });
    expect(front(state).choose).toMatchObject({
      found: [
        { line: { vendor: C }, says: null, canPick: true },
        { line: { vendor: D }, says: TAKEN, canPick: false },
      ],
      says: "The first 30 of 212 bank lines.",
    });
    expect(pick(state, D)).toBe(state);
    const none = found(state, "xyz", { lines: [], says: "No bank line fits." });
    expect(front(none).choose).toMatchObject({ found: [], says: "No bank line fits." });
    expect(front(typed(none, "")).choose).toMatchObject({ found: [], says: null });
  });

  it("says why it got no answer, and asks again at a click", () => {
    const failed = lines(
      typed(start(UNREAD), "flor"),
      { type: "searching", n: 5, q: "flor" },
      { type: "search-failed", n: 5, message: "Google can't be reached." },
    );
    expect(front(failed).choose).toMatchObject({ failure: "Google can't be reached.", says: null });
    expect(linesToAsk(failed)?.search).toBeNull();
    expect(linesToAsk(typed(failed, "flor"))?.search).toEqual({ q: "flor", afterMs: 0 });
  });

  it("asks again after a filing, since another receipt may have the line now", () => {
    const state = found(start(UNREAD, B), "october", LINE);
    expect(linesToAsk(state)?.search).toBeNull();
    const again = read(after(state, { type: "pile-asked", n: 9 }), { [A]: UNREAD });
    expect(linesToAsk(again)?.search).toEqual({ q: "october", afterMs: 0 });
    // What was found stays until then.
    expect(front(again).choose!.found).toHaveLength(2);
  });

  it("isn't asked again for a space typed after it, and the answer on its way still counts", () => {
    const asked = lines(typed(start(UNREAD), "flor"), { type: "searching", n: 5, q: "flor" });
    const spaced = typed(asked, "flor ");
    expect(linesToAsk(spaced)?.search).toBeNull();
    expect(front(spaced).choose!.text).toBe("flor ");
    expect(front(lines(spaced, { type: "found", n: 5, found: LINE })).choose!.found).toHaveLength(2);
  });

  it("can be picked from, when the receipt's page is older and still says the line has a receipt", () => {
    const old = scan(A, { bank: { says: null, lines: [possible(D, { taken: TAKEN, file: null })] } });
    const state = found(start(old), "garage", { lines: [plain(D)], says: null });
    expect(front(state).choose!.found).toMatchObject([{ canPick: true }]);
    const picked = pick(state, D);
    expect(front(picked).lines).toMatchObject([{ vendor: D }]);
    expect(linesToAsk(picked)?.offer).toMatchObject({ key: `key ${D}` });
  });

  it("doesn't offer the line that is in front already", () => {
    const state = found(lines(start(SURE), { type: "another" }), "bakery", { lines: [plain(A)], says: null });
    expect(front(state).choose!.found).toMatchObject([{ says: "This is the one above.", canPick: false }]);
  });

  it("says how many lines it found", () => {
    const says = (...names: string[]) =>
      front(found(start(UNREAD), "example", { lines: names.map((name) => plain(name)), says: null })).choose!.says;
    expect(says(C)).toBe("1 bank line fits.");
    expect(says(B, C, D)).toBe("3 bank lines fit.");
  });

  it("lists a line that is among the next best ones there alone, and still counts it", () => {
    const search = (...names: string[]) =>
      front(found(start(SEVERAL), "example", { lines: names.map((name) => plain(name)), says: null })).choose!;
    const some = search(A, B, C);
    expect(some.lines.map((l) => l.line.vendor)).toEqual([B, C, D]);
    expect(some.found.map((l) => l.line.vendor)).toEqual([A]);
    expect(some.says).toBe("3 bank lines fit. 2 of them are above.");
    expect(search(A, B).says).toBe("2 bank lines fit. 1 of them is above.");
    expect(search(B)).toMatchObject({ found: [], says: "1 bank line fits. It's above." });
  });

  it("lists a line once also when the receipt's page still says that it has a receipt", () => {
    const state = found(start(SEVERAL), "garage", { lines: [plain(D)], says: null });
    const { lines: best, found: more, says } = front(state).choose!;
    expect(best.map((l) => l.line.vendor)).toEqual([B, C]);
    expect(more).toMatchObject([{ line: { vendor: D }, canPick: true }]);
    expect(says).toBe("1 bank line fits.");
  });
});

describe("what is said of a picked line", () => {
  const picked = () => pick(found(start(UNREAD), "flor", { lines: [plain(C)], says: null }), C);
  const said = (state: ReceiptsState) => front(state).said;

  it("is nothing before one is picked, also beside a suggested one", () => {
    expect([said(start(UNREAD)), said(start(SURE))]).toEqual(["", ""]);
  });

  it("is that it's checked, then that it's ready", () => {
    expect(said(picked())).toBe("Checking this bank line...");
    const ready = "This bank line is ready. Click Yes, File It to file the receipt.";
    expect(said(stood(offered(picked(), {})))).toBe(ready);
    expect(said(stood(pick(lines(start(SURE), { type: "another" }), B)))).toBe(ready);
  });

  it("is why it can't be filed on, and what to do", () => {
    expect(said(offered(picked(), null))).toBe(`${WHY} Pick another line, or click Leave for Later.`);
  });

  it("is what Yes, File It still waits for", () => {
    const needs = { field: "total" as const, why: "Look at the receipt: Is its total €13.40?" };
    const asks = stood(offered(picked(), { needs }));
    expect(said(asks)).toBe("Look at the total on the receipt first.");
    const looked = after(asks, { type: "chosen", scan: A, choice: { isTotalRight: true } });
    expect(said(looked)).toMatch(/^This bank line is ready\./);
  });

  it("is nothing when its offer didn't come: the alert says that", () => {
    const failed = lines(
      picked(),
      { type: "offer-asked", n: 50 },
      { type: "offer-failed", n: 50, message: "Google can't be reached." },
    );
    expect(said(failed)).toBe("");
  });
});

describe("a picked line", () => {
  it("files nothing, and stands where the suggested one stood, with its own offer", () => {
    const picked = pick(lines(start(SURE), { type: "another" }), B);
    expect(picked.line.going).toBeNull();
    expect(front(picked)).toMatchObject({
      says: "This is the bank line you picked.",
      lines: [{ vendor: B }],
      another: { isOpen: false },
      choose: null,
      focus: "says",
    });
    // A double click on the pick isn't one on Yes, File It.
    expect(sends(picked)).toBeNull();
    expect(sends(stood(picked))).toMatchObject({
      scan: A,
      body: { line: { year: 2026, key: `key ${B}` }, mark: `mark ${B}` },
    });
    // The receipt's page had the offer, so nothing is asked.
    expect(linesToAsk(picked)?.offer).toBeNull();
    const back = stood(pick(lines(picked, { type: "another" }), A));
    expect(front(back).says).toBe("This looks like its bank line.");
    expect(sends(back)?.body.mark).toBe(OFFER.mark);
  });

  it("doesn't say of itself what was said beside the suggested one", () => {
    const reason = "This receipt was taken off this bank line before.";
    const state = start(scan(A, { reason, bank: { says: null, lines: [bankLine(A), possible(B)] } }));
    expect(front(state).notes).toEqual([reason]);
    const picked = pick(lines(state, { type: "another" }), B);
    expect(front(picked).notes).toEqual([]);
    expect(front(pick(lines(picked, { type: "another" }), A)).notes).toEqual([reason]);
  });

  it("from the search asks for its offer, and files nothing until it is here", () => {
    const picked = stood(pick(found(start(UNREAD), "flor", { lines: [plain(C)], says: null }), C));
    expect(linesToAsk(picked)?.offer).toMatchObject({ year: 2026, key: `key ${C}` });
    expect(front(picked)).toMatchObject({
      lines: [{ vendor: C }],
      facts: [],
      file: { inert: true, waits: "Checking this bank line..." },
    });
    expect(sends(picked)).toBeNull();
    const note = "Paid with a coupon";
    const ready = offered(picked, { mark: "mark-picked", note });
    expect(front(ready).facts.at(-1)).toEqual({ term: "Note in Details", texts: [note] });
    expect(sends(ready)?.body).toEqual({ line: { year: 2026, key: `key ${C}` }, mark: "mark-picked" });
    expect(linesToAsk(ready)?.offer).toBeNull();
  });

  it("never gets the offer of a line picked before it", () => {
    const both = { lines: [plain(B), plain(C)], says: null };
    const first = lines(pick(found(start(UNREAD), "example", both), B), { type: "offer-asked", n: 50 });
    const second = pick(lines(first, { type: "another" }), C);
    const late = lines(second, { type: "offered", n: 50, answer: { offer: { ...OFFER, mark: "of B" }, why: null } });
    expect(late).toBe(second);
    const asked = lines(second, { type: "offer-asked", n: 51 });
    expect(lines(asked, { type: "offered", n: 50, answer: { offer: OFFER, why: null } })).toBe(asked);
    expect(linesToAsk(second)?.offer).toMatchObject({ key: `key ${C}` });
  });

  it("asks for the word on the total of one that couldn't be read, and takes no word given before", () => {
    const needs = { field: "total" as const, why: "Look at the receipt: Is its total €13.40?" };
    const picked = stood(pick(found(start(UNREAD), "flor", { lines: [plain(C), plain(D)], says: null }), C));
    const asks = offered(picked, { mark: "mark-c", needs });
    expect(front(asks)).toMatchObject({ total: { says: needs.why, isRight: false }, file: { inert: true } });
    const said = after(asks, { type: "chosen", scan: A, choice: { isTotalRight: true } });
    expect(sends(said)?.body).toMatchObject({ mark: "mark-c", isTotalRight: true });
    const other = offered(stood(pick(lines(said, { type: "another" }), D)), { mark: "mark-d", needs });
    expect(front(other).total?.isRight).toBe(false);
    expect(sends(other)).toBeNull();
    // Asked for again, it may be about another total.
    const again = after(said, { type: "pile-asked", n: 9 });
    const changed = offered(read(again, { [A]: UNREAD }), {
      mark: "mark-e",
      needs: { ...needs, why: "Is it €15.00?" },
    });
    expect(front(changed).total?.isRight).toBe(false);
  });

  it("of money in asks the admin to look at the receipt before it can be filed", () => {
    const why = "This bank line is money in. Look at the receipt.";
    const picked = pick(found(start(UNREAD), "flor", { lines: [plain(C)], says: null }), C);
    const asks = stood(offered(picked, { mark: "mark-in", needs: { field: "money-in", why } }));
    const waits = "Look at the receipt first: This bank line is money in.";
    expect(front(asks)).toMatchObject({
      total: { says: why, label: "I looked: it's for money in", isRight: false },
      file: { inert: true, waits },
      said: waits,
    });
    expect(sends(asks)).toBeNull();
    const looked = after(asks, { type: "chosen", scan: A, choice: { isTotalRight: true } });
    expect(sends(looked)?.body).toMatchObject({ mark: "mark-in", isTotalRight: true });
  });

  it("whose date is in another month than its tab asks for a look before it can be filed (#683)", () => {
    const why = "This bank line is in October 2026, but its date is 05.09.2026.";
    const picked = pick(found(start(UNREAD), "flor", { lines: [plain(C)], says: null }), C);
    const asks = stood(offered(picked, { mark: "mark-month", needs: { field: "month", why } }));
    const waits = "Look at the bank line's date first.";
    expect(front(asks)).toMatchObject({
      total: { says: why, label: "I looked: this is right", isRight: false },
      file: { inert: true, waits },
      said: waits,
    });
    expect(sends(asks)).toBeNull();
    const looked = after(asks, { type: "chosen", scan: A, choice: { isTotalRight: true } });
    expect(sends(looked)?.body).toMatchObject({ mark: "mark-month", isTotalRight: true });
  });

  it("with an old N/A says before the click that the receipt replaces it, suggested or picked", () => {
    const replaces = "The receipt replaces the N/A.";
    const suggested = start(scan(A, { bank: { says: null, lines: [bankLine(A, { file: { ...OFFER, replaces } })] } }));
    const picked = pick(found(start(UNREAD), "flor", { lines: [plain(C)], says: null }), C);
    for (const state of [suggested, stood(offered(picked, { replaces }))])
      expect(front(state)).toMatchObject({ notes: [replaces], file: { inert: false } });
    expect(front(start(scan(A))).notes).toEqual([]);
  });

  it("that is suggested and can't be filed on says why, without being picked (#683)", () => {
    const whyNot = "Ask support to correct the date.";
    const detail = scan(A, { bank: { says: null, lines: [bankLine(A, { file: null, whyNot })] } });
    expect(front(start(detail))).toMatchObject({
      file: null,
      notes: [whyNot, "Pick another line, or click Leave for Later."],
    });
  });

  it("needs a reason when the amounts differ, and says both", () => {
    const picked = stood(pick(found(start(SURE), "flor", { lines: [plain(C, { amount: "€16.00" })], says: null }), C));
    const differs = { tipOffered: true };
    const state = offered(picked, { differs, needs: { field: "reason", why: "Choose why." } });
    expect(front(state)).toMatchObject({
      notes: ["The bank took €16.00, and the receipt says €13.40."],
      reason: { why: { tip: false, other: false }, text: null },
      file: { inert: true, waits: "Say why the amounts differ first." },
    });
    const tip = stood(after(state, { type: "chosen", scan: A, choice: { why: "tip" } }));
    expect(sends(tip)?.body).toMatchObject({ reason: { kind: "tip" } });
  });

  it("drops the reason that was for the line before", () => {
    const detail = scan(A, { bank: { says: null, lines: [withTip(A), possible(B)] } });
    const tipped = after(start(detail), { type: "chosen", scan: A, choice: { why: "tip" } });
    const back = stood(pick(pick(tipped, B), A));
    expect(front(back).reason).toEqual({ why: { tip: false, other: false }, text: null });
  });

  it("that it can't be filed on says why, with the choice there again", () => {
    const refused = offered(pick(found(start(UNREAD), "flor", { lines: [plain(C)], says: null }), C), null);
    expect(front(refused)).toMatchObject({
      lines: [{ vendor: C }],
      file: null,
      another: null,
      choose: { found: [{ canPick: true }] },
    });
    expect(front(refused).notes.slice(-2)).toEqual([WHY, "Pick another line, or click Leave for Later."]);
  });

  it("whose offer didn't come says so, and picking it again asks again", () => {
    const picked = pick(found(start(UNREAD), "flor", { lines: [plain(C)], says: null }), C);
    const failed = lines(
      picked,
      { type: "offer-asked", n: 50 },
      { type: "offer-failed", n: 50, message: "Google can't be reached." },
    );
    expect(front(failed)).toMatchObject({ unoffered: "Google can't be reached.", file: null, pickedLine: idOf(C) });
    expect(linesToAsk(failed)?.offer).toBeNull();
    expect(linesToAsk(pick(failed, C))?.offer).toMatchObject({ key: `key ${C}` });
  });
});

describe("filing on a picked line", () => {
  const ready = (...more: string[]) =>
    offered(stood(pick(found(start(UNREAD, ...more), "flor", { lines: [plain(C)], says: null }), C)), { mark: "m1" });
  const press = (state: ReceiptsState) =>
    after(state, { type: "joined", n: 1, saves: sends(state)!, runIsGoing: false, undoing: false });

  it("shows the next receipt while it saves, and is told by the picked line's name", () => {
    const saving = press(ready(B));
    expect(front(saving).scan).toBe(B);
    const filed = after(saving, { type: "answered", n: 1, answer: { is: "filed", change: "c1" } });
    expect(receiptsView(filed, FREE).last).toMatchObject({ is: "Filed", name: `${C}, 05.10.2026, €13.40` });
    // Back by an undo, it is another one to look at.
    expect(filed.lines[A]).toBeUndefined();
  });

  it("that something changed for asks for the receipt and the offer again, with the line still picked", () => {
    const refused = after(press(ready()), { type: "answered", n: 1, answer: { is: "refused", says: "It changed." } });
    expect(front(refused)).toMatchObject({ back: { says: "This wasn't filed: It changed." }, lines: [{ vendor: C }] });
    expect(sends(refused)).toBeNull();
    // The receipt first: it may have the offer itself by now.
    expect(linesToAsk(refused)).toBeNull();
    const again = read(refused, { [A]: UNREAD });
    expect(sends(again)).toBeNull();
    expect(front(again).file).toMatchObject({ inert: true, waits: "Checking this bank line..." });
    expect(linesToAsk(again)?.offer).toMatchObject({ key: `key ${C}` });
    expect(sends(stood(offered(again, { mark: "m2" })))?.body.mark).toBe("m2");
  });

  describe("that didn't work", () => {
    const answered = (answer: FileAnswer) => {
      const state = after(press(ready()), { type: "answered", n: 1, answer });
      return found(state, "example", { lines: [plain(B), plain(C)], says: null });
    };
    const REFUSED = { is: "refused", says: WHY } as const;

    it("is told no more once another line is picked, since it was about the one before", () => {
      const refused = answered(REFUSED);
      expect(front(refused).back?.says).toBe(`This wasn't filed: ${WHY}`);
      const picked = pick(refused, B);
      expect(front(picked)).toMatchObject({ scan: A, back: null, lines: [{ vendor: B }] });
      expect(receiptsStatus(picked)).toBeNull();
      expect(receiptsView(picked, FREE).title).toBe("1 receipt to go");
    });

    it("is still told when the same line is picked again, such as by Try Again", () => {
      expect(front(pick(answered(REFUSED), C)).back?.says).toBe(`This wasn't filed: ${WHY}`);
    });

    it("is still told while it isn't known whether it was filed, or when half of it is done", () => {
      expect(front(pick(answered({ is: "unheard" }), B)).back?.says).toMatch(/^No answer came/);
      const half = { says: "It stopped.", rest: ["The receipt is on the bank line."] };
      expect(front(pick(answered({ is: "half", ...half }), B)).back).toEqual(half);
    });
  });

  it("asks for the offer again when another receipt was filed meanwhile", () => {
    const saving = press(start(scan(A), B));
    const ofB = (action: LineAction) => ({ type: "lines" as const, scan: B, action });
    const searched = after(
      saving,
      ofB({ type: "typed", text: "flor" }),
      ofB({ type: "searching", n: 60, q: "flor" }),
      ofB({ type: "found", n: 60, found: { lines: [plain(C)], says: null } }),
      ofB({ type: "picked", line: idOf(C) }),
      ofB({ type: "offer-asked", n: 61 }),
      ofB({ type: "offered", n: 61, answer: { offer: OFFER, why: null } }),
    );
    expect(linesToAsk(searched)?.offer).toBeNull();
    const filed = after(searched, { type: "answered", n: 1, answer: { is: "filed", change: "c1" } });
    expect(linesToAsk(filed)?.offer).toMatchObject({ key: `key ${C}` });
    expect(sends(stood(filed))).toBeNull();
  });

  it("left for later is there again with the line that was picked", () => {
    const left = after(ready(), { type: "later", scan: A }, { type: "take-up-later" });
    expect(front(left).lines).toMatchObject([{ vendor: C }]);
  });
});

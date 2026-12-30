// Filing a receipt on the Cash tab: the card's fields, the preview of what filing it would do, and which Cash line. A part of
// the Receipts screen's view model (receipts-view.ts), one for each receipt. Pure.
//
// - The fields hold the reading's own values until the admin types others.
// - A preview is of the values it was asked with. While the card holds any others, it is asked again and nothing can be filed.

import type { CashField, CashPlaces, CashPreview, FileCashBody, PreviewCashBody, ScanDetail } from "../api";
import {
  type ChoiceFieldView,
  choiceFieldView,
  decided,
  type Field,
  type FieldAction,
  type FieldState,
  fieldAtRest,
  fieldReducer,
} from "./choice-field";

/** The preview is asked once the typing has stopped for this long. */
const TYPED_MS = 500;

export const CASH_WORDS = {
  file: "File on Cash Tab",
  toCash: "It Was Paid in Cash",
  toCashSays: "It goes on the Cash tab",
  toBank: "Choose a Bank Line",
  goesThere: "This one goes on the Cash tab.",
  tryAgain: "Try Again",
  category: "Category",
  byRule: "From your vendor rules.",
  onLine: "Only the line's receipt is filled in. Its Category and Details stay as they are.",
  fillIn: "Fill in the vendor, the total and the date first.",
  pickCategory: "Choose a Category from the list, or leave it empty.",
  checking: "Checking the Cash tab...",
  pickLine: "Choose the Cash line first.",
  lineTaken: "A receipt that is still being saved goes on this Cash line.",
  ready: "This is ready. Click File on Cash Tab to file the receipt.",
} as const;

const TEXTS = [
  { id: "vendor", label: "Vendor", hint: null },
  { id: "total", label: "Total", hint: null },
  { id: "date", label: "Date", hint: null },
  { id: "whatFor", label: "What For", hint: "Optional. Shown after CASH PAYMENT on the Cash tab." },
] as const;
export type CashText = (typeof TEXTS)[number]["id"];

export interface CashForm {
  /** Whether the card stands in the place of the bank lines; null while its reading decides. */
  isOpen: boolean | null;
  /** What the admin typed. The rest is the reading's. */
  typed: Partial<Record<CashText, string>>;
  /** The Category the admin chose, "" for none; null until they did, and the vendor rules' then holds. */
  category: string | null;
  /** What the admin is doing in its field. */
  field: FieldState;
  /** The newest request, and the values it was made with; null when it has to be asked. */
  asked: { n: number; key: string } | null;
  /** The newest answer, and the values it is of. It stays until the next one is here. */
  shown: { key: string; preview: CashPreview } | null;
  failure: string | null;
  /** With `failure`: the problem to report. */
  problemId?: string;
  /** A click filed half of it, and that wasn't undone here: the next one does the rest. */
  isHalf: boolean;
  /** The Cash line that was chosen among several, by its place. */
  place: number | null;
}

export const NO_CASH: CashForm = {
  isOpen: null,
  typed: {},
  category: null,
  field: fieldAtRest,
  asked: null,
  shown: null,
  failure: null,
  isHalf: false,
  place: null,
};

export type CashAction =
  /** The card in the place of the bank lines, or back to them. */
  | { type: "open"; isOpen: boolean }
  | { type: "typed"; field: CashText; text: string }
  | { type: "category"; does: FieldAction }
  | { type: "picked"; place: number }
  | { type: "asked"; n: number; key: string }
  | { type: "previewed"; n: number; preview: CashPreview }
  | { type: "failed"; n: number; message: string; problemId?: string }
  | { type: "again" };

export function cashReducer(form: CashForm, action: CashAction): CashForm {
  switch (action.type) {
    case "open":
      return { ...form, isOpen: action.isOpen };
    case "typed":
      return { ...form, typed: { ...form.typed, [action.field]: action.text } };
    case "category": {
      const was = fieldOf(form);
      const { value, ...field } = fieldReducer(was, ruleOf(form).categories, action.does);
      // Passing through the field, or opening its list, chooses nothing.
      const isChosen = was.typed === null ? value !== was.value : field.typed === null && action.does.do !== "put-back";
      return { ...form, field, category: isChosen ? value : form.category };
    }
    case "picked":
      return { ...form, place: action.place };
    case "asked":
      return { ...form, asked: { n: action.n, key: action.key }, failure: null };
    case "previewed": {
      if (form.asked?.n !== action.n) return form;
      const { preview } = action;
      const labels = (of: CashPreview | undefined) =>
        JSON.stringify([of?.plan?.asks, of?.plan?.places.map((p) => p.label)]);
      const isAsBefore = labels(form.shown?.preview) === labels(preview);
      return { ...form, shown: { key: form.asked.key, preview }, place: isAsBefore ? form.place : null };
    }
    case "failed":
      if (form.asked?.n !== action.n) return form;
      return { ...form, failure: action.message, problemId: action.problemId };
    case "again":
      return staleCash(form);
  }
}

/** The Cash tab may be otherwise by now: what was shown stays on screen, and is asked for again. */
export const staleCash = (form: CashForm): CashForm => ({ ...form, asked: null, failure: null });

/** The Categories to choose from, and the one the vendor rules gave when they were last asked. */
function ruleOf({ shown }: CashForm): { category: string; categories: { value: string; label: string }[] } {
  const isTheRules = shown !== null && (JSON.parse(shown.key) as PreviewCashBody).category === null;
  return {
    category: isTheRules ? shown.preview.category : "",
    categories: (shown?.preview.categories ?? []).map((name) => ({ value: name, label: name })),
  };
}

/** The Category's field, which holds what was chosen or else the rules'. */
const fieldOf = (form: CashForm): Field => ({ value: form.category ?? ruleOf(form).category, ...form.field });

function textOf({ typed }: CashForm, { fields }: ScanDetail, id: CashText): string {
  return typed[id] ?? (id === "whatFor" ? "" : (fields?.[id] ?? ""));
}

/** What the card holds now, as the preview takes it, or why it can't be previewed. */
function heldBy(form: CashForm, detail: ScanDetail): { key: string } | { waits: string } {
  const text = (id: CashText) => textOf(form, detail, id).trim();
  const [vendor, total, date, whatFor] = [text("vendor"), text("total"), text("date"), text("whatFor")];
  const isTyping = form.field.typed !== null;
  const category = isTyping ? decided(fieldOf(form), ruleOf(form).categories) : form.category;
  if (isTyping && category === null) return { waits: CASH_WORDS.pickCategory };
  return { key: JSON.stringify({ vendor, total, date, whatFor, category } satisfies PreviewCashBody) };
}

/** Whether a field that a filing needs is empty. It is previewed all the same: the Categories to choose from come with it. */
const isUnfilled = (form: CashForm, detail: ScanDetail): boolean =>
  (["vendor", "total", "date"] as const).some((id) => textOf(form, detail, id).trim() === "");

/** What the preview has to be asked with now, and after how long: at once when nothing was typed. */
export function cashToAsk(form: CashForm, detail: ScanDetail): { key: string; afterMs: number } | null {
  const held = heldBy(form, detail);
  if ("waits" in held || form.asked?.key === held.key) return null;
  const isUntouched = Object.keys(form.typed).length === 0 && form.category === null && form.field.typed === null;
  return { key: held.key, afterMs: isUntouched ? 0 : TYPED_MS };
}

/** The preview on screen, when it is of what the card holds now and nothing has changed since. */
function presentOf(form: CashForm, detail: ScanDetail): CashPreview | null {
  const { asked, shown } = form;
  const held = heldBy(form, detail);
  if (shown === null || "waits" in held) return null;
  return shown.key === held.key && asked?.key === held.key ? shown.preview : null;
}

/** Stands for the plan that a click would file by; null when there is none. */
export const cashMark = (form: CashForm, detail: ScanDetail): string | null =>
  presentOf(form, detail)?.plan?.mark ?? null;

/** The place it goes on: the only one when that is sure, or the one that was chosen. */
function placeIn(form: CashForm, { asks, places }: CashPlaces): number | null {
  return asks === null && places.length === 1 ? 0 : form.place;
}

/** What File on Cash Tab sends, or why it can't be clicked now. What stands on the card already isn't said again. */
export function cashPress(
  form: CashForm,
  detail: ScanDetail,
): { name: string; body: FileCashBody } | { waits: string | null } {
  if (isUnfilled(form, detail)) return { waits: CASH_WORDS.fillIn };
  const held = heldBy(form, detail);
  if ("waits" in held) return held;
  const present = presentOf(form, detail);
  if (present === null) return { waits: form.failure === null ? CASH_WORDS.checking : null };
  if (present.plan === null) return { waits: null };
  const { mark, places } = present.plan;
  const place = placeIn(form, present.plan);
  return place === null ? { waits: CASH_WORDS.pickLine } : { name: places[place]!.name, body: { mark, place } };
}

export interface CashView {
  texts: { id: CashText; label: string; hint: string | null; text: string; refusal: string | null }[];
  category: { field: ChoiceFieldView; says: string | null; refusal: string | null };
  /** The question that the choice answers; null when nothing is asked. */
  asks: string | null;
  /** With it: the Cash lines to choose from. */
  places: { label: string; isOn: boolean }[] | null;
  /** Where it goes: "Files to: Cash, Example Kiosk, 12.10.2026, €8.88." */
  says: string | null;
  note: string | null;
  facts: { term: string; texts: string[] }[];
  /** Why it can't be filed as it is. */
  why: string | null;
  /** The preview didn't come. */
  failure: string | null;
  /** With `failure`: the problem to report. */
  problemId?: string;
  /** False while what shows is of values the card doesn't hold any more. */
  isPresent: boolean;
}

export function cashView(form: CashForm, detail: ScanDetail): CashView {
  const present = presentOf(form, detail);
  const errors: Partial<Record<CashField, string>> = present?.errors ?? {};
  const { categories } = ruleOf(form);
  const field = fieldOf(form);
  const isTheRules = form.category === null && field.typed === null && field.value !== "";
  const plan = (present ?? form.shown?.preview)?.plan ?? null;
  const places = plan?.places ?? [];
  const at = plan && placeIn(form, plan);
  const place = at === null ? undefined : places[at];
  const texts = TEXTS.map(({ id, label, hint }) => {
    const text = textOf(form, detail, id);
    // An empty one isn't wrong yet: under the buttons it says what to fill in.
    const refusal = id === "whatFor" || text.trim() === "" ? null : (errors[id] ?? null);
    return { id, label, hint, text, refusal };
  });
  const list = choiceFieldView(field, categories, CASH_WORDS.category);
  return {
    texts,
    category: {
      // Until the first preview is here there is no list, and nothing to say of what isn't on it.
      field: categories.length === 0 ? { ...list, none: null } : list,
      says: isTheRules ? CASH_WORDS.byRule : null,
      refusal: errors.category ?? null,
    },
    asks: plan?.asks ?? null,
    places: plan?.asks ? places.map(({ label }, i) => ({ label, isOn: i === at })) : null,
    says: place?.says ?? null,
    note: place && place.details === null ? CASH_WORDS.onLine : null,
    facts:
      plan === null || place === undefined
        ? []
        : [
            ...(place.details === null ? [] : [{ term: "Details", texts: [place.details] }]),
            { term: "File Goes To", texts: [plan.filesTo.folder, plan.filesTo.name] },
          ],
    why: present?.why ?? null,
    failure: form.failure,
    problemId: form.failure === null ? undefined : form.problemId,
    isPresent: present !== null,
  };
}

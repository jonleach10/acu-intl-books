// A screen drawn by itself, without the app's shell: a run panel that shows nothing, links that go nowhere, items and bank
// lines nobody clicks, and for the Runs screen a lock that is free and no undo going.

import { itemPanel, noItems } from "../../src/app/web/item-panel";
import { lineForm, noLines } from "../../src/app/web/line-form";
import { noOffer, offerView } from "../../src/app/web/offer-view";
import { initialPanel, panelReducer, panelView } from "../../src/app/web/run-panel";
import type { FormClicks } from "../../src/app/web/form-view";
import type { FinishedYears } from "../../src/app/web/useFinishedYears";
import type { ItemClicks } from "../../src/app/web/useItemClicks";
import type { LineClicks } from "../../src/app/web/useLineForm";
import type { RunsForUndo } from "../../src/app/web/useRunHistory";

const nothing = () => {};
const NO_LINKS = { onReport: nothing, onMet: nothing };
const NO_CLICKS: ItemClicks = {
  links: NO_LINKS,
  panel: (place) => itemPanel(noItems, place, { held: null, page: null }),
  tabs: (tabs) => [...tabs],
  beside: () => [],
  asRead: (view) => view,
  apart: () => [],
  reopened: null,
  read: nothing,
  openStep: nothing,
  type: nothing,
  cancel: nothing,
  label: nothing,
  confirm: nothing,
  putAway: nothing,
  pageShown: nothing,
};
const NO_LINES: LineClicks = {
  links: NO_LINKS,
  months: null,
  form: (key) => lineForm(noLines, key, { held: null }),
  asRead: (view) => view,
  apart: () => [],
  read: nothing,
  readBeside: nothing,
  field: nothing,
  tag: nothing,
  useRules: nothing,
  cancel: nothing,
  save: nothing,
  canSet: () => ({ inert: true, why: null }),
  set: nothing,
  undo: nothing,
  cancelUndo: nothing,
  closed: nothing,
  putAway: nothing,
  pageShown: nothing,
  offers: {
    find: nothing,
    show: nothing,
    view: (key) => offerView(noOffer, key, { held: null, stands: true }),
    apart: () => [],
    putAway: nothing,
    type: nothing,
    side: nothing,
    fold: nothing,
    looks: () => null,
    look: nothing,
    lookAgain: nothing,
    take: nothing,
    skip: nothing,
    stop: nothing,
    readAgain: nothing,
    undo: nothing,
    cancelUndo: nothing,
  },
};

const NO_FORMS: FormClicks = {
  links: NO_LINKS,
  line: () => null,
  apart: () => [],
  choose: nothing,
  readAgain: nothing,
  type: nothing,
  pickPaidBy: nothing,
  sayPayment: nothing,
  preview: nothing,
  approve: nothing,
  undo: nothing,
  cancelUndo: nothing,
  cancel: nothing,
  closed: nothing,
  putAway: nothing,
  pageShown: nothing,
  leave: (then) => then(),
  question: null,
  isTicked: () => false,
  tick: nothing,
  bar: () => null,
  makeForms: nothing,
  cards: () => null,
  readCardsAgain: nothing,
  copy: nothing,
  approveAll: nothing,
  closeCards: nothing,
};

export const MONTHS_ALONE = {
  run: panelView(initialPanel),
  clicks: NO_CLICKS,
  lines: NO_LINES,
  forms: NO_FORMS,
  years: { reads: {}, open: [], press: nothing, ask: nothing, readAgain: nothing } satisfies FinishedYears,
  held: null,
  onGo: nothing,
  links: NO_LINKS,
};

export const RUNS_ALONE: RunsForUndo = {
  undo: panelView(panelReducer(initialPanel, { type: "lock", lock: { state: "free" } }), { of: "undo" }),
  followUndo: nothing,
  stop: nothing,
  refresh: async () => {},
};

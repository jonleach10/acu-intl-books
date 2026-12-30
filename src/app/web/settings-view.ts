// The Settings page, as a pure view model: the headings and which settings each holds, a reducer the screen feeds with
// what the server says, and `settingsPageView`, which says what to draw. The values and the sentences that say what to fix
// are the server's; the page's own words are here. No DOM types here, so the tests run it on Node.
//
// Every answer carries the number of the read it belongs to, so a slow one never replaces a newer one.

import type { SettingsUnread, SettingsView, SettingValue } from "../api";

/** The words the page always shows. */
export const SETTINGS_WORDS = {
  title: "Settings",
  lede: "What the app reads from the Settings tab of the tool spreadsheet. To change a setting, edit it there, then click Read Again.",
  readAgain: "Read Again",
  toFix: "Needs Fixing",
  open: "Open",
} as const;

const LOADING = "Loading settings...";
const NOT_SET = "Not set";
const NEEDS_FIXING = "Needs fixing";

/**
 * The page's headings, in order, and the settings under each by the name the Settings tab gives them. They show in the
 * order set-up writes the tab, whatever their order here. tests/app-settings-view.test.ts fails on a setting with no heading.
 */
export const SETTING_SECTIONS = [
  {
    heading: "Program",
    settings: ["Program name", "Legal name", "Bank format", "Currency", "Money format", "Date format"],
  },
  {
    heading: "Folders and Email",
    settings: [
      "Shared drive",
      "Year folder",
      "Month folder",
      "Receipts inbox",
      "Duplicates folder",
      "Personal cards folder",
      "Bank statements folder",
      "Test folder",
      "Email label",
    ],
  },
  {
    heading: "Matching",
    settings: [
      "Receipt window (days after)",
      "Invoice window (days before)",
      "Invoice window (days after)",
      "Amazon match window (days)",
      "Personal cards",
      "Cash withdrawal category",
      "Other credits category",
    ],
  },
  {
    heading: "Waiting",
    settings: ["Wait for a receipt (days)", "Wait for the bank (days)", "Wait for Claude (days)", "Item labels"],
  },
  { heading: "Forms", settings: ["Missing Receipt Form limit", "Signer", "Attendee terms", "Blank form"] },
  { heading: "Amazon", settings: ["Amazon store", "Amazon vendor name", "Amazon category"] },
  { heading: "Support", settings: ["Support name", "Support email"] },
] as const satisfies readonly { heading: string; settings: readonly string[] }[];

export type SettingHeading = (typeof SETTING_SECTIONS)[number]["heading"];

export interface SettingsState {
  /** The newest read, by number. */
  read: number;
  /** That read isn't answered yet. */
  reading: boolean;
  /** `version` is null when the app itself didn't answer. */
  answer:
    | { state: "none" }
    | { state: "shown"; view: SettingsView }
    | { state: "failed"; message: string; problemId: string | null; version: string | null };
}

export const initialSettings: SettingsState = { read: 0, reading: true, answer: { state: "none" } };

export type SettingsAction =
  /** GET /api/settings was asked: the page opened, or Read Again. */
  | { type: "read-sent"; read: number }
  | { type: "read-shown"; read: number; view: SettingsView }
  | { type: "read-failed"; read: number; refused: Pick<SettingsUnread, "error" | "problemId"> & { version?: string } };

export function settingsReducer(state: SettingsState, action: SettingsAction): SettingsState {
  // What is on screen stays until the new answer comes.
  if (action.type === "read-sent") return { ...state, read: action.read, reading: true };
  if (action.read !== state.read) return state;
  if (action.type === "read-shown") return { ...state, reading: false, answer: { state: "shown", view: action.view } };
  const { error: message, problemId = null, version = null } = action.refused;
  return { ...state, reading: false, answer: { state: "failed", message, problemId, version } };
}

/** One setting on the page. `look` tells a value from the page's own word where a value would stand. */
export interface SettingRow {
  name: string;
  value: { text: string; look: "words" | "figure" | "blank" | "wrong" } | { link: string };
}

export interface SettingsPageView {
  /** "Version 0.1.0 · Works on the test copy"; null until the server says. */
  app: string | null;
  loading: string | null;
  /** What went wrong, first on the page: the settings to fix under their heading, or one sentence. */
  notice: { heading: string | null; sentences: readonly string[] } | null;
  /** The stuck panel under the notice. `retry`: Read Again may help by itself, with nothing fixed first. */
  stuck: { problemId: string | null; said: string | null; retry: boolean };
  /** Each heading's settings, in the order set-up writes the tab; null when none could be read. */
  settings: Readonly<Record<SettingHeading, SettingRow[]>> | null;
}

const NOTHING_STUCK: SettingsPageView["stuck"] = { problemId: null, said: null, retry: false };

export function settingsPageView({ answer, reading }: SettingsState): SettingsPageView {
  const loading = reading ? LOADING : null;
  switch (answer.state) {
    case "none":
      return { app: null, loading, notice: null, stuck: NOTHING_STUCK, settings: null };
    case "failed": {
      const { message, problemId, version } = answer;
      return {
        app: version === null ? null : appWords(version, null),
        loading,
        notice: { heading: null, sentences: [message] },
        stuck: { problemId, said: message, retry: true },
        settings: null,
      };
    }
    case "shown": {
      const { version, sheet, toFix, problem, settings } = answer.view;
      const fixing = toFix.length > 0;
      return {
        app: appWords(version, sheet),
        loading,
        notice: fixing
          ? { heading: SETTINGS_WORDS.toFix, sentences: toFix }
          : problem && { heading: null, sentences: [problem.message] },
        stuck: problem ? { problemId: problem.problemId, said: problem.message, retry: !fixing } : NOTHING_STUCK,
        settings: byHeading(settings),
      };
    }
  }
}

function appWords(version: string, sheet: SettingsView["sheet"]): string {
  return [`Version ${version}`, ...(sheet === null ? [] : [`Works on the ${sheet}`])].join(" · ");
}

function byHeading(settings: SettingsView["settings"]): Record<SettingHeading, SettingRow[]> {
  const rows = SETTING_SECTIONS.map(({ heading, settings: names }) => [
    heading,
    settings
      .filter(({ name }) => (names as readonly string[]).includes(name))
      .map(({ name, value }) => ({ name, value: shownValue(value) })),
  ]);
  return Object.fromEntries(rows) as Record<SettingHeading, SettingRow[]>;
}

function shownValue(value: SettingValue): SettingRow["value"] {
  switch (value.kind) {
    case "text":
      return { text: value.text, look: value.figure ? "figure" : "words" };
    case "link":
      return { link: value.url };
    case "not-set":
      return { text: NOT_SET, look: "blank" };
    case "needs-fixing":
      return { text: NEEDS_FIXING, look: "wrong" };
  }
}

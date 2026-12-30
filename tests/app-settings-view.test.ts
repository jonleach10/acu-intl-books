// The Settings page's view model: that every setting has one heading, and what the page says for each answer of the
// server. Made-up data only.

import { describe, expect, it } from "vitest";
import type { SettingsView } from "../src/app/api";
import {
  initialSettings,
  SETTING_SECTIONS,
  type SettingsAction,
  settingsPageView,
  settingsReducer,
} from "../src/app/web/settings-view";
import { SETTINGS } from "../src/shared/settings";

const names = SETTING_SECTIONS.flatMap((s): readonly string[] => s.settings);

const VIEW: SettingsView = {
  version: "0.1.0",
  sheet: "test copy",
  // Every setting, in the order set-up writes the tab.
  settings: SETTINGS.map(({ name }) => ({ name, value: { kind: "text", text: `Demo ${name}`, figure: false } })),
  toFix: [],
  problem: null,
};
const withValue = (name: string, value: SettingsView["settings"][number]["value"]): SettingsView => ({
  ...VIEW,
  settings: VIEW.settings.map((s) => (s.name === name ? { name, value } : s)),
});
const after = (...actions: SettingsAction[]) => settingsPageView(actions.reduce(settingsReducer, initialSettings));
const SENT: SettingsAction = { type: "read-sent", read: 1 };
const shown = (view: SettingsView) => after(SENT, { type: "read-shown", read: 1, view });

describe("the headings", () => {
  it("are the page's seven, in order", () => {
    expect(SETTING_SECTIONS.map((s) => s.heading)).toEqual([
      "Program",
      "Folders and Email",
      "Matching",
      "Waiting",
      "Forms",
      "Amazon",
      "Support",
    ]);
  });

  it("hold every setting in SETTINGS: a new one needs a heading in SETTING_SECTIONS", () => {
    expect(SETTINGS.map((s) => s.name).filter((name) => !names.includes(name))).toEqual([]);
  });

  it("name no setting that is gone, and none twice", () => {
    expect(names.filter((name) => !SETTINGS.some((s) => s.name === name))).toEqual([]);
    expect(new Set(names).size).toBe(names.length);
  });

  it("each show their settings in the order set-up writes the tab, and all of them show", () => {
    const { settings } = shown(VIEW);
    const order = SETTINGS.map((s) => s.name);
    for (const { heading, settings: under } of SETTING_SECTIONS)
      expect(settings![heading].map((r) => r.name)).toEqual(
        order.filter((name) => (under as readonly string[]).includes(name)),
      );
    expect(
      Object.values(settings!)
        .flat()
        .map((r) => r.name)
        .sort(),
    ).toEqual([...order].sort());
  });
});

describe("a setting's value", () => {
  it.each<[string, SettingsView["settings"][number]["value"], unknown]>([
    ["words", { kind: "text", text: "Demo", figure: false }, { text: "Demo", look: "words" }],
    ["a figure", { kind: "text", text: "7 days", figure: true }, { text: "7 days", look: "figure" }],
    ["a link", { kind: "link", url: "https://example.org/x" }, { link: "https://example.org/x" }],
    ["left blank", { kind: "not-set" }, { text: "Not set", look: "blank" }],
    ["one to fix", { kind: "needs-fixing" }, { text: "Needs fixing", look: "wrong" }],
  ])("%s", (_what, value, row) => {
    const { settings } = shown(withValue("Signer", value));
    expect(settings!.Forms.find((r) => r.name === "Signer")).toEqual({ name: "Signer", value: row });
  });
});

describe("what the page says", () => {
  it("until the first answer: that it is loading, and nothing else", () => {
    expect(after(SENT)).toEqual({
      app: null,
      loading: "Loading settings...",
      notice: null,
      stuck: { problemId: null, said: null, retry: false },
      settings: null,
    });
  });

  it("when all is well: the version and the sheet, with no notice and no problem", () => {
    expect(shown(VIEW)).toMatchObject({
      app: "Version 0.1.0 · Works on the test copy",
      loading: null,
      notice: null,
      stuck: { problemId: null },
    });
    expect(shown({ ...VIEW, sheet: "finance sheet" }).app).toBe("Version 0.1.0 · Works on the finance sheet");
    expect(shown({ ...VIEW, sheet: null }).app).toBe("Version 0.1.0");
  });

  it("with settings to fix: each sentence under Needs Fixing, then the problem, and the settings stay", () => {
    const toFix = ["Row 27, Signer: Fill in its Value.", "Shared drive: Fix it."];
    const view = shown({ ...VIEW, toFix, problem: { message: "Runs can't start.", problemId: "p1" } });
    expect(view.notice).toEqual({ heading: "Needs Fixing", sentences: toFix });
    // Reading again fixes nothing by itself, so Report a Problem is what to do next.
    expect(view.stuck).toMatchObject({ problemId: "p1", retry: false });
    expect(view.settings).not.toBeNull();
  });

  it("when Google couldn't check the shared drive: its sentence, the problem, and the settings stay", () => {
    const problem = { message: "The app couldn't reach Google.", problemId: "p1" };
    const view = shown({ ...VIEW, problem });
    expect(view.notice).toEqual({ heading: null, sentences: [problem.message] });
    expect(view.stuck).toEqual({ problemId: "p1", said: problem.message, retry: true });
    expect(view.settings).not.toBeNull();
  });

  it("when no setting could be read: the sentence, the problem and the version, with no settings", () => {
    const refused = { error: "The app couldn't reach Google.", problemId: "p1", version: "0.1.0" };
    expect(after(SENT, { type: "read-failed", read: 1, refused })).toEqual({
      app: "Version 0.1.0",
      loading: null,
      notice: { heading: null, sentences: [refused.error] },
      stuck: { problemId: "p1", said: refused.error, retry: true },
      settings: null,
    });
  });

  it("when the app itself doesn't answer: the sentence alone", () => {
    const view = after(SENT, { type: "read-failed", read: 1, refused: { error: "ACU Int'l Books isn't running." } });
    expect([view.app, view.stuck.problemId]).toEqual([null, null]);
  });
});

describe("Read Again", () => {
  const again: SettingsAction = { type: "read-sent", read: 2 };
  const first: SettingsAction = { type: "read-shown", read: 1, view: VIEW };

  it("keeps the settings on screen until the new ones come", () => {
    const view = after(SENT, first, again);
    expect(view.loading).toBe("Loading settings...");
    expect(view.settings).not.toBeNull();
  });

  it("passes over an older answer that comes late", () => {
    const newer: SettingsAction = { type: "read-shown", read: 2, view: { ...VIEW, version: "0.2.0" } };
    expect(after(SENT, again, newer, first).app).toMatch(/^Version 0\.2\.0/);
    const refused = { error: "Too late." };
    expect(after(SENT, again, { type: "read-failed", read: 1, refused })).toMatchObject({
      notice: null,
      loading: "Loading settings...",
    });
  });
});

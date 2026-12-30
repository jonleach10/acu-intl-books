// The screens' side of the app's lifetime (#78, 78c), through its pure view model: the update notice and its Dismiss,
// Quit and its refusal, and the stopped page. The screen draws what lifetimeView says and decides nothing itself.
// Made-up versions and notes.

import { describe, expect, it } from "vitest";
import type { AboutView } from "../src/app/api";
import {
  ABOUT_EVERY_MS,
  initialLifetime,
  lifetimeReducer,
  lifetimeView,
  type LifetimeAction,
  type LifetimeState,
  STOPPED,
} from "../src/app/web/lifetime-view";

const after = (...actions: LifetimeAction[]): LifetimeState => actions.reduce(lifetimeReducer, initialLifetime);
const about = (view: Partial<AboutView>): LifetimeAction => ({
  type: "about",
  about: { version: "0.4.0", update: null, unreachable: false, ...view },
});

const UP: Partial<AboutView> = {
  update: {
    from: "0.2.0",
    to: "0.4.0",
    direction: "up",
    notes: [
      { version: "0.4.0", notes: ["Months read faster.", "Quit waits for a run to end."] },
      { version: "0.3.0", notes: ["The run panel names the step it is on."] },
    ],
  },
};

describe("the update notice", () => {
  it("shows nothing before the server answers, or when there was no update", () => {
    expect(lifetimeView(initialLifetime).notice).toBeNull();
    expect(lifetimeView(after(about({}))).notice).toBeNull();
  });

  it("says which version it updated to and what was fixed, release by release, newest first", () => {
    expect(lifetimeView(after(about(UP))).notice).toEqual({
      text: "Updated to 0.4.0. What was fixed:",
      releases: [
        { heading: "0.4.0", notes: ["Months read faster.", "Quit waits for a run to end."] },
        { heading: "0.3.0", notes: ["The run panel names the step it is on."] },
      ],
      dismiss: { label: "Dismiss", disabled: false },
    });
  });

  it("gives one release's notes with no heading", () => {
    const one = about({
      update: {
        from: "0.3.0",
        to: "0.4.0",
        direction: "up",
        notes: [{ version: "0.4.0", notes: ["Months read faster."] }],
      },
    });
    expect(lifetimeView(after(one)).notice?.releases).toEqual([{ heading: null, notes: ["Months read faster."] }]);
  });

  it("says only the version when the release has no notes to show", () => {
    const bare = about({ update: { from: "0.3.0", to: "0.4.0", direction: "up", notes: [] } });
    expect(lifetimeView(after(bare)).notice).toMatchObject({ text: "Updated to 0.4.0.", releases: [] });
  });

  it("says when support went back to an older version", () => {
    const back = about({ version: "0.3.0", update: { from: "0.4.0", to: "0.3.0", direction: "back", notes: [] } });
    expect(lifetimeView(after(back)).notice).toMatchObject({
      text: "ACU Int'l Books went back to version 0.3.0.",
      releases: [],
    });
  });

  it("says nothing when the update check failed, and still tells of an update that went in (#701)", () => {
    expect(lifetimeView(after(about({ unreachable: true }))).notice).toBeNull();
    const both = lifetimeView(after(about({ ...UP, unreachable: true }))).notice;
    expect(both).toEqual(lifetimeView(after(about(UP))).notice);
    expect(both?.text).toBe("Updated to 0.4.0. What was fixed:");
  });

  it("goes at Dismiss, at once, and stays gone when the next read says the same", () => {
    const dismissed = after(about(UP), { type: "dismiss-sent" });
    expect(lifetimeView(dismissed).notice).toBeNull();
    expect(lifetimeView(lifetimeReducer(dismissed, about(UP))).notice).toBeNull();
  });
});

describe("the line in Settings when updates don't come (#701)", () => {
  const line = (view: Partial<AboutView>) => lifetimeView(after(about(view))).updateFailed;
  const checks = (days: number): Partial<AboutView> => ({
    unreachable: true,
    failed: { what: "check", since: "12.12.2026", days },
  });

  it("shows once every check has failed for 14 days, not at 13, and says whom to call", () => {
    expect(line(checks(0))).toBeNull();
    expect(line(checks(13))).toBeNull();
    expect(line(checks(14))).toBe("The app hasn't been able to check for updates since 12.12.2026. Call support.");
  });

  it("shows at once when an update couldn't be installed, and says what to do", () => {
    expect(line({ unreachable: true, failed: { what: "install", to: "0.5.0" } })).toBe(
      "Version 0.5.0 couldn't be installed. Click Quit, then open the app again from the Dock: It tries again as it opens. If you still see this message, call support.",
    );
  });

  it("isn't there with no failure, nor when the launcher didn't say what failed", () => {
    expect(lifetimeView(initialLifetime).updateFailed).toBeNull();
    expect(line({})).toBeNull();
    expect(line(UP)).toBeNull();
    expect(line({ unreachable: true })).toBeNull();
  });

  it("puts nothing on the Months page", () => {
    expect(lifetimeView(after(about(checks(40)))).notice).toBeNull();
  });
});

describe("Quit", () => {
  it("is in the sidebar, ready", () => {
    expect(lifetimeView(initialLifetime).quit).toEqual({ label: "Quit", disabled: false });
    expect(lifetimeView(initialLifetime).problem).toBeNull();
  });

  it("waits for the server's answer", () => {
    expect(lifetimeView(after({ type: "quit-sent" })).quit.disabled).toBe(true);
  });

  it("shows the server's reason when it refuses, and Quit is ready again", () => {
    const words = "A run is going. Wait for it to finish, then quit.";
    const view = lifetimeView(after({ type: "quit-sent" }, { type: "quit-refused", message: words }));
    expect(view.problem).toBe(words);
    expect(view.quit.disabled).toBe(false);
    expect(view.stopped).toBeNull();
    expect(
      lifetimeView(after({ type: "quit-sent" }, { type: "quit-refused", message: words }, { type: "quit-sent" }))
        .problem,
    ).toBeNull();
  });

  it("gives the stopped page once the server has accepted it", () => {
    const view = lifetimeView(after({ type: "quit-sent" }, { type: "stopped" }));
    expect(view.stopped).toEqual(STOPPED);
    expect(STOPPED).toEqual({ title: "ACU Int'l Books has stopped.", text: "Open it from the Dock." });
  });
});

describe("the stopped page", () => {
  it("shows when the app stopped by itself: a read of About that gets no answer", () => {
    expect(lifetimeView(after(about(UP), { type: "stopped" })).stopped).toEqual(STOPPED);
  });

  it("stays once shown, whatever comes after", () => {
    const stopped = after({ type: "stopped" }, about(UP), { type: "quit-refused", message: "late" });
    expect(lifetimeView(stopped)).toMatchObject({ stopped: STOPPED, notice: null });
  });

  it("is checked for once a minute, which also keeps the app running while the tab is open", () => {
    expect(ABOUT_EVERY_MS).toBe(60_000);
  });
});

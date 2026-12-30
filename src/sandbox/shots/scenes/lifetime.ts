// The app's lifetime: the update notice after the launcher updated the app, no notice when its update check
// failed, the line in Settings when updates don't come, Quit refused while a run is going, and the stopped page after Quit.

import { QUIT_WHILE_RUNNING } from "../../../app/server/lifetime";
import { STOPPED } from "../../../app/web/lifetime-view";
import { VERSION } from "../../../shared/version";
import type { Viewport } from "../browser";
import type { Scene, SceneStep } from "../scenes";
import { MAC, MONTHS_READ, NARROW, open, press, see, shot, STACKED } from "./steps";

const UPDATED = `Updated to ${VERSION}. What was fixed:`;

const goTo = (page: "Settings" | "Report a Problem"): SceneStep => ({ do: "click", role: "link", name: page });

/** Every check has failed for more than two weeks: one line in Settings, and what failed in a problem report. */
const checksFail = (name: string, viewport: Viewport): Scene => ({
  name,
  setup: "update-checks-fail",
  viewport,
  steps: [
    open,
    see(MONTHS_READ),
    goTo("Settings"),
    see("The app hasn't been able to check for updates since 12.10.2026. Call support."),
    see("support@example.org"),
    shot(name),
    goTo("Report a Problem"),
    { do: "fill", role: "textbox", name: "In Your Words", text: "Settings says to call support." },
    press("Show the Report"),
    see("no answer (curl 6), failing since 12.10.2026"),
    shot(`${name}-report`),
  ],
});

const notInstalled = (name: string, viewport: Viewport): Scene => ({
  name,
  setup: "update-not-installed",
  viewport,
  steps: [
    open,
    see(MONTHS_READ),
    goTo("Settings"),
    see("Version 9.9.9 couldn't be installed."),
    see("support@example.org"),
    shot(name),
  ],
});

export const LIFETIME_SCENES: Scene[] = [
  checksFail("update-checks-fail", MAC),
  checksFail("update-checks-fail-narrow", STACKED),
  notInstalled("update-not-installed", MAC),
  notInstalled("update-not-installed-narrow", STACKED),
  {
    // Two releases' notes since the version it updated from, each under its version, with Dismiss.
    name: "update-notice",
    setup: "updated",
    viewport: MAC,
    steps: [open, see(MONTHS_READ), see(UPDATED), shot("update-notice")],
  },
  {
    // The sidebar goes on top in a narrow window, with Quit at its end.
    name: "update-notice-narrow",
    setup: "updated",
    viewport: NARROW,
    steps: [open, see(MONTHS_READ), see(UPDATED), shot("update-notice-narrow")],
  },
  {
    // Months as always, with no notice. A step can't wait for what doesn't come: tests/shots-scenes.test.ts holds it to that.
    name: "update-unreachable",
    setup: "update-unreachable",
    viewport: MAC,
    steps: [open, see(MONTHS_READ), shot("update-unreachable")],
  },
  {
    // Quit is refused with the reason while the app's own run goes; once the run has finished, Quit stops the
    // app and the stopped page shows. The scene's server stays up: its Quit stops nothing.
    name: "quit",
    setup: "finished-demo",
    viewport: MAC,
    steps: [
      open,
      see(MONTHS_READ),
      { do: "hold", step: 1 },
      press("Start"),
      see("Step 1 of 2"),
      press("Quit"),
      see(QUIT_WHILE_RUNNING),
      shot("quit-while-running"),
      { do: "release" },
      see("Finished."),
      press("Quit"),
      see(STOPPED.title),
      shot("stopped"),
    ],
  },
];

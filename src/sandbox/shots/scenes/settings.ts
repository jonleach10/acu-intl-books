// The Settings page: the demo's settings, one to fix, long values, and Settings that can't be read.

import type { Viewport } from "../browser";
import type { Scene, SceneStep } from "../scenes";
import { MAC, MONTHS_READ, open, press, see, shot, STACKED } from "./steps";

const goToSettings: SceneStep = { do: "click", role: "link", name: "Settings" };

/** The settings, then the same after Read Again. */
const shown = (name: string, viewport: Viewport): Scene => ({
  name,
  setup: "finished-demo",
  viewport,
  steps: [
    open,
    see(MONTHS_READ),
    goToSettings,
    see("Works on the test copy"),
    see("support@example.org"),
    press("Read Again"),
    see("support@example.org"),
    shot(name),
  ],
});

const oneToFix = (name: string, viewport: Viewport): Scene => ({
  name,
  setup: "settings-need-fixing",
  viewport,
  steps: [
    open,
    see("Signer: Fill in its Value."),
    goToSettings,
    see("Needs Fixing"),
    see("Signer: Fill in its Value."),
    see("Settings need fixing: Signer."),
    shot(name),
  ],
});

const unread = (name: string, viewport: Viewport): Scene => ({
  name,
  setup: "offline",
  viewport,
  steps: [
    open,
    see("The app couldn't reach Google."),
    goToSettings,
    see("Version"),
    see("The app couldn't reach Google."),
    see("What Still Works"),
    shot(name),
  ],
});

const longValues = (name: string, viewport: Viewport): Scene => ({
  name,
  setup: "long-settings",
  viewport,
  steps: [open, see(MONTHS_READ), goToSettings, see("Muster Beispielgesellschaft"), shot(name)],
});

export const SETTINGS_SCENES: Scene[] = [
  shown("settings", MAC),
  shown("settings-narrow", STACKED),
  oneToFix("settings-to-fix", MAC),
  oneToFix("settings-to-fix-narrow", STACKED),
  unread("settings-unread", MAC),
  unread("settings-unread-narrow", STACKED),
  longValues("settings-long", MAC),
  longValues("settings-long-narrow", STACKED),
];

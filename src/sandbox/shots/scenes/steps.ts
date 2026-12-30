// What the scenes share (scenes.ts): the window sizes, the step builders and the text more than one feature's scenes
// wait for. Not a feature: it holds no scenes.

import type { Viewport } from "../browser";
import type { SceneStep } from "../scenes";

/** The admin uses the app on a Mac. */
export const MAC: Viewport = { width: 1280, height: 800 };
/** A narrow window: the sidebar goes on top (under 900 px), and the table still has its columns. */
export const NARROW: Viewport = { width: 760, height: 1000 };
/** Narrow enough for the stacked table (`table--stack`, under 700 px). */
export const STACKED: Viewport = { width: 680, height: 1200 };

export const open: SceneStep = { do: "open" };
export const see = (text: string): SceneStep => ({ do: "expectText", text });
export const press = (name: string): SceneStep => ({ do: "click", role: "button", name });
export const shot = (name: string): SceneStep => ({ do: "shot", name });

export const MONTHS_READ = "Each month's bank lines on the test copy";
export const YEAR = "2026 so far";
/** The demo's September: its cash record waits in the inbox, which the app doesn't read yet. */
export const CASH_NOTE = "Cash unaccounted: €76.60.";

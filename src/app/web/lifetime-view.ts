// The app's lifetime on the screens, as a pure view model: the update notice with Dismiss, Quit and its
// refusal, and the stopped page. useLifetime feeds it what the server says; lifetimeView says what to draw. No DOM
// types here, so the tests run it on Node.

import { APP_NAME } from "../../shared/app-name";
import type { AboutView } from "../api";

/** How often the screens read About: it shows the stopped page once the app has stopped by itself. */
export const ABOUT_EVERY_MS = 60_000;

/** The page that replaces the screens once the app has stopped (the words of access.ts's refusals). */
export const STOPPED = { title: `${APP_NAME} has stopped.`, text: "Open it from the Dock." } as const;

export interface LifetimeState {
  about: AboutView | null;
  /** Dismiss was clicked: the notice stays gone for this page. */
  dismissed: boolean;
  /** A Quit the server hasn't answered yet. */
  quitting: boolean;
  /** What the server said when it refused Quit. */
  problem: string | null;
  stopped: boolean;
}

export const initialLifetime: LifetimeState = {
  about: null,
  dismissed: false,
  quitting: false,
  problem: null,
  stopped: false,
};

export type LifetimeAction =
  /** GET /api/about answered. */
  | { type: "about"; about: AboutView }
  | { type: "dismiss-sent" }
  | { type: "quit-sent" }
  /** POST /api/quit answered 409, with the server's reason. */
  | { type: "quit-refused"; message: string }
  /** Quit was accepted, or the server no longer answers this page: it has stopped. */
  | { type: "stopped" };

export function lifetimeReducer(state: LifetimeState, action: LifetimeAction): LifetimeState {
  if (state.stopped) return state;
  switch (action.type) {
    case "about":
      return { ...state, about: action.about };
    case "dismiss-sent":
      return { ...state, dismissed: true };
    case "quit-sent":
      return { ...state, quitting: true, problem: null };
    case "quit-refused":
      return { ...state, quitting: false, problem: action.message };
    case "stopped":
      return { ...state, quitting: false, stopped: true };
  }
}

export interface UpdateNotice {
  text: string;
  /** Each release's notes, newest first. A heading names the release when there's more than one. */
  releases: { heading: string | null; notes: string[] }[];
  dismiss: { label: string; disabled: boolean };
}

export interface LifetimeView {
  /** Shown instead of the screens. */
  stopped: typeof STOPPED | null;
  notice: UpdateNotice | null;
  /** One line in Settings about updates that don't come, with what to do. */
  updateFailed: string | null;
  quit: { label: string; disabled: boolean };
  /** Why Quit was refused. */
  problem: string | null;
}

export function lifetimeView(state: LifetimeState): LifetimeView {
  return {
    stopped: state.stopped ? STOPPED : null,
    notice: state.stopped || state.dismissed ? null : notice(state.about),
    updateFailed: updateFailed(state.about),
    quit: { label: "Quit", disabled: state.quitting },
    problem: state.problem,
  };
}

/**
 * How long every check must have failed before Settings says so. A trip or a few days without internet ends by itself
 * and needs nobody; after two weeks the admin may be missing a fix, and only support can look.
 */
export const CHECKS_FAIL_DAYS = 14;

function updateFailed(about: AboutView | null): string | null {
  const failed = about?.failed;
  if (failed === undefined) return null;
  if (failed.what === "install")
    return `Version ${failed.to} couldn't be installed. Click Quit, then open the app again from the Dock: It tries again as it opens. If you still see this message, call support.`;
  if (failed.days < CHECKS_FAIL_DAYS) return null;
  return `The app hasn't been able to check for updates since ${failed.since}. Call support.`;
}

function notice(about: AboutView | null): UpdateNotice | null {
  const dismiss = { label: "Dismiss", disabled: false };
  if (about === null) return null;
  // A failed check (`about.unreachable`) says nothing here: the admin can do nothing about one, and a problem report has
  // it for support. Settings says when it lasts (updateFailed).
  const update = about.update;
  if (update === null) return null;
  if (update.direction === "back")
    return { text: `${APP_NAME} went back to version ${update.to}.`, releases: [], dismiss };
  const withNotes = update.notes.filter((r) => r.notes.length > 0);
  const releases = withNotes.map((r) => ({ heading: withNotes.length > 1 ? r.version : null, notes: r.notes }));
  return {
    text: releases.length > 0 ? `Updated to ${update.to}. What was fixed:` : `Updated to ${update.to}.`,
    releases,
    dismiss,
  };
}

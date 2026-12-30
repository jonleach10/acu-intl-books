// The Amazon banner, the signing-in note and the "Amazon Is Signed Out" dialog, as a pure
// view model like run-panel.ts: a reducer the screen feeds with what the server says (GET /api/amazon, the answers to
// the sign-in routes, a Start answered 428), and `amazonPanelView`, which says what to draw. The screen decides
// nothing itself. No DOM types here, so the tests run it on Node. The server words every Amazon state; only the
// dialog's own words are here.

import type { AmazonRefusal, AmazonView, RunKind } from "../api";

/** How often the screen reads the sign-in while the Amazon window is open. */
export const AMAZON_POLL_MS = 2_000;

/** Why Start waits while the Amazon window is open: the same words as the server's refusal. */
const FINISH_SIGNING_IN = "Finish signing in, in the Amazon window, or click Cancel.";

export interface AmazonPanelState {
  /** The sign-in as the server last gave it; null until the first answer. */
  view: AmazonView | null;
  /** A request the server hasn't answered yet. */
  sending: "sign-in" | "cancel" | "choice" | null;
  /**
   * What the server said when it refused a sign-in or a cancel, or that it didn't answer, and the problem it kept for
   * that, when it kept one.
   */
  problem: { message: string; problemId: string | null } | null;
  /** A Start answered 428: the run asked for, and the server's answer. */
  dialog: { kind: RunKind; refusal: AmazonRefusal } | null;
  /** The window was open with a run to start once signed in. */
  waitingRun: boolean;
  /** What became of that run when the window closed, once: started, or refused with the reason. */
  afterSignIn: { started: boolean; refused: string | null; problemId: string | null } | null;
}

export const initialAmazonPanel: AmazonPanelState = {
  view: null,
  sending: null,
  problem: null,
  dialog: null,
  waitingRun: false,
  afterSignIn: null,
};

export type AmazonPanelAction =
  /** GET /api/amazon, or a sign-in route's 202. */
  | { type: "view"; view: AmazonView }
  | { type: "sent"; what: "sign-in" | "cancel" | "choice" }
  /** A sign-in or cancel was refused, with the server's message, and its problem when it kept one. */
  | { type: "refused"; message: string; problemId?: string }
  /** POST /api/runs answered 428: Amazon is signed out. */
  | { type: "run-refused"; kind: RunKind; refusal: AmazonRefusal };

export function amazonPanelReducer(state: AmazonPanelState, action: AmazonPanelAction): AmazonPanelState {
  switch (action.type) {
    case "view":
      return { ...withView(state, action.view), sending: null };
    case "sent":
      // Any of the dialog's buttons closes it.
      return { ...state, sending: action.what, problem: null, dialog: action.what === "sign-in" ? state.dialog : null };
    case "refused":
      return {
        ...state,
        sending: null,
        problem: { message: action.message, problemId: action.problemId ?? null },
      };
    case "run-refused":
      return { ...withView(state, action.refusal.amazon), dialog: { kind: action.kind, refusal: action.refusal } };
  }
}

function withView(state: AmazonPanelState, view: AmazonView): AmazonPanelState {
  if (view.state === "signing-in") return { ...state, view, waitingRun: view.then !== null, afterSignIn: null };
  // The run Sign In Now asked for started when the next read finds it using Amazon ("in-use", while it goes) or the
  // sign-in done with no refusal (it has already ended).
  const afterSignIn = state.waitingRun
    ? {
        started: view.state === "in-use" || (view.state === "signed-in" && view.runRefused === null),
        refused: view.state === "signed-in" ? view.runRefused : null,
        problemId: view.state === "signed-in" ? (view.problemId ?? null) : null,
      }
    : null;
  return { ...state, view, waitingRun: false, afterSignIn };
}

type Button = { label: string; disabled: boolean };

/** What a dialog button does. The banner's button is "sign-in". */
export type AmazonAction = "sign-in" | "sign-in-now" | "run-without-amazon" | "cancel";

export interface AmazonPanelView {
  /** Signed out, or not known: the server's banner, why the last sign-in didn't work, and Sign In to Amazon. */
  banner: { text: string; reason: string | null; signIn: Button } | null;
  /** The Amazon window is open: what to do there, the run that starts after, and Cancel. */
  signingIn: { text: string; then: string | null; cancel: Button } | null;
  /** Something the admin needs to know: a page support must look at, a store the app can't read, a refusal. */
  notice: string | null;
  /**
   * The notice's problem, when it is a page support must look at or a window that didn't open: the stuck panel shows it.
   */
  problemId: string | null;
  /** After a Start answered 428. */
  dialog: { title: string; body: string; buttons: { label: string; action: AmazonAction; primary: boolean }[] } | null;
  /** Read GET /api/amazon every AMAZON_POLL_MS: the window is open. */
  poll: boolean;
  /** Why Start waits, while the window is open. */
  startBlocked: string | null;
  /** The run Sign In Now asked for has started: the run panel should look for it. */
  runStarted: boolean;
  /** The run Sign In Now asked for couldn't start: the run panel's notice. */
  runRefused: string | null;
  /** The problem the server kept for that, when it kept one. */
  runProblemId: string | null;
}

export function amazonPanelView(state: AmazonPanelState): AmazonPanelView {
  const { view } = state;
  const signingIn = view?.state === "signing-in" ? view : null;
  const stands = view?.state === "unexpected" || view?.state === "unsupported" ? view : null;
  // The notice and its problem come from the same place. A store the app doesn't read is a setting, so it has no problem.
  const said = state.problem ?? {
    message: stands?.message ?? null,
    problemId: stands?.state === "unexpected" ? (stands.problemId ?? null) : null,
  };
  return {
    banner:
      view?.state === "signed-out" || view?.state === "unchecked"
        ? {
            text: view.banner,
            reason: view.reason,
            signIn:
              state.sending === "sign-in"
                ? { label: "Signing In...", disabled: true }
                : { label: "Sign In to Amazon", disabled: state.sending !== null },
          }
        : null,
    signingIn: signingIn && {
      text: signingIn.message,
      then: signingIn.then,
      cancel: { label: state.sending === "cancel" ? "Canceling..." : "Cancel", disabled: state.sending !== null },
    },
    notice: said.message,
    problemId: said.problemId,
    dialog: state.dialog && dialog(state.dialog.refusal),
    poll: signingIn !== null,
    startBlocked: signingIn ? FINISH_SIGNING_IN : null,
    runStarted: state.afterSignIn?.started ?? false,
    runRefused: state.afterSignIn?.refused ?? null,
    runProblemId: state.afterSignIn?.problemId ?? null,
  };
}

const RUN_WITHOUT = "everything else runs while Amazon rows wait for the next run.";

function dialog(refusal: AmazonRefusal): NonNullable<AmazonPanelView["dialog"]> {
  const without = { label: "Run Without Amazon", action: "run-without-amazon" as const, primary: false };
  const cancel = { label: "Cancel", action: "cancel" as const, primary: false };
  const { amazon } = refusal;
  if (amazon.state === "unexpected" || amazon.state === "unsupported") {
    return {
      title: "Amazon Isn't Available",
      body: `${amazon.message} Run without Amazon, and ${RUN_WITHOUT}`,
      buttons: [{ ...without, primary: true }, cancel],
    };
  }
  return {
    title: "Amazon Is Signed Out",
    body: `${refusal.run} gets the invoices for Amazon rows. Sign in now, and the run starts once you're signed in. Or run without Amazon, and ${RUN_WITHOUT}`,
    buttons: [{ label: "Sign In Now", action: "sign-in-now", primary: true }, without, cancel],
  };
}

/** A request a button sends. */
export interface AmazonRequest {
  path: string;
  body: unknown;
}

const CANCEL: AmazonRequest = { path: "/api/amazon/sign-in/cancel", body: {} };

/** The requests a button sends, in order. `kind` is the run the dialog is about; the banner's sign-in has none. */
export function requestsFor(action: AmazonAction, kind: RunKind | null): AmazonRequest[] {
  switch (action) {
    case "sign-in":
      return [{ path: "/api/amazon/sign-in", body: kind ? { then: kind } : {} }];
    case "sign-in-now":
      return [{ path: "/api/amazon/sign-in", body: { then: kind } }];
    case "run-without-amazon":
      // Closes the window the check left open, then starts the run without Amazon.
      return [CANCEL, { path: "/api/runs", body: { kind, amazon: "skip" } }];
    case "cancel":
      return [CANCEL];
  }
}

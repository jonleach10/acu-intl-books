// The Amazon sign-in's types. Re-exported by src/app/api.ts.

import type { RunKind } from "./runs";

/** POST /api/amazon/sign-in's body. `then` is Sign In Now: the run that starts once signed in. */
export interface SignInBody {
  then?: RunKind;
}

/** GET /api/amazon, and the answer to the sign-in routes: the app's Amazon sign-in on this Mac. */
export type AmazonView =
  /** The program buys nothing from Amazon: no banner and no check. */
  | { state: "no-store" }
  /** The program's store isn't one the app reads yet. */
  | { state: "unsupported"; message: string }
  /** Not checked yet this launch. */
  | { state: "unknown" }
  /** The check failed, or the window closed before Amazon said: the banner has words of its own, and `reason` as below. */
  | { state: "unchecked"; banner: string; reason: string | null }
  /** `runRefused`: the run Sign In Now asked for couldn't start, with the reason, and its problem when one was kept. */
  | { state: "signed-in"; runRefused: string | null; problemId?: string }
  /** The banner, and why the last sign-in didn't work, if one didn't. */
  | { state: "signed-out"; banner: string; reason: string | null }
  /** The Amazon window is open. `then` says which run starts once signed in, as a sentence. */
  | { state: "signing-in"; message: string; then: string | null }
  /** A run is using Amazon. */
  | { state: "in-use"; message: string }
  /**
   * Amazon showed a page the app doesn't know: support's to look at. `problemId` gives its stuck view; the server
   * always sends it.
   */
  | { state: "unexpected"; message: string; problemId?: string | null };

/** POST /api/runs's 428: Amazon is signed out. The screen offers Sign In Now, Run Without Amazon and Cancel. */
export interface AmazonRefusal {
  error: string;
  amazon: AmazonView;
  /** The run that was asked for, by name. */
  run: string;
}

// The app's Amazon sign-in: one per app, beside AppRuns, held in memory. It keeps one owner of
// the app's Amazon profile at a time (the gate: nobody, a quiet check, the sign-in window, or a run using Amazon), the
// state the screens see, and the run Sign In Now asked for. It never takes the run lock: the window, the wait for the
// admin and a pending run all come before a run's takeLock, so no run ever waits for Amazon holding the lock. It
// writes nothing to Google. The routes in app.ts only call this module.

import type { AmazonRefusal, AmazonView, Refused } from "../api";
import {
  afterLanding,
  afterSignIn,
  AMAZON_TEXT,
  AmazonProfileInUseError,
  type AmazonSessionPort,
  AmazonUnreachableError,
  type AmazonWindow,
  AmazonWindowClosedError,
  netError,
  SIGN_IN_WAIT_MS,
  type SignInCookies,
  storeState,
  type WaitOutcome,
} from "../../shared/amazon/session";
import { cutAddresses } from "./amazon-addresses";
import type { AppProblems } from "./problems";
import type { AmazonMode } from "./runs";

export interface AppAmazonOptions {
  /** The program's Amazon store's host name, or null when it buys nothing from Amazon. Its Settings say. */
  store: () => string | null;
  /** The app's Amazon profile. */
  session: () => AmazonSessionPort;
  /**
   * Starts the run Sign In Now asked for, through the same check and lock as Start. Gives the refusal when it can't
   * start, with its problem when one was kept, or null when it started.
   */
  startPending: (kind: string) => Promise<Refused | null>;
  log: (line: string) => void;
  /** How long the window waits for the admin. */
  waitMs?: number;
  /** Keeps a page the window didn't know as a problem, with which kind of page it was, and a window that didn't open. */
  problems: AppProblems;
}

/** What the app knows of the sign-in, apart from a window or a run that has the profile now. */
type Known =
  | { state: "unknown" }
  /** The check at launch failed, or the window closed before Amazon said. The button shows, so a click says why. */
  | { state: "unchecked"; reason: string | null }
  | { state: "signed-in"; runRefused: string | null; problemId?: string }
  | { state: "signed-out"; reason: string | null }
  | { state: "unexpected"; problemId: string | null };

type Gate = "free" | "checking" | "window" | "run";

/** The run Sign In Now asked for: its kind, and its name for the screens. */
export interface PendingRun {
  kind: string;
  what: string;
}

/**
 * A route's answer: the view, or a refusal with its status, and its problem when one was kept. A 428 (Amazon is signed
 * out) carries the view too.
 */
export type AmazonAnswer =
  | { status: 202; view: AmazonView }
  | ({ status: 409 | 422 | 502 } & Refused)
  | ({ status: 428 } & Omit<AmazonRefusal, "run">);

/** Before a run that uses Amazon: how it goes, or the answer that refuses it. */
export type BeforeRun = { go: AmazonMode } | { refuse: Exclude<AmazonAnswer, { status: 202 }> };

export class AppAmazon {
  private gate: Gate = "free";
  private known: Known = { state: "unknown" };
  private window: AmazonWindow | null = null;
  private pending: PendingRun | null = null;
  private checking: Promise<void> | null = null;

  constructor(private readonly opts: AppAmazonOptions) {}

  /** GET /api/amazon. Checks the profile quietly once a launch, when nothing is known yet. */
  async read(): Promise<AmazonView> {
    if (storeState(this.opts.store()) !== "supported") return this.view();
    if (this.checking) await this.checking;
    else if (this.known.state === "unknown" && this.gate === "free") await this.quietCheck();
    return this.view();
  }

  /** POST /api/amazon/sign-in: opens the window, or brings it to the front. `then` is Sign In Now's run. */
  async signIn(then: PendingRun | null): Promise<AmazonAnswer> {
    const refused = this.noStore();
    if (refused) return refused;
    if (this.checking) await this.checking;
    if (this.gate === "run") return { status: 409, error: AMAZON_TEXT.runUsing };
    if (this.gate === "window" && this.window) {
      if (then) this.pending = then;
      await this.window.bringToFront().catch((err: unknown) => this.opts.log(`Amazon window to front: ${text(err)}`));
      return { status: 202, view: this.view() };
    }
    const opened = await this.openWindow();
    if (opened === "closed") return { status: 202, view: this.view() };
    if ("error" in opened) return opened;
    const win = opened.window;
    switch (afterLanding(win.landed)) {
      case "unexpected":
        await this.unexpected(win);
        return { status: 202, view: this.view() };
      case "check-cookie":
        await this.decide(win, "loaded", await this.cookies(win), then);
        return { status: 202, view: this.view() };
      case "wait":
        this.watch(win, then);
        return { status: 202, view: this.view() };
    }
  }

  /** POST /api/amazon/sign-in/cancel: closes the window and drops the run that waited for it. */
  async cancel(): Promise<AmazonView> {
    this.pending = null;
    const win = this.window;
    if (win) {
      this.window = null;
      this.gate = "free";
      this.known = { state: "signed-out", reason: null };
      await win.close();
    }
    return this.view();
  }

  /**
   * The check before a run that uses Amazon. Without a store the run goes without its Amazon
   * steps, silently; with Run Without Amazon (`skip`), saying so first. Otherwise the window opens on the order history:
   * signed in, the run goes with Amazon and the profile is the run's until `runEnded`; signed out, the window stays
   * open for the admin and the answer is 428. The lock is never touched here.
   */
  async beforeRun(skip: boolean): Promise<BeforeRun> {
    const store = storeState(this.opts.store());
    if (store === "none") return { go: { use: false, line: null } };
    if (store === "unsupported") return { go: { use: false, line: AMAZON_TEXT.unsupported(this.opts.store()!) } };
    if (skip) return { go: { use: false, line: AMAZON_TEXT.skipLine } };
    if (this.checking) await this.checking;
    if (this.gate === "window") return { refuse: { status: 409, error: AMAZON_TEXT.finishSigningIn } };
    if (this.gate === "run") return { refuse: { status: 409, error: AMAZON_TEXT.runUsing } };
    const opened = await this.openWindow();
    if (opened === "closed") return { refuse: { status: 409, error: AMAZON_TEXT.closed } };
    if ("error" in opened) return { refuse: opened };
    const win = opened.window;
    switch (afterLanding(win.landed)) {
      case "unexpected":
        await this.unexpected(win);
        return { refuse: this.signedOut(AMAZON_TEXT.unexpected) };
      case "check-cookie": {
        const cookies = await this.cookies(win);
        if (cookies.status === "persistent") {
          await win.close();
          this.known = { state: "signed-in", runRefused: null };
          this.gate = "run";
          return { go: this.forRun() };
        }
        await this.decide(win, "loaded", cookies, null);
        return { refuse: this.signedOut(AMAZON_TEXT.banner) };
      }
      case "wait":
        this.watch(win, null);
        return { refuse: this.signedOut(AMAZON_TEXT.banner) };
    }
  }

  /** The profile is the run's: Sign In Now's run, just signed in. Release it with `runEnded`. */
  claimForRun(): AmazonMode {
    this.gate = "run";
    return this.forRun();
  }

  /** A run that had the profile has ended, or didn't start. */
  runEnded(): void {
    if (this.gate === "run") this.gate = "free";
  }

  private forRun(): AmazonMode {
    return {
      use: true,
      // Signed out, or a CAPTCHA, during the run: the banner shows. A page the app doesn't know is support's instead.
      onLapse: (kind) => {
        this.known =
          kind === "foreign" ? { state: "unexpected", problemId: null } : { state: "signed-out", reason: null };
      },
      // The run keeps the problem as it ends, while the screens still see the profile in use.
      onProblem: (problemId) => {
        if (this.known.state === "unexpected") this.known = { state: "unexpected", problemId };
      },
    };
  }

  private signedOut(error: string): { status: 428; error: string; amazon: AmazonView } {
    return { status: 428, error, amazon: this.view() };
  }

  private noStore(): AmazonAnswer | null {
    const store = storeState(this.opts.store());
    if (store === "none") return { status: 422, error: AMAZON_TEXT.noStore };
    if (store === "unsupported") return { status: 422, error: AMAZON_TEXT.unsupported(this.opts.store()!) };
    return null;
  }

  private quietCheck(): Promise<void> {
    this.checking ??= (async () => {
      this.gate = "checking";
      try {
        const profile = await this.opts.session().quietCheck();
        this.known =
          profile === "persistent" ? { state: "signed-in", runRefused: null } : { state: "signed-out", reason: null };
      } catch (err) {
        this.opts.log(`Amazon quiet check: ${text(err)}`);
        this.known = { state: "unchecked", reason: null };
      } finally {
        this.gate = "free";
        this.checking = null;
      }
    })();
    return this.checking;
  }

  /**
   * The window, or why it didn't open, with its problem: also for a cause the app has a sentence for. "closed" when the
   * admin closed it while Amazon was loading: a cancel, so there's no problem.
   */
  private async openWindow(): Promise<{ window: AmazonWindow } | "closed" | ({ status: 409 | 502 } & Refused)> {
    const { session, problems, log } = this.opts;
    try {
      return { window: await session().open() };
    } catch (err) {
      if (err instanceof AmazonWindowClosedError) {
        log("Amazon window: closed while Amazon was loading");
        const state = this.known.state === "signed-out" ? "signed-out" : "unchecked";
        this.known = { state, reason: AMAZON_TEXT.closed };
        return "closed";
      }
      const { id: problemId } = problems.windowFailed(err);
      // Of the error's words only Chromium's name for a failed load; the rest go in the file Send to Support keeps.
      const net = netError(err);
      log(`Amazon window: ${problems.forLog(problemId)}${net === null ? "" : `, net::${net}`}`);
      if (err instanceof AmazonProfileInUseError) return { status: 409, error: AMAZON_TEXT.inUseElsewhere, problemId };
      const error = err instanceof AmazonUnreachableError ? AMAZON_TEXT.unreachable : AMAZON_TEXT.windowFailed;
      return { status: 502, error, problemId };
    }
  }

  private async cookies(win: AmazonWindow): Promise<SignInCookies> {
    try {
      return await win.signInCookies();
    } catch (err) {
      this.opts.log(`Amazon cookies: ${text(err)}`);
      return { status: "missing", lastsUntil: null };
    }
  }

  /** A page the app doesn't know: support's. The window closes and the run that waited is dropped. */
  private async unexpected(win: AmazonWindow): Promise<void> {
    await win.close();
    this.pending = null;
    const problem = this.opts.problems.record({
      code: "amazon-unexpected-page",
      source: "amazon",
      amazonPage: win.landed,
    });
    this.known = { state: "unexpected", problemId: problem.id };
  }

  /** The window waits for the admin in the background: no request waits on it. */
  private watch(win: AmazonWindow, then: PendingRun | null): void {
    this.window = win;
    this.gate = "window";
    this.pending = then;
    void (async () => {
      let outcome: WaitOutcome;
      try {
        outcome = await win.waitForOrderHistory(this.opts.waitMs ?? SIGN_IN_WAIT_MS);
      } catch (err) {
        this.opts.log(`Amazon window: ${text(err)}`);
        outcome = "closed";
      }
      if (this.window !== win) return; // Cancelled.
      // However the wait ended: Amazon's own sign-ins can close the window after the cookie is saved.
      const cookies = await this.cookies(win);
      if (this.window !== win) return; // Cancelled while the cookies were read.
      this.window = null;
      this.gate = "free";
      const pending = this.pending;
      this.pending = null;
      await this.decide(win, outcome, cookies, pending);
    })();
  }

  /** Closes the window, says whether the sign-in worked, and starts Sign In Now's run when it did. */
  private async decide(
    win: AmazonWindow,
    outcome: WaitOutcome,
    cookies: SignInCookies,
    pending: PendingRun | null,
  ): Promise<void> {
    await win.close();
    const verdict = afterSignIn(outcome, { now: cookies, atOpen: win.cookiesAtOpen });
    if (!verdict.signedIn) {
      this.known = { state: "signed-out", reason: verdict.reason };
      return;
    }
    this.known = { state: "signed-in", runRefused: null };
    if (pending === null) return;
    const refused = await this.opts.startPending(pending.kind);
    if (refused !== null) {
      const { problemId } = refused;
      const why = problemId === undefined ? "refused" : this.opts.problems.forLog(problemId);
      this.opts.log(`Amazon signed in; "${pending.what}" didn't start: ${why}`);
      this.known = { state: "signed-in", runRefused: refused.error, problemId: refused.problemId };
    }
  }

  /** What the screens see. */
  view(): AmazonView {
    const store = storeState(this.opts.store());
    if (store === "none") return { state: "no-store" };
    if (store === "unsupported") return { state: "unsupported", message: AMAZON_TEXT.unsupported(this.opts.store()!) };
    if (this.gate === "run") return { state: "in-use", message: AMAZON_TEXT.runUsing };
    if (this.gate === "window")
      return {
        state: "signing-in",
        message: AMAZON_TEXT.signingIn,
        then: this.pending ? AMAZON_TEXT.thenRun(this.pending.what) : null,
      };
    switch (this.known.state) {
      case "unknown":
        return { state: "unknown" };
      case "signed-in":
        return this.known;
      case "unchecked":
        return { state: "unchecked", banner: AMAZON_TEXT.unchecked, reason: this.known.reason };
      case "signed-out":
        return { state: "signed-out", banner: AMAZON_TEXT.banner, reason: this.known.reason };
      case "unexpected":
        return { state: "unexpected", message: AMAZON_TEXT.unexpected, problemId: this.known.problemId };
    }
  }
}

/**
 * An error as the log may hold it, when no problem is kept for it: Playwright's can name the page the window was sent to.
 */
function text(err: unknown): string {
  return cutAddresses(err instanceof Error ? err.message : String(err));
}

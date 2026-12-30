// The Amazon banner, the signing-in note and the "Amazon Is Signed Out" dialog (#69, stories 79 and 80), through their
// pure view model, as the run panel's (tests/app-run-panel.test.ts). The screen draws what `amazonPanelView` says and
// sends what `requestsFor` gives; everything it decides is here. Synthetic texts stand in for the server's.

import { describe, expect, it } from "vitest";
import type { AmazonRefusal, AmazonView } from "../src/app/api";
import {
  AMAZON_POLL_MS,
  type AmazonPanelAction,
  amazonPanelReducer,
  amazonPanelView,
  type AmazonPanelState,
  initialAmazonPanel,
  requestsFor,
} from "../src/app/web/amazon-panel";
import { initialPanel, panelReducer, panelView } from "../src/app/web/run-panel";

const BANNER = "Amazon is signed out, so Amazon rows can't get their invoices.";
const SIGNED_OUT: AmazonView = { state: "signed-out", banner: BANNER, reason: null };
const SIGNING_IN: AmazonView = {
  state: "signing-in",
  message: "Sign in to Amazon in the window that opened.",
  then: null,
};
const SIGNED_IN: AmazonView = { state: "signed-in", runRefused: null };
const RUN = "Get the demo invoices";

function after(...actions: AmazonPanelAction[]): AmazonPanelState {
  return actions.reduce(amazonPanelReducer, initialAmazonPanel);
}

const seen = (view: AmazonView): AmazonPanelAction => ({ type: "view", view });
const refusedRun = (amazon: AmazonView): AmazonPanelAction => ({
  type: "run-refused",
  kind: "mark-no-receipt",
  refusal: { error: BANNER, amazon, run: RUN } satisfies AmazonRefusal,
});

describe("the banner on the months screen (story 80)", () => {
  it("shows the server's banner with Sign In to Amazon when signed out, and the reason under it when there is one", () => {
    expect(amazonPanelView(after(seen(SIGNED_OUT))).banner).toEqual({
      text: BANNER,
      reason: null,
      signIn: { label: "Sign In to Amazon", disabled: false },
    });
    expect(amazonPanelView(after(seen({ ...SIGNED_OUT, reason: "Sign in again." }))).banner?.reason).toBe(
      "Sign in again.",
    );
  });

  it("offers the same button, with the server's own sentence, when it couldn't be checked, and no panel by itself", () => {
    const shown = amazonPanelView(after(seen({ state: "unchecked", banner: "Couldn't check.", reason: null })));
    expect(shown.banner).toEqual({
      text: "Couldn't check.",
      reason: null,
      signIn: { label: "Sign In to Amazon", disabled: false },
    });
    expect([shown.notice, shown.problemId]).toEqual([null, null]);
  });

  it.each([
    ["before the first read", null],
    ["signed in", SIGNED_IN],
    ["with no store", { state: "no-store" }],
    ["not checked yet", { state: "unknown" }],
    ["while a run uses Amazon", { state: "in-use", message: "A run is using Amazon." }],
  ] as const)("shows nothing %s", (_when, view) => {
    const shown = amazonPanelView(view === null ? initialAmazonPanel : after(seen(view)));
    expect([shown.banner, shown.signingIn, shown.notice, shown.dialog]).toEqual([null, null, null, null]);
  });

  it("makes Sign In to Amazon unavailable while its request is on its way", () => {
    expect(amazonPanelView(after(seen(SIGNED_OUT), { type: "sent", what: "sign-in" })).banner?.signIn).toEqual({
      label: "Signing In...",
      disabled: true,
    });
  });

  it("says what the server said when it refused a sign-in", () => {
    const state = after(seen(SIGNED_OUT), { type: "sent", what: "sign-in" }, { type: "refused", message: "Busy." });
    expect(amazonPanelView(state).notice).toBe("Busy.");
    expect(amazonPanelView(state).banner?.signIn.disabled).toBe(false);
  });

  it("names support for a page it doesn't know, and support's question for another store", () => {
    expect(amazonPanelView(after(seen({ state: "unexpected", message: "Call support." }))).notice).toBe(
      "Call support.",
    );
    expect(amazonPanelView(after(seen({ state: "unsupported", message: "Ask support." }))).notice).toBe("Ask support.");
  });

  it("names the unknown page's problem for the stuck panel, only while the notice is about that page", () => {
    const unexpected = seen({ state: "unexpected", message: "Call support.", problemId: "p1" });
    expect(amazonPanelView(after(unexpected)).problemId).toBe("p1");
    expect(amazonPanelView(after(unexpected, { type: "refused", message: "Busy." })).problemId).toBeNull();
    expect(amazonPanelView(after(seen(SIGNED_OUT))).problemId).toBeNull();
  });

  it("names a refusal's own problem, for a window that didn't open, until the next try", () => {
    const refused: AmazonPanelAction = { type: "refused", message: "The window didn't open.", problemId: "w1" };
    const failed = after(seen(SIGNED_OUT), { type: "sent", what: "sign-in" }, refused);
    expect(amazonPanelView(failed)).toMatchObject({ notice: "The window didn't open.", problemId: "w1" });
    // The way to try again stays.
    expect(amazonPanelView(failed).banner?.signIn).toEqual({ label: "Sign In to Amazon", disabled: false });
    const again = amazonPanelReducer(failed, { type: "sent", what: "sign-in" });
    expect(amazonPanelView(again)).toMatchObject({ notice: null, problemId: null });
    // Its own, not the unknown page's that came before it.
    const unexpected = seen({ state: "unexpected", message: "Call support.", problemId: "p1" });
    expect(amazonPanelView(after(unexpected, refused)).problemId).toBe("w1");
  });

  it("names no problem for a store the app doesn't read: it is a setting, and its sentence says all", () => {
    const view = { state: "unsupported", message: "Ask support.", problemId: "p1" } as AmazonView;
    expect(amazonPanelView(after(seen(view)))).toMatchObject({ notice: "Ask support.", problemId: null });
  });
});

describe("signing in", () => {
  it("shows the server's instructions and Cancel, reads the state every 2 seconds, and makes Start wait", () => {
    const shown = amazonPanelView(after(seen(SIGNING_IN)));
    expect(shown.banner).toBeNull();
    expect(shown.signingIn).toEqual({
      text: "Sign in to Amazon in the window that opened.",
      then: null,
      cancel: { label: "Cancel", disabled: false },
    });
    expect(shown.poll).toBe(true);
    expect(AMAZON_POLL_MS).toBe(2_000);
    expect(shown.startBlocked).toBe("Finish signing in, in the Amazon window, or click Cancel.");

    const lock = panelReducer(initialPanel, { type: "lock", lock: { state: "free" } });
    expect(panelView(lock, { startBlocked: shown.startBlocked }).start).toEqual({
      label: "Start",
      disabled: true,
      reason: shown.startBlocked,
    });
    expect(panelView(lock, { startBlocked: null }).start.disabled).toBe(false);
  });

  it("says which run starts once signed in", () => {
    const then = `"${RUN}" starts once you're signed in.`;
    expect(amazonPanelView(after(seen({ ...SIGNING_IN, then } as AmazonView))).signingIn?.then).toBe(then);
  });

  it("stops reading every 2 seconds once the window has closed", () => {
    expect(amazonPanelView(after(seen(SIGNING_IN), seen(SIGNED_IN))).poll).toBe(false);
  });

  it("tells the screen to look for the run Sign In Now started, once signed in, or to show why it couldn't start", () => {
    const waiting = after(seen({ ...SIGNING_IN, then: `"${RUN}" starts once you're signed in.` } as AmazonView));
    expect(amazonPanelView(amazonPanelReducer(waiting, seen(SIGNED_IN))).runStarted).toBe(true);
    expect(amazonPanelView(after(seen(SIGNING_IN), seen(SIGNED_IN))).runStarted).toBe(false);
    expect(amazonPanelView(after(seen(SIGNED_IN))).runStarted).toBe(false);
    const refused = amazonPanelReducer(waiting, seen({ state: "signed-in", runRefused: "A run is going." }));
    expect(amazonPanelView(refused)).toMatchObject({ runRefused: "A run is going.", runProblemId: null });
    const failed = seen({ state: "signed-in", runRefused: "Google didn't answer", problemId: "p1" });
    expect(amazonPanelView(amazonPanelReducer(waiting, failed)).runProblemId).toBe("p1");
  });

  it("tells the screen to look for Sign In Now's run when the next read finds that run using Amazon", () => {
    const waiting = after(seen({ ...SIGNING_IN, then: `"${RUN}" starts once you're signed in.` } as AmazonView));
    const going = amazonPanelView(
      amazonPanelReducer(waiting, seen({ state: "in-use", message: "A run is using Amazon." })),
    );
    expect([going.runStarted, going.runRefused]).toEqual([true, null]);
    // A run using Amazon that no sign-in on this screen waited for is the run panel's already.
    expect(amazonPanelView(after(seen({ state: "in-use", message: "A run is using Amazon." }))).runStarted).toBe(false);
  });
});

describe("the dialog after a 428 (story 79)", () => {
  it("names the run and offers Sign In Now, Run Without Amazon and Cancel", () => {
    const shown = amazonPanelView(after(refusedRun(SIGNING_IN)));
    expect(shown.dialog).toEqual({
      title: "Amazon Is Signed Out",
      body: `${RUN} gets the invoices for Amazon rows. Sign in now, and the run starts once you're signed in. Or run without Amazon, and everything else runs while Amazon rows wait for the next run.`,
      buttons: [
        { label: "Sign In Now", action: "sign-in-now", primary: true },
        { label: "Run Without Amazon", action: "run-without-amazon", primary: false },
        { label: "Cancel", action: "cancel", primary: false },
      ],
    });
    // The window the check opened is open behind the dialog.
    expect(shown.signingIn).not.toBeNull();
  });

  it("offers no Sign In Now when Amazon showed a page the app doesn't know", () => {
    const shown = amazonPanelView(after(refusedRun({ state: "unexpected", message: "Call support." })));
    expect(shown.dialog?.title).toBe("Amazon Isn't Available");
    expect(shown.dialog?.body).toBe(
      "Call support. Run without Amazon, and everything else runs while Amazon rows wait for the next run.",
    );
    expect(shown.dialog?.buttons.map((b) => b.action)).toEqual(["run-without-amazon", "cancel"]);
  });

  it("leaves the run panel's Start as it was, with no notice: the dialog says what happened", () => {
    const panel = [
      { type: "lock", lock: { state: "free" } },
      { type: "start-sent" },
      { type: "amazon-refused" },
    ] as const;
    const shown = panelView(panel.reduce(panelReducer, initialPanel));
    expect([shown.start.disabled, shown.start.label, shown.notice]).toEqual([false, "Start", null]);
  });

  it("closes when a button is chosen", () => {
    expect(amazonPanelView(after(refusedRun(SIGNING_IN), { type: "sent", what: "choice" })).dialog).toBeNull();
  });

  it("sends each button's requests, in order", () => {
    expect(requestsFor("sign-in-now", "mark-no-receipt")).toEqual([
      { path: "/api/amazon/sign-in", body: { then: "mark-no-receipt" } },
    ]);
    expect(requestsFor("run-without-amazon", "mark-no-receipt")).toEqual([
      { path: "/api/amazon/sign-in/cancel", body: {} },
      { path: "/api/runs", body: { kind: "mark-no-receipt", amazon: "skip" } },
    ]);
    expect(requestsFor("cancel", "mark-no-receipt")).toEqual([{ path: "/api/amazon/sign-in/cancel", body: {} }]);
    expect(requestsFor("sign-in", null)).toEqual([{ path: "/api/amazon/sign-in", body: {} }]);
  });
});

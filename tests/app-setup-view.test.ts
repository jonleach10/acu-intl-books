// First run's screen (#78, 78d), through its pure view model: each step's words and buttons, the pick's list with its
// test copies marked and one production candidate preselected, Paste a Link, the waiting step's poll and what each
// button sends. The screen draws what setupScreenView says and decides nothing itself. Made-up spreadsheets only.

import { describe, expect, it } from "vitest";
import type { SetupView, ToolSpreadsheetChoice } from "../src/app/api";
import {
  initialSetup,
  LINK,
  requestFor,
  SETUP_POLL_MS,
  setupReducer,
  setupScreenView,
  type SetupEvent,
  type SetupState,
} from "../src/app/web/setup-view";
import { SCOPES } from "../src/shared/google/auth";

const after = (...events: SetupEvent[]): SetupState => events.reduce(setupReducer, initialSetup);
const setup = (view: SetupView): SetupEvent => ({ type: "setup", setup: view });
const SIGNED_OUT: SetupView = { step: "google", state: "signed-out", again: false, failed: false };
const PICK: SetupView = { step: "pick", account: "admin@example.org" };

const choice = (over: Partial<ToolSpreadsheetChoice>): ToolSpreadsheetChoice => ({
  id: "demo-tool-production",
  name: "Demo program – settings and state",
  folder: "Demo program tool",
  testCopy: false,
  preselected: false,
  ...over,
});
const PROD = choice({ preselected: true });
const TEST = choice({
  id: "demo-tool-test-copy",
  name: "Demo program (test copy) – settings and state",
  folder: "Demo program tool (test copy)",
  testCopy: true,
});

const buttons = (state: SetupState) =>
  setupScreenView(state).screen?.buttons.map((b) => [b.label, b.primary, b.disabled]) ?? [];

describe("before the server answers, and once ready", () => {
  it("shows a loading card, and reads again until the server answers", () => {
    const view = setupScreenView(initialSetup);
    expect(view).toMatchObject({ ready: false, poll: true, readList: false });
    expect(view.screen).toMatchObject({ title: "ACU Int'l Books", text: ["Loading..."], buttons: [] });
    expect(SETUP_POLL_MS).toBe(2000);
  });

  it("is ready when nothing is left to set up: the screens show, and nothing more is read", () => {
    expect(setupScreenView(after(setup({ step: "ready", checkout: true })))).toEqual({
      ready: true,
      screen: null,
      poll: false,
      readList: false,
    });
  });

  it("in the installed app, has support's way to another tool spreadsheet, with why it can't be changed now", () => {
    const ready = after(setup({ step: "ready" }));
    expect(setupScreenView(ready)).toMatchObject({
      ready: true,
      change: {
        heading: "Tool Spreadsheet",
        text: expect.stringMatching(/^For support only: /),
        button: { label: "Pick Another Spreadsheet...", disabled: false },
        problem: null,
      },
    });
    const sent = setupReducer(ready, { type: "sent", action: "change" });
    expect(setupScreenView(sent).change?.button).toMatchObject({ label: "Checking for Runs...", disabled: true });
    const refused = setupReducer(sent, { type: "refused", message: "A run is going." });
    expect(setupScreenView(refused).change).toMatchObject({ problem: "A run is going.", button: { disabled: false } });
  });
});

describe("Google", () => {
  it("signed out: says why the app needs Google and that the password stays with Google", () => {
    const view = setupScreenView(after(setup(SIGNED_OUT)));
    expect(view).toMatchObject({ ready: false, poll: false });
    expect(view.screen?.title).toBe("Sign In to Google");
    expect(view.screen?.text.join(" ")).toMatch(/finance sheet/);
    expect(view.screen?.text.join(" ")).toMatch(/never sees your password/);
    expect(view.screen?.problem).toBeNull();
    expect(buttons(after(setup(SIGNED_OUT)))).toEqual([["Sign In to Google", true, false]]);
  });

  it("asks to sign in again when Google refused this Mac's sign-in", () => {
    const view = setupScreenView(after(setup({ ...SIGNED_OUT, again: true })));
    expect(view.screen?.title).toBe("Sign In to Google Again");
    expect(view.screen?.text[0]).toBe("Google no longer accepts this Mac's sign-in.");
  });

  it("says when the last sign-in didn't finish, naming the button to try again with", () => {
    const view = setupScreenView(after(setup({ ...SIGNED_OUT, failed: "unfinished" })));
    expect(view.screen?.problem).toBe("Google's sign-in didn't finish. Click Sign In to Google to try again.");
  });

  it("says what Google's page asks for, in every sign-in, and what Gmail is for", () => {
    const states: SetupView[] = [
      SIGNED_OUT,
      { ...SIGNED_OUT, again: true },
      { step: "google", state: "switching", failed: false },
    ];
    for (const state of states) {
      const text = setupScreenView(after(setup(state))).screen!.text.join(" ");
      expect(text).toContain("Google asks you to allow Drive, Sheets and Gmail. Select every box.");
      expect(text).toContain("It never deletes anything, and it never sends email.");
    }
    // The page names what the sign-in asks for: a fourth permission would need a word there too.
    expect(SCOPES.map((s) => s.split("/").at(-1))).toEqual(["drive", "spreadsheets", "gmail.modify"]);
  });

  it("says when a permission is missing", () => {
    for (const state of [
      { ...SIGNED_OUT, failed: "permission" },
      { step: "google", state: "switching", failed: "permission" },
    ] as SetupView[])
      expect(setupScreenView(after(setup(state))).screen?.problem).toBe(
        "Google didn't give the app everything it needs. Sign in again, and select every box on Google's page.",
      );
  });

  it("using another account: says that this one stays until then, with Cancel", () => {
    const state = after(setup({ step: "google", state: "switching", failed: false }));
    expect(setupScreenView(state).screen).toMatchObject({ title: "Sign In to Google", problem: null });
    expect(setupScreenView(state).screen?.text[0]).toMatch(/this Mac keeps the one it has\.$/);
    expect(buttons(state)).toEqual([
      ["Sign In to Google", true, false],
      ["Cancel", false, false],
    ]);
  });

  it("while sending Sign In: the button waits", () => {
    expect(buttons(after(setup(SIGNED_OUT), { type: "sent", action: "sign-in" }))).toEqual([
      ["Signing In...", true, true],
    ]);
  });

  it("signing in: reads again every 2 seconds, offers Google's page again and Cancel", () => {
    const state = after(setup({ step: "google", state: "signing-in", url: "https://accounts.example/sign-in" }));
    const view = setupScreenView(state);
    expect(view.poll).toBe(true);
    expect(view.screen?.title).toBe("Waiting for Google");
    expect(view.screen?.text.join(" ")).toMatch(/moves on by itself/);
    expect(view.screen?.signInLink).toEqual({
      label: "Open Google's sign-in page again",
      url: "https://accounts.example/sign-in",
    });
    expect(buttons(state)).toEqual([["Cancel", false, false]]);
    expect(buttons(after(setup({ step: "google", state: "signing-in", url: null })))).toEqual([
      ["Cancel", false, false],
    ]);
    expect(setupScreenView(after(setup({ step: "google", state: "signing-in", url: null }))).screen?.signInLink).toBe(
      null,
    );
    expect(
      buttons(after(setup({ step: "google", state: "signing-in", url: null }), { type: "sent", action: "cancel" })),
    ).toEqual([["Canceling...", false, true]]);
  });

  it("unreachable: says what to check, with Try Again", () => {
    const state = after(setup({ step: "google", state: "unreachable" }));
    const view = setupScreenView(state);
    expect(view.screen?.title).toBe("Couldn't Reach Google");
    expect(view.screen?.text[0]).toMatch(/internet connection/);
    expect(view.poll).toBe(false);
    expect(buttons(state)).toEqual([["Try Again", true, false]]);
  });
});

describe("picking the tool spreadsheet (Q8 (a))", () => {
  it("reads the list once the pick step shows, and says it is looking", () => {
    const view = setupScreenView(after(setup(PICK)));
    expect(view).toMatchObject({ ready: false, poll: false, readList: true });
    expect(view.screen?.title).toBe("Pick the Tool Spreadsheet");
    // Its Settings name no finance sheet: another of its tabs lists them.
    expect(view.screen?.text[0]).toMatch(/Settings, and says where its finance sheets and receipts are\./);
    expect(view.screen?.pick?.reading).toBe("Looking for tool spreadsheets in Google Drive...");
    expect(setupScreenView(after(setup(PICK), { type: "list-reading" })).readList).toBe(false);
  });

  it("lists production's first, test copies marked, and preselects the one production candidate", () => {
    const state = after(setup(PICK), { type: "list-reading" }, { type: "list", choices: [PROD, TEST] });
    const pick = setupScreenView(state).screen?.pick;
    expect(pick?.reading).toBeNull();
    expect(pick?.choices).toEqual([
      { id: PROD.id, name: PROD.name, folder: "Folder: Demo program tool", mark: null, checked: true },
      {
        id: TEST.id,
        name: TEST.name,
        folder: "Folder: Demo program tool (test copy)",
        mark: "Test copy",
        checked: false,
      },
    ]);
    expect(pick?.link).toEqual({
      label: "Paste a link",
      checked: false,
      value: "",
      placeholder: "https://docs.google.com/spreadsheets/d/...",
    });
    expect(buttons(state)).toEqual([
      ["Use This Spreadsheet", true, false],
      ["Look Again", false, false],
      ["Use Another Account", false, false],
    ]);
  });

  it("names the account signed in with, and leaves it out when Google didn't say", () => {
    const text = (view: SetupView) => setupScreenView(after(setup(view))).screen!.text;
    expect(text(PICK)).toContain("Signed in to Google as admin@example.org.");
    expect(text({ step: "pick", account: null }).join(" ")).not.toContain("Signed in");
  });

  it("for support's change, says that the one picked stays until then, with Cancel last", () => {
    const state = after(setup({ step: "pick", account: null, changing: true }), { type: "list", choices: [PROD] });
    const text = setupScreenView(state).screen!.text;
    expect(text.at(-2)).toMatch(/^This Mac keeps the tool spreadsheet and the Google account it has until /);
    // The app lets an account leave a spreadsheet it can't open, also with an import there that never finished.
    expect(text.at(-1)).toMatch(/^For support: .*didn't finish, finish it there first.*can add its rows twice\.$/);
    expect(setupScreenView(after(setup(PICK))).screen!.text.join(" ")).not.toContain("For support");
    expect(buttons(state).at(-1)).toEqual(["Cancel", false, false]);
  });

  it("for another account, chooses nothing of the one before: its production spreadsheet is preselected", () => {
    const none = after(setup(PICK), { type: "list", choices: [] }, { type: "link", text: "https://docs.example/x" });
    const next = [setup({ step: "google", state: "switching", failed: false }), setup(PICK)].reduce(setupReducer, none);
    const listed = setupReducer(next, { type: "list", choices: [PROD, TEST] });
    expect(setupScreenView(listed).screen?.pick).toMatchObject({
      choices: [{ checked: true }, { checked: false }],
      link: { checked: false, value: "" },
    });
  });

  it("with nothing preselected, Use This Spreadsheet waits for a choice", () => {
    const state = after(setup(PICK), { type: "list", choices: [{ ...PROD, preselected: false }, TEST] });
    expect(setupScreenView(state).screen?.pick?.choices.map((c) => c.checked)).toEqual([false, false]);
    expect(buttons(state)[0]).toEqual(["Use This Spreadsheet", true, true]);
    expect(buttons(after(setup(PICK), { type: "list", choices: [TEST] }, { type: "select", id: TEST.id }))[0]).toEqual([
      "Use This Spreadsheet",
      true,
      false,
    ]);
  });

  it("finds none: says so, and selects Paste a Link", () => {
    const state = after(setup(PICK), { type: "list", choices: [] });
    const pick = setupScreenView(state).screen?.pick;
    expect(pick?.empty).toBe(
      "No tool spreadsheet was found in Google Drive. Paste its link, or ask support to share it with your Google account.",
    );
    expect(pick?.link.checked).toBe(true);
    expect(buttons(state)[0]).toEqual(["Use This Spreadsheet", true, true]);
  });

  it("can't search Drive: shows why, and Paste a Link still works", () => {
    const state = after(setup(PICK), { type: "list-failed", message: "Couldn't look." }, { type: "link", text: " x " });
    const view = setupScreenView(state);
    expect(view.screen?.problem).toBe("Couldn't look.");
    expect(view.screen?.pick).toMatchObject({ reading: null, choices: [], empty: null });
    expect(view.screen?.pick?.link).toMatchObject({ checked: true, value: " x " });
    expect(buttons(state)[0]).toEqual(["Use This Spreadsheet", true, false]);
  });

  it("typing a link selects Paste a Link; a blank link waits", () => {
    const listed = after(setup(PICK), { type: "list", choices: [PROD] });
    expect(setupScreenView(setupReducer(listed, { type: "link", text: "  " })).screen?.pick?.choices[0]?.checked).toBe(
      false,
    );
    expect(buttons(setupReducer(listed, { type: "link", text: "  " }))[0]).toEqual([
      "Use This Spreadsheet",
      true,
      true,
    ]);
    expect(buttons(setupReducer(listed, { type: "select", id: LINK }))[0]).toEqual([
      "Use This Spreadsheet",
      true,
      true,
    ]);
  });

  it("Look Again keeps the choice when it is still listed", () => {
    const state = after(
      setup(PICK),
      { type: "list", choices: [PROD, TEST] },
      { type: "select", id: TEST.id },
      { type: "list-reading" },
      { type: "list", choices: [PROD, TEST] },
    );
    expect(setupScreenView(state).screen?.pick?.choices.map((c) => c.checked)).toEqual([false, true]);
    expect(setupScreenView(after(setup(PICK), { type: "list-reading" })).screen?.pick?.reading).not.toBeNull();
  });

  it("while checking the pick: Use This Spreadsheet says so, and the refusal shows after", () => {
    const listed = after(setup(PICK), { type: "list", choices: [PROD] });
    const sent = setupReducer(listed, { type: "sent", action: "use" });
    expect(buttons(sent)).toEqual([
      ["Checking Settings...", true, true],
      ["Look Again", false, true],
      ["Use Another Account", false, true],
    ]);
    const refused = setupReducer(sent, { type: "refused", message: "This tool spreadsheet's Settings need fixing." });
    expect(setupScreenView(refused).screen?.problem).toBe("This tool spreadsheet's Settings need fixing.");
    expect(buttons(refused)[0]).toEqual(["Use This Spreadsheet", true, false]);
    expect(setupScreenView(setupReducer(refused, { type: "select", id: PROD.id })).screen?.problem).toBeNull();
  });
});

describe("Amazon, offered once", () => {
  it("names the store, says Later is fine, with Sign In to Amazon and Later", () => {
    const state = after(setup({ step: "amazon", store: "www.amazon.example" }));
    const view = setupScreenView(state);
    expect(view.screen?.title).toBe("Sign In to Amazon");
    expect(view.screen?.text.join(" ")).toMatch(/www\.amazon\.example/);
    expect(view.screen?.text.join(" ")).toMatch(/months screen/);
    expect(buttons(state)).toEqual([
      ["Sign In to Amazon", true, false],
      ["Later", false, false],
    ]);
    expect(buttons(setupReducer(state, { type: "sent", action: "later" }))).toEqual([
      ["Sign In to Amazon", true, true],
      ["Later", false, true],
    ]);
  });
});

describe("what each button sends", () => {
  const listed = after(setup(PICK), { type: "list", choices: [PROD, TEST] });

  it("Google's buttons", () => {
    expect(requestFor("sign-in", initialSetup)).toEqual({ post: "/api/setup/google", body: {} });
    expect(requestFor("cancel", initialSetup)).toEqual({ post: "/api/setup/google/cancel", body: {} });
    expect(requestFor("try-again", initialSetup)).toEqual({ read: "setup" });
  });

  it("the pick: the chosen spreadsheet's ID, or the pasted link as typed", () => {
    expect(requestFor("use", listed)).toEqual({ post: "/api/setup/tool-spreadsheet", body: { id: PROD.id } });
    expect(requestFor("use", setupReducer(listed, { type: "link", text: " https://docs.example/d/x " }))).toEqual({
      post: "/api/setup/tool-spreadsheet",
      body: { link: " https://docs.example/d/x " },
    });
    expect(requestFor("look-again", listed)).toEqual({ read: "list" });
    expect(requestFor("another-account", listed)).toEqual({ post: "/api/setup/google/another", body: {} });
  });

  it("support's change, and Cancel on it", () => {
    expect(requestFor("change", listed)).toEqual({ post: "/api/setup/tool-spreadsheet/change", body: {} });
    expect(requestFor("keep", listed)).toEqual({ post: "/api/setup/tool-spreadsheet/keep", body: {} });
  });

  it("Amazon's buttons", () => {
    expect(requestFor("amazon-sign-in", initialSetup)).toEqual({ post: "/api/setup/amazon", body: { signIn: true } });
    expect(requestFor("later", initialSetup)).toEqual({ post: "/api/setup/amazon", body: { signIn: false } });
  });
});

describe("a server answer", () => {
  it("clears the last refusal and the button's wait, and a new pick step reads its list again", () => {
    const refused = after(setup(SIGNED_OUT), { type: "sent", action: "sign-in" }, { type: "refused", message: "No." });
    expect(setupScreenView(refused).screen?.problem).toBe("No.");
    const answered = setupReducer(refused, setup(PICK));
    expect(answered).toMatchObject({ sending: null, problem: null });
    expect(setupScreenView(answered).readList).toBe(true);
  });
});

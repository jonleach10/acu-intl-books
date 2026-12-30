// Report a Problem through its pure view model: who support is, what the report is about, that only the report on screen
// can be sent, where the focus goes after each step, and what each answer to Send to Support says. Made-up data only.

import { describe, expect, it } from "vitest";
import type { ReportPreview, ReportSent, StuckView, SupportView } from "../src/app/api";
import {
  initialReport,
  type ReportAction,
  type ReportOpened,
  reportReducer,
  type ReportState,
  reportView,
  SHOWN_REPORTS,
  TYPING_MS,
} from "../src/app/web/report-view";

const STUCK: StuckView = {
  problemId: "p1",
  sameAs: "p1",
  title: "Mark rows stopped",
  stuck: "The app couldn't reach Google.",
  kept: "What the run did is kept.",
  works: ["Everything else still works."],
  canStartAgain: true,
};
const SUPPORT: SupportView = { name: "Demo support", email: "support@example.org", problemId: "p1", unsent: [] };
const preview = (n: number, over: Partial<ReportPreview> = {}): ReportPreview => ({
  previewId: `preview-${n}`,
  reportName: `Problem report ${n}`,
  text: `The report, take ${n}\n`,
  wordsChanged: false,
  nameUnchecked: false,
  ...over,
});
const SENT: ReportSent = {
  saved: "mac-only",
  reportName: "Problem report 1",
  draft: "mailto:support%2Bdemo@example.org?subject=Problem%20report%201&body=Hello",
  message: "The report is saved on this Mac only. Open the email draft and send it.",
};

const support = (view: Partial<SupportView> = {}): ReportAction => ({
  type: "support-shown",
  view: { ...SUPPORT, ...view },
});
const problem: ReportAction = { type: "problem-read", answer: { state: "shown", view: STUCK } };
const show: ReportAction = { type: "show-pressed" };
const typed = (words: string): ReportAction => ({ type: "typed", words });
const shown = (n: number, over: Partial<ReportPreview> = {}): ReportAction => ({
  type: "preview-shown",
  n,
  preview: preview(n, over),
});
const refused = (n: number, status: number | null, message = "Take them out."): ReportAction => ({
  type: "preview-refused",
  n,
  status,
  message,
});

/** The page as it opens from the sidebar with no problem met, unless given. */
const opened = (over: Partial<ReportOpened> = {}): ReportState =>
  initialReport({ asked: null, met: null, words: "", ...over });

function after(...actions: ReportAction[]): ReportState {
  return actions.reduce(reportReducer, opened());
}
const see = (...actions: ReportAction[]) => reportView(after(...actions));
/** The page with the problem read, then the report on screen. */
const OPEN = [support(), problem, show, shown(1)];
/** The same, with words, so the report still holds something without its problem. */
const WORDED = [support(), problem, typed("Odd."), show, shown(1)];

describe("support's name and email", () => {
  it("shows both, either alone, or why there are none", () => {
    expect(see().contact).toBeNull();
    expect(see(support()).contact).toEqual({ name: "Demo support", email: "support@example.org", none: null });
    expect(see(support({ name: null })).contact).toEqual({ name: null, email: "support@example.org", none: null });
    expect(see(support({ email: null })).contact).toEqual({ name: "Demo support", email: null, none: null });
    expect(see(support({ name: null, email: null })).contact?.none).toBe(
      "The app has no name or email for support. It reads them from Settings.",
    );
  });

  it("says why it couldn't be read, with Try Again, and the admin's own words can still be sent", () => {
    const failed: ReportAction = { type: "support-failed", message: "The app didn't answer." };
    const view = see(failed, typed("Odd."));
    expect(view.problem).toEqual({ message: "The app didn't answer.", tryAgain: "Try Again" });
    expect(view.form?.show).toEqual({ label: "Show the Report", disabled: false });

    // Try Again looks for the latest problem again too.
    expect(see(failed, { type: "support-sent" }).form?.show?.disabled).toBe(true);
    expect(see(failed, { type: "support-sent" }, support()).wants).toBe("p1");
    // Once read, a failure to read it again takes nothing away.
    expect(see(support(), failed).contact?.email).toBe("support@example.org");
  });

  it("that couldn't be asked says nothing of problems: the app doesn't know whether there is one", () => {
    const failed: ReportAction = { type: "support-failed", message: "The app didn't answer." };
    expect(see(failed).form?.noProblem).toBe("Say in your words what went wrong.");
    expect(see(failed, { type: "support-sent" }, support({ problemId: null })).form?.noProblem).toBe(
      "The app has no details of a problem. Say in your words what went wrong.",
    );
  });

  it("read again while a report is on screen names no problem that the report doesn't hold", () => {
    const failed: ReportAction = { type: "support-failed", message: "The app didn't answer." };
    const open = [failed, typed("Odd."), show, shown(1)];
    const again = see(...open, { type: "support-sent" }, support());
    expect([again.form?.about, again.form?.loading, again.wants]).toEqual([null, null, null]);
    expect(again.sends).toBe("preview-1");
  });
});

describe("the problem the report is about", () => {
  const wants = (over: Partial<ReportOpened>, ...actions: ReportAction[]) =>
    reportView(actions.reduce(reportReducer, opened(over))).wants;
  const gone: ReportAction = {
    type: "problem-read",
    answer: { state: "failed", status: 404, message: "That problem isn't known any more." },
  };

  it("is the one the stuck panel's link names, else the last one a panel showed, else the server's latest", () => {
    expect(wants({ asked: "p9", met: "p8" })).toBe("p9");
    expect(wants({ asked: "p9", met: "p8" }, support())).toBe("p9");
    expect(wants({ met: "p8" })).toBe("p8");
    // Not the latest: the app may have met another by itself since.
    expect(wants({ met: "p8" }, support())).toBe("p8");
    expect(wants({}, support())).toBe("p1");
    expect(wants({}, support(), problem)).toBeNull();
  });

  it("is the server's latest when the one a panel showed is gone, whichever answer comes first", () => {
    expect(wants({ met: "p8" }, support(), gone)).toBe("p1");
    expect(wants({ met: "p8" }, gone, support())).toBe("p1");
    // The latest is that same one, or there is none: then there is nothing more to ask for.
    expect(wants({ met: "p1" }, support(), gone)).toBeNull();
    const none = [support({ problemId: null }), gone].reduce(reportReducer, opened({ met: "p8" }));
    expect(reportView(none).form).toMatchObject({ loading: null, noProblem: expect.stringContaining("isn't known") });
    const early = [gone, support({ problemId: null })].reduce(reportReducer, opened({ met: "p8" }));
    expect(reportView(early).form).toMatchObject({ loading: null, about: null });
  });

  it.each([
    ["before support is known", [gone, support()]],
    ["after", [support(), gone]],
  ])("named in the address and gone, %s, says so and leaves the admin's own words", (_when, actions) => {
    // Another problem isn't put in its place: this one was asked for by name.
    const view = reportView(actions.reduce(reportReducer, opened({ asked: "p9" })));
    expect([view.form?.loading, view.form?.about, view.wants]).toEqual([null, null, null]);
    expect(view.form?.noProblem).toBe("That problem isn't known any more. Say in your words what went wrong.");
  });

  it("shows what it is, in the report unless the admin takes it out", () => {
    const view = see(support(), problem);
    expect(view.form).toMatchObject({
      about: { title: STUCK.title, stuck: STUCK.stuck, included: true },
      noProblem: null,
      loading: null,
    });
    expect(see(support(), problem, show).ask?.body).toEqual({ problemId: "p1", words: "" });

    const without = see(support(), problem, { type: "include-pressed" }, typed("Odd."), show);
    expect(without.form?.about?.included).toBe(false);
    expect(without.ask?.body.problemId).toBeNull();
  });

  it("waits until it is known before a report can be made", () => {
    expect(see(support()).form).toMatchObject({ loading: "Loading...", show: { disabled: true } });
  });

  it("with none, asks for the admin's own words, and a report is still made", () => {
    const none = support({ problemId: null });
    expect(see(none).form?.noProblem).toBe("The app has no details of a problem. Say in your words what went wrong.");
    expect(see(none, typed("The months look odd."), show).ask?.body).toEqual({
      problemId: null,
      words: "The months look odd.",
    });
  });

  it("once gone, says so once, and leaves the admin's own words", () => {
    const message = "That problem isn't known any more.";
    expect(see(support(), gone).form?.noProblem).toBe(`${message} Say in your words what went wrong.`);
    const refusedOnce = [support(), problem, show, refused(1, 404, message)];
    expect(see(...refusedOnce).form).toMatchObject({
      refused: message,
      noProblem: null,
      about: null,
      show: { disabled: true },
      needs: "Say in your words what went wrong.",
    });
    expect(see(...refusedOnce, typed("Odd."), show).ask?.body.problemId).toBeNull();
  });

  it.each([500, null])("that couldn't be read once (%s) isn't gone: it can be read again", (status) => {
    const unread: ReportAction = { type: "problem-read", answer: { state: "failed", status, message: "No answer." } };
    const view = see(support(), unread);
    expect(view.problem).toEqual({ message: "No answer.", tryAgain: "Try Again" });
    expect(view.form).toMatchObject({ loading: null, noProblem: null, show: { disabled: true } });
    // Support is known, so it stays on screen while the problem is read again.
    const again = see(support(), unread, { type: "support-sent" });
    expect([again.wants, again.problem, again.contact?.name]).toEqual(["p1", null, "Demo support"]);
    expect(see(support(), unread, { type: "support-sent" }, problem, show).ask?.body.problemId).toBe("p1");
    // The admin's own words can be sent without it, and nothing offers to put it in that report.
    const own = see(support(), unread, typed("Odd."), show);
    expect([own.ask?.body, own.problem]).toEqual([{ problemId: null, words: "Odd." }, null]);
  });
});

describe("a report with no problem and no words", () => {
  const none = support({ problemId: null });

  it("can't be made, and the page says what it needs", () => {
    const empty = see(none, typed("  \n"));
    expect(empty.form).toMatchObject({
      show: { disabled: true },
      noProblem: expect.stringMatching(/Say in your words what went wrong\.$/),
      needs: null,
    });
    const taken = see(support(), problem, { type: "include-pressed" });
    expect(taken.form).toMatchObject({
      show: { disabled: true },
      needs: "Say in your words what went wrong, or put the problem in the report.",
    });
    for (const state of [after(none), after(support(), problem, { type: "include-pressed" })])
      expect(reportReducer(state, show)).toBe(state);
    expect(see(none, typed("Odd.")).form).toMatchObject({ show: { disabled: false }, needs: null });
    expect(see(support(), problem).form).toMatchObject({ show: { disabled: false }, needs: null });
  });

  it.each<[string, ReportAction[]]>([
    ["the last word goes", [none, typed("Odd."), show, shown(1), typed("")]],
    ["the problem goes, with no words", [support(), problem, show, shown(1), { type: "include-pressed" }]],
  ])("goes from the screen when %s, and an answer still on its way is passed over", (_what, actions) => {
    const view = see(...actions, shown(2));
    expect([view.report, view.ask, view.sends]).toEqual([null, null, null]);
    expect(view.form?.show).toEqual({ label: "Show the Report", disabled: true });
  });
});

describe("the report", () => {
  it("is asked for by Show the Report, at once, and can't be sent until it is on screen", () => {
    expect(see(support(), problem).report).toBeNull();
    const making = see(support(), problem, show);
    expect(making.ask).toMatchObject({ n: 1, afterMs: 0 });
    expect(making.report).toMatchObject({ text: null, send: { disabled: true }, progress: "Making the report..." });
    expect(making.sends).toBeNull();

    const here = see(...OPEN);
    expect(here.report).toMatchObject({
      text: "The report, take 1\n",
      old: false,
      exactly: "Exactly as it will be saved.",
      progress: null,
      send: { label: "Send to Support", disabled: false, saving: false },
    });
    expect([here.sends, here.ask, here.form?.show]).toEqual(["preview-1", null, null]);
    expect(here.status).toBe("The report is ready to send.");
  });

  it.each<[string, ReportAction]>([
    ["the words change", typed("Twice today.")],
    ["the problem is taken out", { type: "include-pressed" }],
  ])("is made again when %s, once the admin stops, and the old one can't be sent", (_what, change) => {
    const changed = see(...WORDED, change);
    expect(changed.ask).toMatchObject({ n: 2, afterMs: TYPING_MS });
    expect(changed.sends).toBeNull();
    // The old text stays so the page doesn't jump, but nothing says it is what will be saved.
    expect(changed.report).toMatchObject({
      text: "The report, take 1\n",
      old: true,
      exactly: null,
      progress: "Making the report again...",
      send: { disabled: true },
    });
    expect(reportReducer(after(...WORDED, change), { type: "send-sent" }).sending).toBe(false);
    expect(see(...WORDED, change, shown(2)).sends).toBe("preview-2");
  });

  it("passes over a preview that comes after a newer one was asked for, or after Cancel", () => {
    expect(see(support(), problem, show, typed("a"), shown(1)).sends).toBeNull();
    expect(see(support(), problem, show, typed("a"), refused(1, 422)).form?.refused).toBeNull();
    const cancelled = see(support(), problem, show, { type: "cancel-pressed" }, shown(1));
    expect([cancelled.report, cancelled.sends]).toEqual([null, null]);
  });

  it("isn't made while the admin only types: Show the Report asks for it", () => {
    expect(see(support(), problem, typed("a"), typed("ab")).ask).toBeNull();
  });

  it("isn't there when the words are refused: the server's sentence shows, and the next try can be sent", () => {
    const view = see(support(), problem, typed("de00"), show, refused(1, 422, "Your words look like bank details."));
    expect(view.form).toMatchObject({
      refused: "Your words look like bank details.",
      words: "de00",
      show: { label: "Try Again", disabled: false },
    });
    expect([view.report, view.sends, view.ask]).toEqual([null, null, null]);
    // Taking them out makes the report again by itself.
    const mended = [support(), problem, typed("de00"), show, refused(1, 422), typed("")];
    expect(see(...mended).ask?.n).toBe(2);
    expect(see(...mended, shown(2)).sends).toBe("preview-2");
  });

  it("says when the words lost something, on screen and to a screen reader", () => {
    const view = see(support(), problem, show, shown(1, { wordsChanged: true }));
    // The names are Settings', the account's, this Mac's and the user's.
    expect(view.report?.wordsChanged).toBe(
      "Some of your words were changed or left out. A report can't hold bank details, names the app knows or more than 2,000 characters.",
    );
    expect(view.status).toBe(`The report is ready to send. ${view.report?.wordsChanged}`);
  });

  it("says when the words couldn't be checked for every name, and it can still be sent", () => {
    const view = see(support(), problem, show, shown(1, { nameUnchecked: true }));
    expect(view.report?.nameUnchecked).toBe(
      "The app couldn't check your words for every name. If a person's or the program's name is there, take it out.",
    );
    expect(view.status).toBe(`The report is ready to send. ${view.report?.nameUnchecked}`);
    expect(view.sends).toBe("preview-1");
    const both = see(support(), problem, show, shown(1, { nameUnchecked: true, wordsChanged: true }));
    expect(both.status).toBe(`The report is ready to send. ${both.report?.wordsChanged} ${both.report?.nameUnchecked}`);
    expect(see(...OPEN).report?.nameUnchecked).toBeNull();
  });

  it("goes on Cancel, with the words kept and nothing to send", () => {
    const view = see(support(), problem, typed("Twice."), show, shown(1), { type: "cancel-pressed" });
    expect([view.report, view.sends, view.ask]).toEqual([null, null, null]);
    expect(view.form).toMatchObject({ words: "Twice.", show: { label: "Show the Report", disabled: false } });
  });
});

describe("Send to Support", () => {
  const sending = [...OPEN, { type: "send-sent" } as const];
  const PREVIEW = "preview-1";
  const late: ReportAction = { type: "send-late", previewId: PREVIEW };

  it("that takes too long says so, and the same report can be sent again", () => {
    const view = see(...sending, late);
    expect(view.report).toMatchObject({
      notSaved: "Saving the report is taking too long. Try again. It won't be saved twice.",
      send: { label: "Send to Support", disabled: false, saving: false },
      cancel: { disabled: false },
    });
    expect([view.sends, view.form?.locked]).toEqual([PREVIEW, false]);
    // The answer may still come.
    expect(see(...sending, late, { type: "sent", previewId: PREVIEW, sent: SENT }).sent?.reportName).toBe(
      SENT.reportName,
    );
    // An answer in time, and no late word after it.
    expect(see(...sending, { type: "sent", previewId: PREVIEW, sent: SENT }, late).sent).not.toBeNull();
  });

  it("answered late, for a report whose words have changed since, changes nothing on the page, the words included", () => {
    const changed = after(...sending, late, typed("More."));
    const refusedLate = { type: "send-refused", previewId: PREVIEW, status: 500, message: "Full." } as const;
    for (const answer of [{ type: "sent", previewId: PREVIEW, sent: SENT } as const, refusedLate, late])
      expect(reportView(reportReducer(changed, answer))).toEqual(reportView(changed));
    const done = after(...sending, late, { type: "send-sent" }, { type: "sent", previewId: PREVIEW, sent: SENT });
    expect(reportView(reportReducer(done, refusedLate))).toEqual(reportView(done));
  });

  describe("that is still under way when the page stops waiting", () => {
    const sent: ReportAction = { type: "sent", previewId: PREVIEW, sent: SENT };
    const cancel: ReportAction = { type: "cancel-pressed" };

    it("shows as saved when the answer comes after Cancel", () => {
      const view = see(...sending, late, cancel, sent);
      expect([view.sent?.reportName, view.form, view.focus?.at]).toEqual([SENT.reportName, null, "sent"]);
    });

    it("is shown again by Show the Report, and not made again, so the same report is never saved twice", () => {
      const again = see(...sending, late, cancel, show);
      expect([again.sends, again.ask, again.report?.text]).toEqual([PREVIEW, null, "The report, take 1\n"]);
      // Words typed and taken back are the same report too.
      expect(see(...sending, late, typed("a"), typed("")).sends).toBe(PREVIEW);
      expect(see(...sending, late, typed("a")).ask?.n).toBe(2);
    });

    it("is made again once the server has refused it, or no longer knows it", () => {
      const refusal = { type: "send-refused", previewId: PREVIEW, message: "Again." } as const;
      for (const status of [404, 422])
        expect(see(...sending, late, { type: "send-sent" }, { ...refusal, status }).ask?.n).toBe(2);
      expect(see(...sending, late, cancel, { ...refusal, status: 500 }, show).ask).not.toBeNull();
    });
  });

  describe("and the page left and opened again", () => {
    const left: ReportAction = { type: "left" };
    const back: ReportAction = { type: "opened", asked: null, met: null };
    const sent: ReportAction = { type: "sent", previewId: PREVIEW, sent: SENT };

    it("shows the report as saving, then as saved", () => {
      const saving = see(...sending, left, back);
      expect([saving.report?.send.saving, saving.report?.text, saving.form?.locked, saving.sends]).toEqual([
        true,
        "The report, take 1\n",
        true,
        null,
      ]);
      expect(see(...sending, left, back, sent).sent?.reportName).toBe(SENT.reportName);
    });

    it("shows what the answer was when it came in between: saved, refused or late", () => {
      expect(see(...sending, left, sent, back).sent?.reportName).toBe(SENT.reportName);
      expect(see(...sending, left, late, back).report?.notSaved).toMatch(/^Saving the report is taking too long\./);
      const full = { type: "send-refused", previewId: PREVIEW, status: 500, message: "Full." } as const;
      expect(see(...sending, left, full, back).report?.notSaved).toBe("Full.");
    });

    it("starts a new report the time after, with no words of the one that was saved", () => {
      const view = see(...sending, left, sent, back, left, back);
      expect([view.sent, view.form?.words, view.form?.loading]).toEqual([null, "", "Loading..."]);
    });

    it("keeps the words when no save is under way, and nothing else", () => {
      const view = see(...OPEN, typed("Twice."), left, { type: "opened", asked: "p9", met: null });
      expect([view.form?.words, view.report, view.wants, view.focus?.at]).toEqual(["Twice.", null, "p9", "title"]);
    });

    it("keeps words typed since a save that took too long, which its answer doesn't clear", () => {
      const view = see(...WORDED, { type: "send-sent" }, late, typed("Odd. And more."), left, sent, back);
      expect([view.form?.words, view.sent]).toEqual(["Odd. And more.", null]);
    });
  });

  it("says it is saving, and nothing can change or be sent twice while it is", () => {
    const view = see(...sending);
    expect(view.report).toMatchObject({
      send: { label: "Saving...", disabled: false, saving: true },
      cancel: { disabled: true },
      progress: "Saving the report. This can take half a minute.",
    });
    expect([view.sends, view.form?.locked]).toEqual([null, true]);
    const state = after(...sending);
    for (const action of [typed("Late."), { type: "include-pressed" }, { type: "cancel-pressed" }] as const)
      expect(reportReducer(state, action)).toBe(state);
  });

  it("then says where the report is, with its name, the draft and the address the draft goes to", () => {
    const view = see(...sending, { type: "sent", previewId: "preview-1", sent: SENT });
    expect(view.sent).toEqual({
      message: SENT.message,
      failed: false,
      reportName: "Problem report 1",
      draft: { href: SENT.draft, email: "support+demo@example.org" },
      // An app that can't save reports in Google Drive has no Send Again.
      again: null,
      progress: null,
    });
    expect([view.form, view.report, view.sends, view.status]).toEqual([null, null, null, null]);
  });

  it("offers no draft when there is none, and says what the server says to do", () => {
    const message = "The report is saved on this Mac only. Tell support the report's name.";
    const view = see(...sending, { type: "sent", previewId: "preview-1", sent: { ...SENT, draft: null, message } });
    expect(view.sent).toMatchObject({ message, reportName: "Problem report 1", draft: null });
  });

  it.each([404, 422])("on a %i makes the report again, and the server's sentence stays above it", (status) => {
    const message = "Look at the report again, then send it.";
    const again = [...sending, { type: "send-refused", previewId: "preview-1", status, message } as const];
    expect(see(...again).ask).toMatchObject({ n: 2, afterMs: 0 });
    expect(see(...again).sends).toBeNull();
    const view = see(...again, shown(2));
    expect(view.report).toMatchObject({ lookAgain: message, notSaved: null, text: "The report, take 2\n" });
    expect(view.sends).toBe("preview-2");
    expect(see(...again, shown(2), typed("a")).report?.lookAgain).toBeNull();
  });

  it.each([500, null])("on a failure to save (%s) keeps the same report to send again", (status) => {
    const view = see(...sending, {
      type: "send-refused",
      previewId: "preview-1",
      status,
      message: "This Mac's disk is full.",
    });
    expect(view.report).toMatchObject({
      notSaved: "This Mac's disk is full.",
      lookAgain: null,
      send: { saving: false },
    });
    expect([view.sends, view.ask]).toEqual(["preview-1", null]);
  });
});

describe("the focus after each step", () => {
  const at = (...actions: ReportAction[]) => see(...actions).focus?.at ?? null;

  it("starts at the title from the stuck panel, and stays in the sidebar from there", () => {
    expect(reportView(opened({ asked: "p1" })).focus?.at).toBe("title");
    expect(at()).toBeNull();
    expect(reportView(opened({ met: "p1", words: "Odd." })).focus).toBeNull();
  });

  it("goes to the report, back to Show the Report on Cancel, and to where the report is once sent", () => {
    expect(at(support(), problem, show)).toBe("report");
    expect(at(...OPEN, { type: "cancel-pressed" })).toBe("show");
    expect(at(...OPEN, { type: "send-sent" }, { type: "sent", previewId: "preview-1", sent: SENT })).toBe("sent");
    expect(
      at(
        ...OPEN,
        { type: "send-sent" },
        { type: "send-refused", previewId: "preview-1", status: 404, message: "Again." },
      ),
    ).toBe("report");
  });

  it("goes to the words when they are refused, and to Try Again for anything else", () => {
    expect(at(support(), problem, show, refused(1, 422))).toBe("words");
    expect(at(support(), problem, show, refused(1, 500))).toBe("show");
  });

  it("goes to the title on Try Again, whose button goes", () => {
    const unread: ReportAction = {
      type: "problem-read",
      answer: { state: "failed", status: 500, message: "No answer." },
    };
    expect(at(support(), unread, { type: "support-sent" })).toBe("title");
    expect(at({ type: "support-failed", message: "No answer." }, { type: "support-sent" })).toBe("title");
  });

  it("never moves while the admin types", () => {
    const typing = after(...OPEN, typed("a"));
    for (const answer of [shown(2), refused(2, 422), refused(2, 500)])
      expect(reportReducer(typing, answer).focus).toBe(typing.focus);
  });
});

describe("the reports on this Mac", () => {
  const names = (n: number) => Array.from({ length: n }, (_, i) => `Problem report ${n - i}`);

  const listed = (...actions: ReportAction[]) => see(...actions).onThisMac?.reports.map((r) => r.name);

  it("are listed newest first, with the rest behind Show All", () => {
    expect(see(support()).onThisMac).toBeNull();
    const few = support({ unsent: names(SHOWN_REPORTS) });
    expect(listed(few)).toEqual(names(SHOWN_REPORTS));
    expect(see(few).onThisMac).toMatchObject({ all: null, revealed: null });
    const many = support({ unsent: names(1200) });
    expect(listed(many)).toEqual(names(1200).slice(0, SHOWN_REPORTS));
    expect(see(many).onThisMac).toMatchObject({ all: "Show All 1,200", revealed: null });
    const all = see(many, { type: "all-reports-pressed" });
    expect(all.onThisMac?.reports).toHaveLength(1200);
    // Show All is gone, so the focus goes to the first report it revealed.
    expect([all.onThisMac?.revealed, all.focus?.at]).toEqual([names(1200)[SHOWN_REPORTS], "revealed"]);
  });

  it("have no Send Again in an app that can't save them in Google Drive, and the note says what to do", () => {
    const list = see(support({ unsent: names(1) })).onThisMac;
    expect(list?.reports).toEqual([
      { name: "Problem report 1", message: null, failed: false, draft: null, again: null },
    ]);
    expect(list?.note).toMatch(/^These are saved on this Mac only, .* Tell support the name of any/);
  });
});

describe("Send Again", () => {
  const TWO = support({ unsent: ["Problem report 2", "Problem report 1"], sendAgain: true });
  const ONE = "Problem report 1";
  const DRAFT = "mailto:support@example.org?subject=Problem%20report%201&body=Drive";
  const IN_DRIVE: ReportSent = {
    saved: "drive",
    reportName: ONE,
    draft: DRAFT,
    message: "The report is saved for support in Google Drive.",
  };
  const OFFLINE: ReportSent = {
    saved: "mac-only",
    sendAgain: true,
    reportName: ONE,
    draft: SENT.draft,
    message: "The report is saved on this Mac. Send it again when you're online.",
  };
  const press = (n = 1, reportName = ONE): ReportAction => ({ type: "again-sent", n, reportName });
  const answer = (sent: ReportSent, n = 1): ReportAction => ({
    type: "again-answered",
    n,
    reportName: sent.reportName,
    sent,
  });
  const late = (n = 1): ReportAction => ({ type: "again-late", n, reportName: ONE });
  const failed = (status: number | null, n = 1): ReportAction => ({
    type: "again-refused",
    n,
    reportName: ONE,
    status,
    message: "It didn't work.",
  });
  const row = (view: ReturnType<typeof see>, name = ONE) => view.onThisMac?.reports.find((r) => r.name === name);
  const READY = { label: "Send Again", disabled: false, saving: false };

  describe("in the list", () => {
    it("is on every report, and the note says why", () => {
      const view = see(TWO);
      expect(view.onThisMac?.reports.map((r) => r.again)).toEqual([READY, READY]);
      expect(view.onThisMac?.note).toBe("Support can't open a report until it's saved in Google Drive.");
      expect(view.nextAgain).toBe(1);
    });

    it("sends one at a time: the button keeps the focus, and the other waits", () => {
      const view = see(TWO, press());
      const said = "Saving the report in Google Drive. This can take half a minute.";
      expect(row(view)).toMatchObject({
        again: { label: "Sending...", disabled: false, saving: true },
        message: said,
        failed: false,
      });
      expect(row(view, "Problem report 2")?.again).toEqual({ ...READY, disabled: true });
      expect([view.againStatus, view.nextAgain]).toEqual([said, null]);
      const state = after(TWO, press());
      expect(reportReducer(state, press(2, "Problem report 2"))).toBe(state);
    });

    it("that saved it in Drive says so in its row, with the new draft, and the row stays where it is", () => {
      const view = see(TWO, press(), answer(IN_DRIVE));
      expect(view.onThisMac?.reports.map((r) => r.name)).toEqual(["Problem report 2", ONE]);
      expect(row(view)).toEqual({
        name: ONE,
        message: IN_DRIVE.message,
        failed: false,
        draft: { href: DRAFT, email: "support@example.org" },
        again: null,
      });
      expect([view.againStatus, view.nextAgain]).toEqual([IN_DRIVE.message, 2]);
      expect(row(view, "Problem report 2")?.again).toEqual(READY);
    });

    it("keeps that answer to read when the list is read again without it", () => {
      const again = [TWO, press(), answer(IN_DRIVE)];
      const less = see(...again, support({ unsent: ["Problem report 2"], sendAgain: true }));
      expect(less.onThisMac?.reports.map((r) => r.name)).toEqual([ONE, "Problem report 2"]);
      const none = see(...again, support({ sendAgain: true }));
      expect(none.onThisMac?.reports).toMatchObject([{ name: ONE, message: IN_DRIVE.message }]);
    });

    it("that didn't get there says why, and can be pressed again", () => {
      const view = see(TWO, press(), answer(OFFLINE));
      // One thing to do next: not the draft too.
      expect(row(view)).toMatchObject({ message: OFFLINE.message, failed: true, again: READY, draft: null });
      expect(view.againStatus).toBeNull();
      // The old reason goes while it is tried again.
      expect(row(see(TWO, press(), answer(OFFLINE), press(2)))).toMatchObject({
        failed: false,
        message: expect.stringMatching(/^Saving the report in Google Drive\./),
      });
    });

    it("isn't offered for a report that can't go there, or that is gone from this Mac", () => {
      const message = "The report is saved on this Mac. Something in it can't go in Google Drive.";
      const never = see(TWO, press(), answer({ ...OFFLINE, sendAgain: false, message }));
      expect(row(never)).toMatchObject({ message, failed: true, again: null, draft: { href: SENT.draft } });
      expect(row(see(TWO, press(), failed(404)))).toMatchObject({ message: "It didn't work.", again: null });
      for (const status of [500, null])
        expect(row(see(TWO, press(), failed(status)))).toMatchObject({ failed: true, again: READY });
    });

    it("isn't offered for a report the server says goes by email only: its draft is, with the reason, and no alert", () => {
      const message = "The report is saved on this Mac. It may be from another tool spreadsheet.";
      const emailOnly = [{ reportName: ONE, draft: SENT.draft, message }];
      const view = see(support({ unsent: ["Problem report 2", ONE], sendAgain: true, emailOnly }));
      expect(row(view)).toEqual({
        name: ONE,
        message,
        failed: false,
        again: null,
        draft: { href: SENT.draft, email: "support+demo@example.org" },
      });
      expect(row(view, "Problem report 2")).toMatchObject({ message: null, again: READY, draft: null });
      // Nor does an answer from before the change of spreadsheet still say to send it again, with no button for it.
      const before = see(TWO, press(), answer(OFFLINE), support({ unsent: [ONE], sendAgain: true, emailOnly }));
      expect(row(before)).toEqual(row(view));
    });

    it("that takes too long can be pressed again, and an answer that comes late still counts", () => {
      const view = see(TWO, press(), late());
      expect(row(view)).toMatchObject({
        message: "Google Drive is taking too long. Send the report again. It won't be saved twice.",
        failed: true,
        again: READY,
      });
      expect(row(see(TWO, press(), late(), answer(IN_DRIVE)))?.message).toBe(IN_DRIVE.message);
      expect(row(see(TWO, press(), late(), answer(OFFLINE)))?.message).toBe(OFFLINE.message);
    });

    it("pressed again passes over the first try's failure, but not that it got there", () => {
      const twice = [TWO, press(), late(), press(2)];
      for (const old of [answer(OFFLINE), failed(500), late()]) expect(see(...twice, old)).toEqual(see(...twice));
      const there = after(...twice, answer(IN_DRIVE));
      expect(row(reportView(there))).toMatchObject({ message: IN_DRIVE.message, again: null });
      for (const second of [answer(OFFLINE, 2), late(2), failed(null, 2)])
        expect(reportReducer(there, second)).toBe(there);
    });

    it("moves the focus to the report's name only when the button that had it is gone", () => {
      const view = see(TWO, press(), answer(IN_DRIVE));
      expect([view.focus, view.onThisMac?.answered]).toEqual([{ n: 1, at: "answered", ifLost: true }, ONE]);
    });
  });

  describe("for the report just sent", () => {
    const send: ReportAction = { type: "send-sent" };
    const sent = (answered: ReportSent) =>
      [TWO, problem, show, shown(1), send, { type: "sent", previewId: "preview-1", sent: answered }] as const;
    const card = sent(OFFLINE);

    it("is on its card, beside the draft, and the list leaves that report out", () => {
      const view = see(...card);
      expect(view.sent).toEqual({
        message: OFFLINE.message,
        failed: false,
        reportName: ONE,
        draft: { href: SENT.draft, email: "support+demo@example.org" },
        again: READY,
        progress: null,
      });
      expect(view.onThisMac?.reports.map((r) => r.name)).toEqual(["Problem report 2"]);
      // With no other report on this Mac there is no list.
      expect(see(...card, support({ unsent: [ONE], sendAgain: true })).onThisMac).toBeNull();
    });

    it("isn't there once the report is in Drive, or when it can't go there", () => {
      expect(see(...sent(IN_DRIVE)).sent?.again).toBeNull();
      expect(see(...sent({ ...OFFLINE, sendAgain: false })).sent?.again).toBeNull();
    });

    it("says it is sending, then what came of it, with the draft that says where the report is now", () => {
      const sending = see(...card, press());
      expect(sending.sent).toMatchObject({
        again: { label: "Sending...", saving: true },
        progress: "Saving the report in Google Drive. This can take half a minute.",
      });
      const done = see(...card, press(), answer(IN_DRIVE));
      expect(done.sent).toMatchObject({
        message: IN_DRIVE.message,
        failed: false,
        draft: { href: DRAFT },
        again: null,
        progress: null,
      });
      expect(done.focus).toMatchObject({ at: "sent", ifLost: true });
      // In Drive with no address for support: the old draft would say that it is on this Mac only.
      expect(see(...card, press(), answer({ ...IN_DRIVE, draft: null })).sent?.draft).toBeNull();
    });

    it("keeps the draft it had when nobody answered", () => {
      for (const none of [late(), failed(null)])
        expect(see(...card, press(), none).sent).toMatchObject({
          failed: true,
          draft: { href: SENT.draft },
          again: READY,
        });
    });
  });

  describe("and the page left and opened again", () => {
    const left: ReportAction = { type: "left" };
    const back: ReportAction = { type: "opened", asked: null, met: null };

    it("still shows the report as being sent, and then what came of it", () => {
      expect(row(see(TWO, press(), left, back, TWO))?.again?.saving).toBe(true);
      expect(row(see(TWO, press(), left, answer(IN_DRIVE), back, support({ sendAgain: true })))?.message).toBe(
        IN_DRIVE.message,
      );
    });

    it("shows no answer that was read before, and never takes a new try for an old one", () => {
      const again = after(TWO, press(), answer(OFFLINE), left, back, TWO);
      expect(row(reportView(again))).toMatchObject({ message: null, again: READY });
      expect(reportView(again).nextAgain).toBe(2);
    });
  });
});

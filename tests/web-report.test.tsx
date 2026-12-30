// Report a Problem and the stuck panel in the browser's place (jsdom): what each click asks the server for, that nothing
// is sent without Send to Support, that the draft opens only when the admin clicks it, and where the panel shows. What
// they say is report-view.ts's and stuck-view.ts's, tested on Node. Made-up data only.

import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ReportPreview, ReportSent, RunEvent, StuckView, SupportView } from "../src/app/api";
import { App, PAGES } from "../src/app/web/App";
import { SEND_LATE_MS } from "../src/app/web/report-view";
import { NO_ITEMS } from "./helpers/items-view";

const stuck = (problemId: string, title: string): StuckView => ({
  problemId,
  sameAs: problemId,
  title,
  stuck: `${title}, and why.`,
  kept: "What the run did is kept.",
  works: ["Everything else still works."],
  canStartAgain: true,
});
const SUPPORT: SupportView = {
  name: "Demo support",
  email: "support@example.org",
  problemId: "latest",
  unsent: [],
};
const SENT: ReportSent = {
  saved: "mac-only",
  reportName: "Problem report 1",
  draft: "mailto:support@example.org?subject=Problem%20report%201",
  message: "The report is saved on this Mac only. Open the email draft and send it.",
};
const PREVIEW = "/api/problems/report/preview";
const SEND = "/api/problems/report/send";

type Answer = (body: unknown) => Response | Promise<Response>;
let answers: Record<string, Answer>;
let asked: { path: string; method: string; body: unknown }[];
let previews: number;

beforeEach(() => {
  asked = [];
  previews = 0;
  answers = {
    "/api/setup": () => Response.json({ step: "ready" }),
    "/api/about": () => Response.json({ version: "0.1.0", update: null, unreachable: false }),
    "/api/lock": () => Response.json({ state: "free" }),
    "/api/runs/current": () => Response.json(null),
    "/api/amazon": () => Response.json({ state: "signed-in", runRefused: null }),
    "/api/months": () =>
      Response.json({
        sheet: "test copy",
        readOn: "02.11.2026",
        year: null,
        months: [],
        items: NO_ITEMS,
        finishedYears: [],
      }),
    "/api/support": () => Response.json(SUPPORT),
    "/api/problems/latest": () => Response.json(stuck("latest", "The latest problem")),
    "/api/problems/asked": () => Response.json(stuck("asked", "The problem asked about")),
    [PREVIEW]: (body) => {
      previews++;
      const { words, problemId } = body as { words: string; problemId: string | null };
      return Response.json({
        previewId: `preview-${previews}`,
        reportName: `Problem report ${previews}`,
        text: `Take ${previews} about ${problemId}: ${words}`,
        wordsChanged: false,
        nameUnchecked: false,
      } satisfies ReportPreview);
    },
    [SEND]: () => Response.json(SENT),
  };
  vi.stubGlobal(
    "fetch",
    vi.fn(async (path: string, init?: RequestInit) => {
      const body = typeof init?.body === "string" ? (JSON.parse(init.body) as unknown) : undefined;
      asked.push({ path, method: init?.method ?? "GET", body });
      const answer = answers[path];
      if (answer === undefined) throw new Error(`Nothing answers ${path}`);
      return answer(body);
    }),
  );
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  window.history.replaceState(null, "", "/");
});

const bodies = (path: string) => asked.filter((a) => a.path === path).map((a) => a.body);
const button = (name: string) => screen.findByRole<HTMLButtonElement>("button", { name });
const open = (address = "/report-a-problem") => {
  window.history.replaceState(null, "", address);
  render(<App />);
};
/** The browser's Back, to this address. */
const back = (address: string) =>
  act(() => {
    window.history.replaceState(null, "", address);
    window.dispatchEvent(new PopStateEvent("popstate"));
  });
/** Show the Report, once the problem has been read. */
const showReport = async (user: ReturnType<typeof userEvent.setup>) => {
  await screen.findByText(/, and why\.$/);
  await user.click(await button("Show the Report"));
};

describe("the sidebar", () => {
  it("has every page, each at its own address, from the one list", async () => {
    open();
    await screen.findByRole("heading", { name: "Report a Problem" });
    const links = within(screen.getByRole("complementary", { name: "Main" })).getAllByRole("link");
    expect(links.map((l) => [l.textContent, l.getAttribute("href")])).toEqual([
      ["Months", "/"],
      ["Receipts", "/receipts"],
      ["Cash", "/cash"],
      ["Bank Import", "/bank-import"],
      ["Runs", "/runs"],
      ["Rules", "/rules"],
      ["Report a Problem", "/report-a-problem"],
      ["Settings", "/settings"],
    ]);
    expect(links.map((l) => l.textContent)).toEqual(PAGES.map((p) => p.name));
    expect(links[6]!.getAttribute("aria-current")).toBe("page");
  });
});

describe("Report a Problem", () => {
  it("shows the report before Send to Support can be clicked", async () => {
    const user = userEvent.setup();
    let answer!: (res: Response) => void;
    answers[PREVIEW] = () => new Promise((resolve) => (answer = resolve));
    open();
    expect(await screen.findByText("support@example.org")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Send to Support" })).toBeNull();

    await showReport(user);
    const send = await button("Send to Support");
    expect(send.disabled).toBe(true);
    expect(bodies(SEND)).toEqual([]);
    await waitFor(() => expect(bodies(PREVIEW)).toEqual([{ problemId: "latest", words: "" }]));

    const text = "Problem report v1\nIn your words:\n  Two  spaces kept.\n";
    await act(async () =>
      answer(
        Response.json({
          previewId: "x",
          reportName: "Problem report x",
          text,
          wordsChanged: false,
          nameUnchecked: false,
        }),
      ),
    );

    // The text is on screen to the byte.
    expect(screen.getByRole("region", { name: "The Report" }).querySelector("pre")!.textContent).toBe(text);
    expect(send.disabled).toBe(false);
  });

  it("sends the preview's ID and nothing else, once, and then offers the draft without opening it", async () => {
    const user = userEvent.setup();
    let answer!: (res: Response) => void;
    answers[SEND] = () => new Promise((resolve) => (answer = resolve));
    const left = vi.spyOn(window, "open").mockReturnValue(null);
    const clicked = vi.spyOn(HTMLAnchorElement.prototype, "click");
    open();
    await showReport(user);
    await screen.findByText(/^Take 1/);

    await user.click(await button("Send to Support"));
    // It can take seconds: the button says so, keeps the focus and sends nothing more.
    const saving = await button("Saving...");
    expect(document.activeElement).toBe(saving);
    await user.click(saving);
    expect(bodies(SEND)).toEqual([{ previewId: "preview-1" }]);
    await act(async () => answer(Response.json(SENT)));

    const region = within(await screen.findByRole("region", { name: "The Report Is Saved" }));
    expect(document.activeElement).toBe(region.getByRole("heading"));
    expect(region.getByText(SENT.message)).toBeTruthy();
    expect(region.getByText("Problem report 1")).toBeTruthy();
    expect(region.getByText("support@example.org")).toBeTruthy();
    const draft = region.getByRole("link", { name: "Open Email Draft" });
    expect(draft.getAttribute("href")).toBe(SENT.draft);
    // Nothing opened it, and nothing says an email went.
    expect([left.mock.calls, clicked.mock.calls, window.location.pathname]).toEqual([[], [], "/report-a-problem"]);
    expect(document.body.textContent).not.toMatch(/email (was|is|has been) sent/i);
    vi.restoreAllMocks();
  });

  it("lists the new report among those on this Mac once it is sent", async () => {
    const user = userEvent.setup();
    open();
    await showReport(user);
    await screen.findByText(/^Take 1/);
    expect(screen.queryByText("Reports on This Mac")).toBeNull();
    answers["/api/support"] = () => Response.json({ ...SUPPORT, unsent: ["Problem report 1"] });
    await user.click(await button("Send to Support"));
    const list = await screen.findByRole("region", { name: "Reports on This Mac" });
    expect(within(list).getByText("Problem report 1")).toBeTruthy();
  });

  it("offers no draft when the server gives none", async () => {
    const user = userEvent.setup();
    answers[SEND] = () => Response.json({ ...SENT, draft: null, message: "Tell support the report's name." });
    open();
    await showReport(user);
    await screen.findByText(/^Take 1/);
    await user.click(await button("Send to Support"));
    expect(await screen.findByText("Tell support the report's name.")).toBeTruthy();
    expect(screen.queryByRole("link", { name: "Open Email Draft" })).toBeNull();
  });

  it("sends nothing on Cancel, and keeps the words", async () => {
    const user = userEvent.setup();
    open();
    const words = await screen.findByRole<HTMLTextAreaElement>("textbox", { name: "In Your Words" });
    await user.type(words, "Twice today.");
    await showReport(user);
    await screen.findByText(/^Take 1/);

    await user.click(await button("Cancel"));

    expect(screen.queryByRole("region", { name: "The Report" })).toBeNull();
    expect(document.activeElement).toBe(await button("Show the Report"));
    expect(words.value).toBe("Twice today.");
    expect(bodies(SEND)).toEqual([]);
  });

  it("makes the report again when the words change, once the typing stops, and sends only the new one", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    open();
    await showReport(user);
    await screen.findByText("Take 1 about latest:");

    await user.type(screen.getByRole("textbox", { name: "In Your Words" }), "Twice today.");
    const send = await button("Send to Support");
    expect(send.disabled).toBe(true);
    expect(bodies(PREVIEW)).toHaveLength(1);

    await act(() => vi.advanceTimersByTimeAsync(1_000));

    // One preview for all that was typed.
    expect(bodies(PREVIEW)).toEqual([
      { problemId: "latest", words: "" },
      { problemId: "latest", words: "Twice today." },
    ]);
    expect(screen.getByText("Take 2 about latest: Twice today.")).toBeTruthy();
    expect(document.activeElement).toBe(screen.getByRole("textbox", { name: "In Your Words" }));
    await user.click(send);
    expect(bodies(SEND)).toEqual([{ previewId: "preview-2" }]);
  });

  it("says over the report when the words couldn't be checked for every name", async () => {
    const user = userEvent.setup();
    const made = answers[PREVIEW]!;
    answers[PREVIEW] = async (body) => Response.json({ ...(await (await made(body)).json()), nameUnchecked: true });
    open();
    await showReport(user);
    await screen.findByText(/^Take 1/);
    const region = within(screen.getByRole("region", { name: "The Report" }));
    expect(region.getByText(/^The app couldn't check your words for every name\./)).toBeTruthy();
    expect((await button("Send to Support")).disabled).toBe(false);
  });

  it("shows the server's sentence for words with bank details, beside them, and sends nothing", async () => {
    const user = userEvent.setup();
    const error = "Your words look like they hold bank details. Take them out and try again.";
    answers[PREVIEW] = () => Response.json({ error }, { status: 422 });
    open();
    const words = await screen.findByRole("textbox", { name: "In Your Words" });
    await user.type(words, "de00");
    await showReport(user);

    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toBe(error);
    expect(words.getAttribute("aria-describedby")?.split(" ")).toContain(alert.id);
    expect(document.activeElement).toBe(words);
    expect(screen.queryByRole("button", { name: "Send to Support" })).toBeNull();
    expect(bodies(SEND)).toEqual([]);
  });

  it.each([404, 422])("looks at the report again after a %i, then sends the new one", async (status) => {
    const user = userEvent.setup();
    answers[SEND] = () => Response.json({ error: "Look at it again, then send it." }, { status });
    open();
    await showReport(user);
    await screen.findByText(/^Take 1/);
    await user.click(await button("Send to Support"));

    expect(await screen.findByText(/^Take 2/)).toBeTruthy();
    expect(screen.getByRole("alert").textContent).toBe("Look at it again, then send it.");
    expect(document.activeElement).toBe(screen.getByRole("heading", { name: "The Report" }));
    answers[SEND] = () => Response.json(SENT);
    await user.click(await button("Send to Support"));
    expect(await screen.findByRole("heading", { name: "The Report Is Saved" })).toBeTruthy();
    expect(bodies(SEND)).toEqual([{ previewId: "preview-1" }, { previewId: "preview-2" }]);
  });

  it("with no problem still sends a report in the admin's own words", async () => {
    const user = userEvent.setup();
    answers["/api/support"] = () => Response.json({ ...SUPPORT, problemId: null });
    open();
    expect(await screen.findByText(/^The app has no details of a problem\./)).toBeTruthy();
    await user.type(screen.getByRole("textbox", { name: "In Your Words" }), "The months look odd.");
    await user.click(await button("Show the Report"));
    await screen.findByText(/^Take 1/);
    await user.click(await button("Send to Support"));
    expect(await screen.findByRole("heading", { name: "The Report Is Saved" })).toBeTruthy();
    expect(bodies(PREVIEW)).toEqual([{ problemId: null, words: "The months look odd." }]);
  });

  it("with no problem and no words can't make a report, and says why beside the button", async () => {
    const user = userEvent.setup();
    answers["/api/support"] = () => Response.json({ ...SUPPORT, problemId: null });
    open();
    await screen.findByText(/^The app has no details of a problem/);
    const why = () =>
      button("Show the Report").then((b) => [b.disabled, document.getElementById(b.getAttribute("aria-describedby")!)]);
    const [disabled, text] = await why();
    expect([disabled, (text as HTMLElement).textContent]).toEqual([
      true,
      "The app has no details of a problem. Say in your words what went wrong.",
    ]);
    await user.type(screen.getByRole("textbox", { name: "In Your Words" }), "Odd.");
    expect((await button("Show the Report")).disabled).toBe(false);
  });

  it("with the problem taken out and no words says what it needs", async () => {
    const user = userEvent.setup();
    open();
    await user.click(await screen.findByRole("checkbox", { name: "Put this problem in the report" }));
    const show = await button("Show the Report");
    expect(show.disabled).toBe(true);
    expect(document.getElementById(show.getAttribute("aria-describedby")!)!.textContent).toBe(
      "Say in your words what went wrong, or put the problem in the report.",
    );
    expect(bodies(PREVIEW)).toEqual([]);
  });

  it("keeps the words while the admin looks at another page, until the report is sent", async () => {
    const user = userEvent.setup();
    const words = () => screen.findByRole<HTMLTextAreaElement>("textbox", { name: "In Your Words" });
    const lookAround = async () => {
      await user.click(screen.getByRole("link", { name: "Months" }));
      await screen.findByRole("heading", { name: "Months", level: 1 });
      await user.click(screen.getByRole("link", { name: "Report a Problem" }));
    };
    open();
    await user.type(await words(), "A long account of it.");
    await lookAround();
    expect((await words()).value).toBe("A long account of it.");
    // In the page's memory only.
    expect([localStorage.length, sessionStorage.length, window.location.search]).toEqual([0, 0, ""]);

    await showReport(user);
    await screen.findByText(/^Take 1/);
    await user.click(await button("Send to Support"));
    await screen.findByRole("heading", { name: "The Report Is Saved" });
    await lookAround();
    expect((await words()).value).toBe("");
  });

  describe("while a report is saved", () => {
    let answer: (res: Response) => void;
    const goTo = (page: string) =>
      within(screen.getByRole("complementary", { name: "Main" })).getByRole("link", { name: page });
    /** The page with a report on its way to be saved. */
    const saving = async (address?: string) => {
      const user = userEvent.setup();
      answers[SEND] = () => new Promise((resolve) => (answer = resolve));
      open(address);
      await user.type(await screen.findByRole("textbox", { name: "In Your Words" }), "Odd.");
      await showReport(user);
      await screen.findByText(/^Take 1/);
      await user.click(await button("Send to Support"));
      return user;
    };
    const savedOnce = async () => {
      expect(await screen.findByRole("heading", { name: "The Report Is Saved" })).toBeTruthy();
      expect(bodies(SEND)).toEqual([{ previewId: "preview-1" }]);
      expect(bodies(PREVIEW)).toHaveLength(1);
    };

    it("shows it as saving when the admin looks at another page and comes back, then as saved", async () => {
      const user = await saving();
      await user.click(goTo("Months"));
      await user.click(goTo("Report a Problem"));
      await user.click(await button("Saving..."));
      expect(screen.getByRole<HTMLTextAreaElement>("textbox").readOnly).toBe(true);
      await act(async () => answer(Response.json(SENT)));
      await savedOnce();
    });

    it("shows it as saved when that came while the admin was away, and is a new page the time after", async () => {
      const user = await saving();
      await user.click(goTo("Months"));
      await act(async () => answer(Response.json(SENT)));
      await user.click(goTo("Report a Problem"));
      await savedOnce();
      await user.click(goTo("Months"));
      await user.click(goTo("Report a Problem"));
      expect((await screen.findByRole<HTMLTextAreaElement>("textbox")).value).toBe("");
    });

    it("shows it as saving also when Back opens the page on another problem", async () => {
      await saving("/report-a-problem?problem=asked");
      back("/report-a-problem");
      expect(await button("Saving...")).toBeTruthy();
      await act(async () => answer(Response.json(SENT)));
      await savedOnce();
    });
  });

  it("passes over an answer for the page as it was before the admin left it", async () => {
    let late!: (res: Response) => void;
    answers["/api/problems/asked"] = () => new Promise((resolve) => (late = resolve));
    open("/report-a-problem?problem=asked");
    await screen.findByRole("textbox", { name: "In Your Words" });
    await waitFor(() => expect(bodies("/api/problems/asked")).toHaveLength(1));
    back("/report-a-problem");
    await act(async () => late(Response.json(stuck("asked", "The problem asked about"))));
    expect(await screen.findByText("The latest problem, and why.")).toBeTruthy();
    expect(screen.queryByText("The problem asked about, and why.")).toBeNull();
  });

  it("offers to read a problem again that couldn't be read once, and then puts it in the report", async () => {
    const user = userEvent.setup();
    const read = answers["/api/problems/latest"]!;
    answers["/api/problems/latest"] = () => Response.json({ error: "Something went wrong." }, { status: 500 });
    open();
    expect((await screen.findByRole("alert")).textContent).toBe("Something went wrong.");
    answers["/api/problems/latest"] = read;
    (await button("Try Again")).focus();
    await user.keyboard("{Enter}");
    // The button is gone, so the keyboard is where the page starts.
    expect(document.activeElement).toBe(screen.getByRole("heading", { name: "Report a Problem" }));
    await showReport(user);
    await screen.findByText(/^Take 1/);
    expect(screen.queryByRole("alert")).toBeNull();
    expect(bodies(PREVIEW)).toEqual([{ problemId: "latest", words: "" }]);
  });

  it("after a send that takes too long says so, and the same report can be sent again", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    answers[SEND] = () => new Promise(() => {});
    open();
    await showReport(user);
    await screen.findByText(/^Take 1/);
    await user.click(await button("Send to Support"));
    await act(() => vi.advanceTimersByTimeAsync(SEND_LATE_MS - 1_000));
    expect((await button("Cancel")).disabled).toBe(true);
    await act(() => vi.advanceTimersByTimeAsync(2_000));

    expect(screen.getByRole("alert").textContent).toMatch(/^Saving the report is taking too long\. Try again\./);
    expect((await button("Cancel")).disabled).toBe(false);
    answers[SEND] = () => Response.json(SENT);
    await user.click(await button("Send to Support"));
    expect(await screen.findByRole("heading", { name: "The Report Is Saved" })).toBeTruthy();
    expect(bodies(SEND)).toEqual([{ previewId: "preview-1" }, { previewId: "preview-1" }]);
  });

  it("moves the focus to the first report that Show All reveals", async () => {
    const user = userEvent.setup();
    const unsent = Array.from({ length: 8 }, (_, i) => `Problem report ${i + 1}`);
    answers["/api/support"] = () => Response.json({ ...SUPPORT, unsent });
    open();
    await user.click(await button("Show All 8"));
    expect(document.activeElement?.textContent).toBe("Problem report 6");
    expect(screen.queryByRole("button", { name: /^Show All/ })).toBeNull();
  });

  describe("Send Again", () => {
    const AGAIN = "/api/problems/report/send-again";
    const OFFLINE: ReportSent = {
      ...SENT,
      sendAgain: true,
      message: "The report is saved on this Mac. Send it again when you're online.",
    };
    const inDrive = (reportName: string): ReportSent => ({
      saved: "drive",
      reportName,
      draft: "mailto:support@example.org?subject=In%20Drive",
      message: "The report is saved for support in Google Drive.",
    });
    const unsent = ["Problem report 2", "Problem report 1"];
    const list = async () => within(await screen.findByRole("region", { name: "Reports on This Mac" }));
    beforeEach(() => {
      answers["/api/support"] = () => Response.json({ ...SUPPORT, unsent, sendAgain: true });
    });

    it("sends the report's name and nothing else, once, and its row says what came of it", async () => {
      const user = userEvent.setup();
      let answer!: (res: Response) => void;
      answers[AGAIN] = () => new Promise((resolve) => (answer = resolve));
      open();
      await user.click((await list()).getByRole("button", { name: "Send Again Problem report 1" }));

      const sending = (await list()).getByRole("button", { name: "Sending... Problem report 1" });
      expect(document.activeElement).toBe(sending);
      await user.click(sending);
      const other = (await list()).getByRole<HTMLButtonElement>("button", { name: "Send Again Problem report 2" });
      expect(other.disabled).toBe(true);
      expect(bodies(AGAIN)).toEqual([{ reportName: "Problem report 1" }]);
      await act(async () => answer(Response.json(inDrive("Problem report 1"))));

      const row = within((await list()).getByText("Problem report 1").closest("li")!);
      expect(row.getByText(/^The report is saved for support in Google Drive\./)).toBeTruthy();
      const draft = row.getByRole("link", { name: "Open Email Draft Problem report 1" });
      expect(draft.getAttribute("href")).toMatch(/In%20Drive$/);
      expect(row.queryByRole("button")).toBeNull();
      // The button that had the focus is gone.
      expect(document.activeElement).toBe(row.getByText("Problem report 1"));
      expect(other.disabled).toBe(false);
    });

    it("that fails says so, keeps the focus on the button, and can be pressed again", async () => {
      const user = userEvent.setup();
      answers[AGAIN] = () => Response.json({ ...OFFLINE, reportName: "Problem report 1" });
      open();
      const button = (await list()).getByRole("button", { name: "Send Again Problem report 1" });
      await user.click(button);
      expect((await screen.findByRole("alert")).textContent).toMatch(/Send it again when you're online\./);
      expect(document.activeElement).toBe(button);
      answers[AGAIN] = () => Response.json(inDrive("Problem report 1"));
      await user.keyboard("{Enter}");
      expect((await list()).getByText(/^The report is saved for support in Google Drive\./)).toBeTruthy();
      expect(screen.queryByRole("alert")).toBeNull();
      expect(bodies(AGAIN)).toHaveLength(2);
    });

    it("never takes the focus from the words the admin is typing by the time the answer comes", async () => {
      const user = userEvent.setup();
      let answer!: (res: Response) => void;
      answers[AGAIN] = () => new Promise((resolve) => (answer = resolve));
      open();
      await user.click((await list()).getByRole("button", { name: "Send Again Problem report 1" }));
      const words = screen.getByRole("textbox", { name: "In Your Words" });
      await user.type(words, "Odd.");
      await act(async () => answer(Response.json(inDrive("Problem report 1"))));
      expect((await list()).getByText(/^The report is saved for support/)).toBeTruthy();
      expect(document.activeElement).toBe(words);
    });

    it("is the first thing to do on the card of a report that didn't get to Drive, and then it did", async () => {
      const user = userEvent.setup();
      answers[SEND] = () => Response.json(OFFLINE);
      answers[AGAIN] = () => Response.json(inDrive("Problem report 1"));
      open();
      await showReport(user);
      await screen.findByText(/^Take 1/);
      await user.click(await button("Send to Support"));
      const card = within(await screen.findByRole("region", { name: "The Report Is Saved" }));
      expect(card.getByText(OFFLINE.message)).toBeTruthy();
      expect(card.getByRole("link", { name: "Open Email Draft" }).className).toBe("btn btn--secondary");
      // Offered once: the list has the other report only.
      expect((await list()).getAllByRole("button")).toHaveLength(1);

      await user.click(card.getByRole("button", { name: "Send Again" }));

      expect(await card.findByText("The report is saved for support in Google Drive.")).toBeTruthy();
      expect(card.queryByRole("button")).toBeNull();
      expect(card.getByRole("link", { name: "Open Email Draft" }).className).toBe("btn btn--primary");
      expect(document.activeElement).toBe(card.getByRole("heading"));
      expect(bodies(AGAIN)).toEqual([{ reportName: "Problem report 1" }]);
    });

    it("says so when the app takes too long, and an answer after that still counts", async () => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
      let answer!: (res: Response) => void;
      answers[AGAIN] = () => new Promise((resolve) => (answer = resolve));
      open();
      await user.click((await list()).getByRole("button", { name: "Send Again Problem report 1" }));
      await act(() => vi.advanceTimersByTimeAsync(SEND_LATE_MS + 1_000));
      expect(screen.getByRole("alert").textContent).toMatch(/^Google Drive is taking too long\./);
      await act(async () => answer(Response.json(inDrive("Problem report 1"))));
      expect(screen.queryByRole("alert")).toBeNull();
      expect((await list()).getByText(/^The report is saved for support/)).toBeTruthy();
    });

    it("isn't there in an app that can't save reports in Google Drive", async () => {
      answers["/api/support"] = () => Response.json({ ...SUPPORT, unsent });
      open();
      expect((await list()).queryByRole("button")).toBeNull();
    });
  });

  it("works from the keyboard alone, from the words to the draft", async () => {
    const user = userEvent.setup();
    open();
    await screen.findByText(/, and why\.$/);
    screen.getByRole("checkbox", { name: "Put this problem in the report" }).focus();
    await user.keyboard(" ");
    await user.tab();
    expect(document.activeElement).toBe(screen.getByRole("textbox", { name: "In Your Words" }));
    await user.keyboard("Odd.");
    await user.tab();
    await user.keyboard("{Enter}");
    await screen.findByText("Take 1 about null: Odd.");
    await user.tab();
    await user.keyboard("{Enter}");
    await screen.findByRole("heading", { name: "The Report Is Saved" });
    await user.tab();
    expect(document.activeElement).toBe(screen.getByRole("link", { name: "Open Email Draft" }));
  });
});

describe("the stuck panel", () => {
  /** The panel's own link: the sidebar has one of the same name. */
  const panelLink = async (title: string) =>
    within(await screen.findByRole("region", { name: title })).getByRole("link", { name: "Report a Problem" });

  /** A run that ends this way, found going when the app opens. */
  const runEnds = (done: Omit<Extract<RunEvent, { type: "done" }>, "type">) => {
    const run = { runId: "r1", what: "Mark rows", state: "running", step: null, outcome: null, message: null };
    let ended = false;
    answers["/api/runs/current"] = () => Response.json({ ...run, problemId: ended ? "asked" : null });
    answers["/api/runs/r1/events"] = () => {
      ended = true;
      return new Response(`data: ${JSON.stringify({ type: "done", ...done })}\n\n`);
    };
  };

  it.each(["failed", "lost-lock"] as const)(
    "shows under the result of a run that ended %s, and opens the page on that problem",
    async (outcome) => {
      const user = userEvent.setup();
      runEnds({ outcome, counts: { marked: 2 }, message: "It stopped" });
      open("/");
      const link = await panelLink("The problem asked about");
      const result = screen.getByText("It stopped. 2 rows marked.");
      expect(result.compareDocumentPosition(link) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

      await user.click(link);

      // Not the latest problem: the one that was clicked. The page wasn't loaded again.
      expect(window.location.pathname + window.location.search).toBe("/report-a-problem?problem=asked");
      expect(await screen.findByText("The problem asked about, and why.")).toBeTruthy();
      expect(document.activeElement).toBe(screen.getByRole("heading", { name: "Report a Problem" }));
      expect(bodies("/api/setup")).toHaveLength(1);
    },
  );

  it("shows for a failed run found when the app opens", async () => {
    answers["/api/runs/current"] = () =>
      Response.json({
        runId: "r1",
        what: "Mark rows",
        state: "done",
        step: null,
        outcome: "failed",
        message: "It stopped",
        problemId: "asked",
      });
    answers["/api/runs/r1/events"] = () =>
      new Response(
        `data: ${JSON.stringify({ type: "done", outcome: "failed", counts: {}, message: "It stopped" })}\n\n`,
      );
    open("/");
    expect(await panelLink("The problem asked about")).toBeTruthy();
  });

  it("shows for a start that failed, and not for one refused because a run is going", async () => {
    const user = userEvent.setup();
    answers["/api/runs"] = () => Response.json({ error: "A run is going." }, { status: 409 });
    open("/");
    await user.click(await button("Start"));
    expect(await screen.findByText("A run is going.")).toBeTruthy();
    expect(asked.some((a) => a.path.startsWith("/api/problems/"))).toBe(false);

    answers["/api/runs"] = () => Response.json({ error: "Google didn't answer", problemId: "asked" }, { status: 502 });
    await waitFor(async () => expect((await button("Start")).disabled).toBe(false));
    await user.click(await button("Start"));
    expect(await screen.findByText("Google didn't answer")).toBeTruthy();
    expect(await panelLink("The problem asked about")).toBeTruthy();
  });

  it("shows for Sign In Now's run that couldn't start", async () => {
    let view: unknown = { state: "signing-in", message: "Sign in.", then: "The run starts then." };
    answers["/api/amazon"] = () => Response.json(view);
    vi.useFakeTimers({ shouldAdvanceTime: true });
    open("/");
    await screen.findByText("The run starts then.");
    view = { state: "signed-in", runRefused: "Google didn't answer", problemId: "asked" };
    await act(() => vi.advanceTimersByTimeAsync(2_100));
    expect(await screen.findByText("Google didn't answer")).toBeTruthy();
    expect(await panelLink("The problem asked about")).toBeTruthy();
  });

  it("shows for a run lost to a restart", async () => {
    answers["/api/runs/current"] = () =>
      Response.json({ runId: "r1", what: "Mark rows", state: "running", step: null, outcome: null, message: null });
    answers["/api/runs/r1/events"] = () =>
      Response.json({ error: "The app restarted during the run.", problemId: "asked" }, { status: 404 });
    open("/");
    expect(await screen.findByText("The app restarted during the run.")).toBeTruthy();
    expect(await panelLink("The problem asked about")).toBeTruthy();
  });

  it("shows under Amazon's notice, once when the run met the same page", async () => {
    answers["/api/amazon"] = () =>
      Response.json({ state: "unexpected", message: "Amazon showed a page the app doesn't know.", problemId: "asked" });
    open("/");
    expect(await panelLink("The problem asked about")).toBeTruthy();
  });

  it("shows a page Amazon showed during a run once, under the run", async () => {
    answers["/api/amazon"] = () =>
      Response.json({ state: "unexpected", message: "Amazon showed a page the app doesn't know.", problemId: "asked" });
    runEnds({ outcome: "finished", counts: {} });
    open("/");
    await screen.findByText("Finished.");
    const card = screen.getByRole("region", { name: "No Receipt Needed" });
    expect(await within(card).findByRole("region", { name: "The problem asked about" })).toBeTruthy();
    await waitFor(() => expect(screen.getAllByRole("region", { name: "The problem asked about" })).toHaveLength(1));
  });

  const OFFLINE = "The app couldn't reach Google.";
  const problems = (reasons: Record<string, string>) => {
    for (const [id, why] of Object.entries(reasons))
      answers[`/api/problems/${id}`] = () => Response.json({ ...stuck(id, `Problem ${id}`), stuck: why });
  };
  const noMonths = (problemId: string) => () =>
    Response.json({ error: "Couldn't read the sheet.", problemId }, { status: 502 });
  const panels = () =>
    screen.queryAllByRole("region", { name: /^Problem / }).map((r) => within(r).getByRole("heading").textContent);

  it("shows the run's alone when the months fail for the same reason, and the sidebar opens the page on it", async () => {
    const user = userEvent.setup();
    problems({ asked: OFFLINE, months: OFFLINE, lock: OFFLINE, latest: OFFLINE });
    runEnds({ outcome: "failed", counts: {}, message: `Step 1 of 2 failed: ${OFFLINE}` });
    answers["/api/months"] = noMonths("months");
    answers["/api/lock"] = () => Response.json({ state: "unavailable", message: OFFLINE, problemId: "lock" });
    open("/");
    const panel = await screen.findByRole("region", { name: "Problem asked" });
    // The run's result above it has the reason already.
    expect(panel.textContent).not.toContain(OFFLINE);
    await waitFor(() => {
      for (const id of ["lock", "months"]) expect(bodies(`/api/problems/${id}`).length).toBeGreaterThan(0);
    });
    // The months still say it in their one line, with Read Again.
    expect(await screen.findByText("Couldn't read the sheet.")).toBeTruthy();
    expect(await button("Read Again")).toBeTruthy();
    await act(async () => {});
    expect(panels()).toEqual(["Problem asked"]);

    await user.click(screen.getByRole("link", { name: "Runs" }));
    await user.click(await screen.findByRole("link", { name: "Report a Problem" }));
    // Not the server's latest, nor the months': the one the admin was shown.
    expect(await screen.findByText("Problem asked")).toBeTruthy();
    expect(window.location.search).toBe("");
  });

  it("shows the months' too when they fail for another reason, and the sidebar opens the page on that later one", async () => {
    const user = userEvent.setup();
    problems({ asked: "A step of the run failed.", months: OFFLINE });
    runEnds({ outcome: "failed", counts: {}, message: "It stopped" });
    answers["/api/months"] = noMonths("months");
    open("/");
    await screen.findByRole("region", { name: "Problem months" });
    expect(panels()).toEqual(["Problem asked", "Problem months"]);

    await user.click(screen.getByRole("link", { name: "Runs" }));
    await user.click(await screen.findByRole("link", { name: "Report a Problem" }));
    expect(await screen.findByText("Problem months")).toBeTruthy();
    // Back on Months both panels are drawn again: neither is met anew.
    await user.click(screen.getByRole("link", { name: "Months" }));
    await waitFor(() => expect(panels()).toHaveLength(2));
    await user.click(screen.getByRole("link", { name: "Runs" }));
    await user.click(await screen.findByRole("link", { name: "Report a Problem" }));
    expect(await screen.findByText("Problem months")).toBeTruthy();
  });

  describe("on Runs, for a log that can't be read", () => {
    const UNREAD = "Couldn't read the log.";
    const noLog = (problemId?: string) => () => Response.json({ error: UNREAD, problemId }, { status: 502 });
    const NO_RUNS = { state: "ready", entries: [], more: false, last: null, logUrl: null };
    const ENTRY = { id: "r1", kind: "run", what: "File receipts", when: "", who: "The admin", ended: "", tags: [] };

    it("shows under the sentence with Try Again, leads to that problem, and goes once the log can be read", async () => {
      const user = userEvent.setup();
      problems({ log: "Something went wrong while the app read the log." });
      answers["/api/log"] = noLog("log");
      open("/runs");
      const link = await panelLink("Problem log");
      const sentence = screen.getByText(UNREAD);
      const again = await button("Try Again");
      expect(sentence.compareDocumentPosition(link) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      expect(link.compareDocumentPosition(again) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      expect([link.className, link.getAttribute("href")]).toEqual([
        "btn btn--secondary",
        "/report-a-problem?problem=log",
      ]);
      answers["/api/log"] = () => Response.json(NO_RUNS);
      await user.click(again);
      expect(await screen.findByText(/^No runs yet\./)).toBeTruthy();
      expect(panels()).toEqual([]);
    });

    it("isn't there when no tool spreadsheet is set up, which is no failure", async () => {
      answers["/api/log"] = () => Response.json({ state: "unavailable", message: "It isn't set up." });
      open("/runs");
      expect(await screen.findByText("It isn't set up.")).toBeTruthy();
      expect(asked.some((a) => a.path.startsWith("/api/problems/"))).toBe(false);
    });

    it("shows under Show Earlier Runs that failed, then in the line of a run whose changes can't be read", async () => {
      const user = userEvent.setup();
      problems({ log: "Something went wrong while the app read the log." });
      answers["/api/log"] = () => Response.json({ ...NO_RUNS, entries: [ENTRY], more: true });
      answers["/api/log?before=r1"] = noLog("log");
      answers["/api/log/runs/r1"] = noLog("log");
      open("/runs");
      await user.click(await button("Show Earlier Runs"));
      const panel = await screen.findByRole("region", { name: "Problem log" });
      expect(panel.closest("td")).toBeNull();
      // Its heading sits under Run History's, and Try Again beside it comes first.
      expect(within(panel).getByRole("heading").tagName).toBe("H3");
      await user.click(await button("File receipts"));
      await waitFor(() => expect(screen.getAllByText(UNREAD)).toHaveLength(2));
      // The list is still there, and the panel once.
      await waitFor(() =>
        expect(screen.getByRole("region", { name: "Problem log" }).closest("tr.run-details")).toBeTruthy(),
      );
      expect(panels()).toEqual(["Problem log"]);
    });

    it("under Show Earlier Runs Report a Problem comes second to Try Again, also when starting again won't help", async () => {
      const user = userEvent.setup();
      answers["/api/problems/log"] = () => Response.json({ ...stuck("log", "Problem log"), canStartAgain: false });
      answers["/api/log"] = () => Response.json({ ...NO_RUNS, entries: [ENTRY], more: true });
      answers["/api/log?before=r1"] = noLog("log");
      open("/runs");
      await user.click(await button("Show Earlier Runs"));
      expect((await panelLink("Problem log")).className).toBe("btn btn--secondary");
      expect(await button("Try Again")).toBeTruthy();
    });

    it("shows a second one under Show Earlier Runs when that failed for another reason than an opened run", async () => {
      const user = userEvent.setup();
      const why = "Something went wrong while the app read the log.";
      problems({ changes: OFFLINE, earlier: why });
      answers["/api/log"] = () => Response.json({ ...NO_RUNS, entries: [ENTRY], more: true });
      answers["/api/log/runs/r1"] = noLog("changes");
      answers["/api/log?before=r1"] = noLog("earlier");
      open("/runs");
      await user.click(await button("File receipts"));
      await screen.findByRole("region", { name: "Problem changes" });
      await user.click(await button("Show Earlier Runs"));
      await screen.findByRole("region", { name: "Problem earlier" });
      expect(panels()).toEqual(["Problem changes", "Problem earlier"]);
      // The sidebar opens on the later one.
      await user.click(within(screen.getByRole("complementary")).getByRole("link", { name: "Report a Problem" }));
      expect(await screen.findByText("Problem earlier")).toBeTruthy();
    });

    /** The run failed for the connection, then nothing else can be read. */
    const allDown = () => {
      problems({ asked: OFFLINE, months: OFFLINE, lock: OFFLINE });
      answers["/api/problems/log"] = () =>
        Response.json({ ...stuck("log", "Problem log"), stuck: OFFLINE, sameAs: "asked" });
      runEnds({ outcome: "failed", counts: {}, message: `Step 1 of 2 failed: ${OFFLINE}` });
      answers["/api/months"] = noMonths("months");
      answers["/api/log"] = noLog("log");
      answers["/api/lock"] = () => Response.json({ state: "unavailable", message: OFFLINE, problemId: "lock" });
    };

    it("one lost connection shows one panel on each page, and the sidebar still opens on the run", async () => {
      const user = userEvent.setup();
      allDown();
      open("/");
      await screen.findByRole("region", { name: "Problem asked" });
      await user.click(screen.getByRole("link", { name: "Runs" }));
      await screen.findByRole("region", { name: "Problem log" });
      expect(panels()).toEqual(["Problem log"]);
      await user.click(within(screen.getByRole("complementary")).getByRole("link", { name: "Report a Problem" }));
      expect(await screen.findByText("Problem asked")).toBeTruthy();
    });

    it("the sidebar opens on the run also when the admin saw only the log's panel", async () => {
      const user = userEvent.setup();
      allDown();
      open("/runs");
      await screen.findByRole("region", { name: "Problem log" });
      await user.click(within(screen.getByRole("complementary")).getByRole("link", { name: "Report a Problem" }));
      expect(await screen.findByText("Problem asked")).toBeTruthy();
    });
  });

  describe("for an Amazon window that didn't open", () => {
    const WINDOW = "The app couldn't open the Amazon window.";
    const signedOut = () => {
      answers["/api/amazon"] = () => Response.json({ state: "signed-out", banner: "Signed out.", reason: null });
      answers["/api/amazon/sign-in"] = () =>
        Response.json({ error: "The window didn't open.", problemId: "window" }, { status: 502 });
    };

    it("shows under Amazon's notice, with Sign In to Amazon still there, and goes with the next try", async () => {
      const user = userEvent.setup();
      problems({ window: WINDOW });
      signedOut();
      open("/");
      await user.click(await button("Sign In to Amazon"));
      const link = await panelLink("Problem window");
      const notice = screen.getByText("The window didn't open.");
      expect(notice.nextElementSibling!.contains(link)).toBe(true);
      expect(link.getAttribute("href")).toBe("/report-a-problem?problem=window");
      answers["/api/amazon/sign-in"] = () =>
        Response.json({ state: "signing-in", message: "Sign in there.", then: null }, { status: 202 });
      await user.click(await button("Sign In to Amazon"));
      expect(await screen.findByText("Sign in there.")).toBeTruthy();
      expect(panels()).toEqual([]);
    });

    it("shows once when a Start was refused for the same reason: under the run panel's notice", async () => {
      const user = userEvent.setup();
      // Something else was kept in between, so the server gave the second another ID.
      problems({ window: WINDOW, start: WINDOW });
      signedOut();
      answers["/api/runs"] = () =>
        Response.json({ error: "The window didn't open.", problemId: "start" }, { status: 502 });
      open("/");
      await user.click(await button("Sign In to Amazon"));
      await screen.findByRole("region", { name: "Problem window" });
      await user.click(await button("Start"));
      await screen.findByRole("region", { name: "Problem start" });
      await waitFor(() => expect(panels()).toEqual(["Problem start"]));
      // Amazon's notice stays.
      expect(screen.getAllByText("The window didn't open.")).toHaveLength(2);
    });

    it("shows beside the months' when those fail for another reason", async () => {
      const user = userEvent.setup();
      problems({ window: WINDOW, months: "Something went wrong while the app read the finance sheet." });
      signedOut();
      answers["/api/months"] = noMonths("months");
      open("/");
      await user.click(await button("Sign In to Amazon"));
      await waitFor(() => expect(panels()).toEqual(["Problem window", "Problem months"]));
    });
  });

  it("shows for a connection lost before anyone clicks Start, once with the months', and leads to it", async () => {
    const user = userEvent.setup();
    problems({ lock: OFFLINE, months: OFFLINE });
    answers["/api/lock"] = () => Response.json({ state: "unavailable", message: OFFLINE, problemId: "lock" });
    answers["/api/months"] = noMonths("months");
    open("/");
    const card = within(await screen.findByRole("region", { name: "No Receipt Needed" }));
    const panel = await card.findByRole("region", { name: "Problem lock" });
    expect((await button("Start")).disabled).toBe(true);
    await waitFor(() => expect(panels()).toEqual(["Problem lock"]));
    await user.click(within(panel).getByRole("link", { name: "Report a Problem" }));
    expect(window.location.search).toBe("?problem=lock");
  });

  it("says nothing of a lock that couldn't be read while the app's own run goes", async () => {
    answers["/api/runs/current"] = () =>
      Response.json({ runId: "r1", what: "Mark rows", state: "running", step: null, outcome: null, message: null });
    const step = { type: "step", n: 2, of: 3, name: "Marking (2) February 2026" };
    answers["/api/runs/r1/events"] = () =>
      new Response(
        new ReadableStream({
          start: (c) => c.enqueue(new TextEncoder().encode(`data: ${JSON.stringify(step)}\n\n`)),
        }),
      );
    problems({ lock: OFFLINE });
    answers["/api/lock"] = () => Response.json({ state: "unavailable", message: OFFLINE, problemId: "lock" });
    open("/");
    const card = within(await screen.findByRole("region", { name: "No Receipt Needed" }));
    expect(await card.findByText(/^Step 2 of 3/)).toBeTruthy();
    await waitFor(() => expect(bodies("/api/lock").length).toBeGreaterThan(0));
    await act(async () => {});
    expect(panels()).toEqual([]);
    expect(screen.queryByText(OFFLINE)).toBeNull();
    expect((await button("Start")).disabled).toBe(true);
  });

  it("opens from the sidebar on a problem that came back after a later one, by its new ID", async () => {
    const user = userEvent.setup();
    const good = answers["/api/months"]!;
    problems({ months1: OFFLINE, start: "Something went wrong before the run's first step.", months2: OFFLINE });
    answers["/api/months"] = noMonths("months1");
    open("/");
    await screen.findByRole("region", { name: "Problem months1" });
    answers["/api/months"] = good;
    await user.click(await button("Read Again"));
    await screen.findByText("The sheet has no month tabs yet.");
    answers["/api/runs"] = () => Response.json({ error: "It failed.", problemId: "start" }, { status: 502 });
    await waitFor(async () => expect((await button("Start")).disabled).toBe(false));
    await user.click(await button("Start"));
    await screen.findByRole("region", { name: "Problem start" });
    // As the server names them: tests/app-problems.test.ts, "a problem that comes back".
    answers["/api/months"] = noMonths("months2");
    await user.click(screen.getByRole("link", { name: "Runs" }));
    await user.click(screen.getByRole("link", { name: "Months" }));
    await screen.findByRole("region", { name: "Problem months2" });

    await user.click(within(screen.getByRole("complementary")).getByRole("link", { name: "Report a Problem" }));
    expect(await screen.findByText("Problem months2")).toBeTruthy();
  });

  it("says that what the run did is kept when the server no longer knows its problem", async () => {
    runEnds({ outcome: "failed", counts: { marked: 2 }, message: "It stopped" });
    answers["/api/problems/asked"] = () => Response.json({ error: "Not known any more." }, { status: 404 });
    open("/");
    const card = within(await screen.findByRole("region", { name: "No Receipt Needed" }));
    expect(await card.findByText("Not known any more.")).toBeTruthy();
    expect(card.getByText("What the run did is kept.")).toBeTruthy();
  });

  it("shows Amazon's page under the run only, never first under the notice while the run's problem is asked for", async () => {
    const run = { runId: "r1", what: "Mark rows", state: "running", step: null, outcome: null, message: null };
    let ended = false;
    let current: (() => void) | null = null;
    answers["/api/amazon"] = () =>
      Response.json(
        ended
          ? { state: "unexpected", message: "Unknown page.", problemId: "asked" }
          : { state: "in-use", message: "" },
      );
    answers["/api/runs/current"] = () =>
      ended
        ? new Promise((resolve) => {
            current = () => resolve(Response.json({ ...run, state: "done", outcome: "finished", problemId: "asked" }));
          })
        : Response.json(run);
    answers["/api/runs/r1/events"] = () => {
      ended = true;
      return new Response(`data: ${JSON.stringify({ type: "done", outcome: "finished", counts: {} })}\n\n`);
    };
    open("/");
    await screen.findByText("Unknown page.");
    await waitFor(() => expect(current).not.toBeNull());
    expect(asked.some((a) => a.path === "/api/problems/asked")).toBe(false);
    await act(async () => current!());
    const card = within(screen.getByRole("region", { name: "No Receipt Needed" }));
    expect(await card.findByRole("region", { name: "The problem asked about" })).toBeTruthy();
    expect(screen.getAllByRole("region", { name: "The problem asked about" })).toHaveLength(1);
  });

  it("shows for months that can't be read, and goes once they can", async () => {
    const user = userEvent.setup();
    const months = answers["/api/months"]!;
    answers["/api/months"] = () =>
      Response.json({ error: "Couldn't read the sheet.", problemId: "asked" }, { status: 502 });
    open("/");
    expect(await panelLink("The problem asked about")).toBeTruthy();
    answers["/api/months"] = months;
    await user.click(await button("Read Again"));
    expect(await screen.findByText("The sheet has no month tabs yet.")).toBeTruthy();
    expect(screen.queryByRole("region", { name: "The problem asked about" })).toBeNull();
  });

  it("is in a live region that was there before it, so a screen reader says it", async () => {
    let answer!: (res: Response) => void;
    answers["/api/problems/asked"] = () => new Promise((resolve) => (answer = resolve));
    answers["/api/months"] = () =>
      Response.json({ error: "Couldn't read the sheet.", problemId: "asked" }, { status: 502 });
    open("/");
    const notice = await screen.findByText("Couldn't read the sheet.");
    const live = notice.nextElementSibling!;
    expect([live.getAttribute("role"), live.textContent]).toEqual(["status", ""]);
    // The panel asks for the problem once the notice is up.
    await waitFor(() => expect(answer).toBeTypeOf("function"));
    await act(async () => answer(Response.json(stuck("asked", "The problem asked about"))));
    expect(live.textContent).toContain("What the run did is kept.");
  });
});

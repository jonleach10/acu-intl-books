// The Settings page in the browser's place (jsdom): when it asks, that it only ever reads, what comes first while a setting
// needs fixing, and its links. What it says is settings-view.ts's, tested on Node. Made-up data only.

import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SettingsUnread, SettingsView, StuckView } from "../src/app/api";
import { App } from "../src/app/web/App";
import { APP_NOT_RUNNING } from "../src/app/web/http";
import { SETTINGS } from "../src/shared/settings";

const VIEW: SettingsView = {
  version: "0.1.0",
  sheet: "test copy",
  settings: SETTINGS.map(({ name, kind }) => ({
    name,
    value:
      kind === "drive file"
        ? { kind: "link", url: "https://example.org/drive-file/demo-id" }
        : { kind: "text", text: `Demo ${name}`, figure: false },
  })),
  toFix: [],
  problem: null,
};
const TO_FIX: SettingsView = {
  ...VIEW,
  settings: VIEW.settings.map((s) => (s.name === "Signer" ? { ...s, value: { kind: "needs-fixing" } } : s)),
  toFix: ["Row 26, Signer: Fill in its Value."],
  problem: { message: "Runs can't start until the tool spreadsheet's Settings are fixed.", problemId: "p1" },
};
const STUCK: StuckView = {
  problemId: "p1",
  title: "Runs can't start",
  stuck: "Settings need fixing: Signer.",
  kept: "Nothing was changed.",
  works: ["Screens that only read still work."],
  canStartAgain: false,
  sameAs: "p1",
};
const UNREAD: SettingsUnread = { error: "The app couldn't reach Google.", problemId: "p1", version: "0.1.0" };
const AGAIN = "/api/settings?read=again";

type Answer = () => Response | Promise<Response>;
let answers: Record<string, Answer>;
let asked: { path: string; method: string }[];

beforeEach(() => {
  asked = [];
  answers = {
    "/api/settings": () => Response.json(VIEW),
    [AGAIN]: () => Response.json(VIEW),
    "/api/setup": () => Response.json({ step: "ready" }),
    "/api/about": () => Response.json({ version: "0.1.0", update: null, unreachable: false }),
    "/api/lock": () => Response.json({ state: "free" }),
    "/api/runs/current": () => Response.json(null),
    "/api/amazon": () => Response.json({ state: "signed-in", runRefused: null }),
    "/api/problems/p1": () => Response.json(STUCK),
    "/api/support": () =>
      Response.json({ name: "Demo support", email: "support@example.org", problemId: "p1", unsent: [] }),
  };
  vi.stubGlobal(
    "fetch",
    vi.fn(async (path: string, init?: RequestInit) => {
      asked.push({ path, method: init?.method ?? "GET" });
      const answer = answers[path];
      if (answer === undefined) throw new Error(`Nothing answers ${path}`);
      return answer();
    }),
  );
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  window.history.replaceState(null, "", "/");
});

const reads = (path: string) => asked.filter((a) => a.path === path).length;
const open = () => {
  window.history.replaceState(null, "", "/settings");
  render(<App />);
};
/** What stands beside a setting's name. */
const valueOf = (name: string) => screen.getByText(name, { selector: "dt" }).nextElementSibling!;

describe("the Settings page", () => {
  it("shows every setting under its heading, with the version and the sheet", async () => {
    open();
    const forms = within(await screen.findByRole("region", { name: "Forms" }));
    expect(forms.getByText("Demo Signer")).toBeTruthy();
    expect(screen.getByText("Version 0.1.0 · Works on the test copy")).toBeTruthy();
    expect(document.querySelectorAll("dt")).toHaveLength(SETTINGS.length);
    expect(screen.getAllByRole("region").map((r) => r.querySelector("h2")!.textContent)).toEqual([
      "Program",
      "Folders and Email",
      "Matching",
      "Waiting",
      "Forms",
      "Amazon",
      "Support",
      "Tool Spreadsheet",
    ]);
  });

  it("says when updates don't come, also while no setting can be read, and nothing of GitHub (#701)", async () => {
    answers["/api/settings"] = () => Response.json(UNREAD, { status: 502 });
    const failed = { what: "check", since: "12.12.2026", days: 14 };
    answers["/api/about"] = () => Response.json({ version: "0.1.0", update: null, unreachable: true, failed });
    open();
    expect(
      await screen.findByText("The app hasn't been able to check for updates since 12.12.2026. Call support."),
    ).toBeTruthy();
    expect(document.body.textContent).not.toMatch(/github/i);
  });

  it("ends with support's way to another tool spreadsheet, also while no setting can be read", async () => {
    answers["/api/settings"] = () => Response.json(UNREAD, { status: 502 });
    const path = "/api/setup/tool-spreadsheet/change";
    answers[path] = () => Response.json({ error: "A run is going." }, { status: 409 });
    open();
    const section = within(await screen.findByRole("region", { name: "Tool Spreadsheet" }));
    const button = section.getByRole("button", { name: "Pick Another Spreadsheet..." });
    await act(async () => button.click());
    expect((await section.findByRole("alert")).textContent).toBe("A run is going.");

    answers[path] = () => Response.json({ step: "pick", account: "admin@example.org", changing: true });
    answers["/api/setup/tool-spreadsheets"] = () => Response.json({ choices: [] });
    await act(async () => button.click());
    expect(await screen.findByRole("heading", { name: "Pick the Tool Spreadsheet" })).toBeTruthy();
    expect(asked.filter((a) => a.path === path).map((a) => a.method)).toEqual(["POST", "POST"]);
  });

  it("leaves that out under npm run app, which picks none", async () => {
    answers["/api/setup"] = () => Response.json({ step: "ready", checkout: true });
    open();
    await screen.findByRole("region", { name: "Support" });
    expect(screen.queryByRole("region", { name: "Tool Spreadsheet" })).toBeNull();
  });

  it("gives a file as a link named Open, told by its setting, with no ID on the page", async () => {
    open();
    const links = await screen.findAllByRole("link", { name: "Open" });
    expect(links.map((l) => [l.getAttribute("href"), l.getAttribute("target"), l.getAttribute("rel")])).toEqual([
      ["https://example.org/drive-file/demo-id", "_blank", "noreferrer"],
    ]);
    expect(screen.getByRole("link", { name: "Open", description: "Blank form" })).toBeTruthy();
    expect(document.body.textContent).not.toContain("demo-id");
  });

  it("reads when it opens and on Read Again, never on a timer, and only ever reads", async () => {
    vi.useFakeTimers();
    open();
    await act(() => vi.advanceTimersByTimeAsync(60 * 60_000));
    expect([reads("/api/settings"), reads(AGAIN)]).toEqual([1, 0]);

    await act(async () => screen.getByRole("button", { name: "Read Again" }).click());

    expect([reads("/api/settings"), reads(AGAIN)]).toEqual([1, 1]);
    expect(new Set(asked.map((a) => a.method))).toEqual(new Set(["GET"]));
  });

  it("keeps the settings and the focus while it reads again, from the keyboard too, and says that it is reading", async () => {
    const user = userEvent.setup();
    open();
    await screen.findByText("Demo Signer");
    let send!: (res: Response) => void;
    answers[AGAIN] = () => new Promise((resolve) => (send = resolve));
    const again = screen.getByRole("button", { name: "Read Again" });
    again.focus();
    await user.keyboard("{Enter}");
    expect(screen.getByText("Loading settings...").getAttribute("role")).toBe("status");
    expect(screen.getByText("Demo Signer")).toBeTruthy();

    await act(async () => send(Response.json(TO_FIX)));

    expect(screen.queryByText("Loading settings...")).toBeNull();
    expect(valueOf("Signer").textContent).toBe("Needs fixing");
    expect(document.activeElement).toBe(again);
  });

  it("puts a setting to fix first, then the way to Report a Problem on it", async () => {
    const user = userEvent.setup();
    answers["/api/settings"] = () => Response.json(TO_FIX);
    open();
    const sentence = await screen.findByText("Row 26, Signer: Fill in its Value.");
    expect(sentence.closest("[role=alert]")!.querySelector("h2")!.textContent).toBe("Needs Fixing");
    const report = await waitFor(() =>
      within(screen.getByRole("main")).getByRole("link", { name: "Report a Problem" }),
    );
    // The panel stands under Needs Fixing, so its heading is one level down.
    expect(screen.getByRole("heading", { name: "Runs can't start", level: 3 })).toBeTruthy();
    const program = screen.getByRole("heading", { name: "Program" });
    for (const [before, then] of [
      [sentence, report],
      [report, program],
    ] as const)
      expect(before.compareDocumentPosition(then) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

    await user.click(report);
    expect(window.location.pathname + window.location.search).toBe("/report-a-problem?problem=p1");
  });

  it("says so in one line with one panel when the settings can't be read, and shows them once they can", async () => {
    const user = userEvent.setup();
    answers["/api/settings"] = () => Response.json(UNREAD, { status: 502 });
    answers["/api/problems/p1"] = () => Response.json({ ...STUCK, stuck: UNREAD.error });
    open();
    await screen.findByRole("heading", { name: "Runs can't start", level: 2 });
    expect(screen.getAllByText(UNREAD.error)).toHaveLength(1);
    expect(document.querySelectorAll(".stuck")).toHaveLength(1);
    expect(screen.getByText("Version 0.1.0")).toBeTruthy();
    expect(document.querySelectorAll("dt.label").length).toBeGreaterThan(0);
    expect(screen.queryByText("Signer")).toBeNull();
    expect(screen.queryByText("Not set")).toBeNull();

    await user.click(screen.getByRole("button", { name: "Read Again" }));

    expect(await screen.findByText("Demo Signer")).toBeTruthy();
    expect(screen.queryByText(UNREAD.error)).toBeNull();
    expect(document.querySelectorAll(".stuck")).toHaveLength(0);
  });

  it("says that the app isn't running when nothing answers, and never loads for ever", async () => {
    answers["/api/settings"] = () => Promise.reject(new TypeError("Failed to fetch"));
    open();
    await screen.findByRole("button", { name: "Read Again" });
    expect(await within(screen.getByRole("main")).findByText(APP_NOT_RUNNING)).toBeTruthy();
    expect(screen.queryByText("Loading settings...")).toBeNull();
  });
});

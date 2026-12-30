// GET /api/settings: every setting as the app's own read found it, what to fix, and that it adds no read of its own while
// Settings are in order, writes nothing and leaves no value in the server's log or a problem report. In-process on the
// fakes; made-up data only.

import { describe, expect, it } from "vitest";
import type { LockView, ReportPreview, SettingsUnread, SettingsView, StuckView } from "../src/app/api";
import { SETTINGS_NEED_FIXING } from "../src/app/server/program-source";
import { googleDown } from "../src/sandbox/fakes/google-down";
import type { FakePorts } from "../src/sandbox/fakes/ports";
import { cell } from "../src/sandbox/fakes/sheets";
import { FakeSetup } from "../src/sandbox/fakes/setup";
import type { PortFactory } from "../src/shared/ports";
import { launchFromDataFolder } from "../src/shared/program";
import { realPorts } from "../src/shared/real-ports";
import { SETTINGS } from "../src/shared/settings";
import { VERSION } from "../src/shared/version";
import { type Built, buildApp, demoFakes, get, post, PROGRAM, TOOL } from "./helpers/app-context";
import { listSheets } from "./helpers/settings";

type Answer = SettingsView["settings"][number]["value"];

const json = async <T>(res: Response | Promise<Response>): Promise<T> => (await (await res).json()) as T;
const settingsOf = (built: Built, query = "") => json<SettingsView>(get(built.app, `/api/settings${query}`));
const valueOf = (view: SettingsView, name: string): Answer => view.settings.find((s) => s.name === name)!.value;
const words = (text: string): Answer => ({ kind: "text", text, figure: false });
const figure = (text: string): Answer => ({ kind: "text", text, figure: true });

/** A made-up Drive ID, as long as a real one, and a made-up shared drive's, which is shorter. */
const ID = "1AbCdEfGhIjKlMnOpQrStUvWxYz-0123_demo";
const SHORT_ID = "0AbCdEfGhIjKlMnOpQr";
const SHEET_LINK = `https://docs.google.com/spreadsheets/d/${ID}/edit`;

// Put together at run time, so no file holds an account number's shape whole. DE00 is no real IBAN's start.
const IBAN = ["DE00", "1234".repeat(4), "56"].join("");
const LONG_NUMBER = "12345".repeat(2);

/** Types a Value into the tool spreadsheet's Settings tab. */
function type(fakes: FakePorts, setting: string, value: string): void {
  const { grid } = fakes.sheet(TOOL).tab("Settings");
  grid.find((r) => r[0]!.text === setting)![1] = cell(value);
}

/** The app with these Values typed before it starts. */
function appWith(values: Record<string, string> = {}): Built {
  const on = demoFakes();
  for (const [name, value] of Object.entries(values)) type(on.fakes, name, value);
  return buildApp({ on });
}

/** The installed app, whose picked tool spreadsheet's own Settings say which sheet it works on. */
function installedApp(values: Record<string, string> = {}, opts: Parameters<typeof buildApp>[0] = {}): Built {
  const { fakes } = demoFakes();
  for (const [name, value] of Object.entries(values)) type(fakes, name, value);
  const setup = new FakeSetup({ token: true, found: [] });
  setup.readPicked = () => TOOL;
  return buildApp({
    on: { fakes, toolFolder: "" },
    program: launchFromDataFolder(null),
    setup: { ports: setup, data: setup },
    ...opts,
  });
}

/** Counts the calls that open or read the tool spreadsheet, and Drive's. */
function counted({ fakes }: Built): () => number {
  let calls = 0;
  const { openSheets, openDrive } = fakes;
  fakes.openSheets = (target) => (calls++, openSheets.call(fakes, target));
  fakes.openDrive = () => (calls++, openDrive.call(fakes));
  return () => calls;
}

/** Its Settings tab has no header row, so no setting can be told. */
function withoutHeader(built: Built): Built {
  built.fakes.sheet(TOOL).tab("Settings").grid[0] = ["A", "B", "C"].map((t) => cell(t));
  return built;
}

/** Google answers nothing. */
function withoutGoogle(built: Built): Built {
  built.fakes.openSheets = () => Promise.reject(googleDown(TOOL));
  return built;
}

describe("the settings", () => {
  it("are every one in SETTINGS, in its order, with the version and the sheet", async () => {
    const view = await settingsOf(appWith());
    expect(view.settings.map((s) => s.name)).toEqual(SETTINGS.map((s) => s.name));
    expect(view).toMatchObject({ version: VERSION, sheet: "test copy", toFix: [], problem: null });
    expect(view.settings.filter((s) => s.value.kind === "needs-fixing")).toEqual([]);
  });

  it("read in the program's format: money, days, formats and cards", async () => {
    const view = await settingsOf(
      appWith({
        "Money format": "1.234,56 €",
        "Missing Receipt Form limit": "1.100,00 €",
        "Date format": "yyyy-mm-dd",
        "Wait for a receipt (days)": "7",
        "Wait for the bank (days)": "1",
        "Personal cards": "1234,5678",
        Currency: "eur",
      }),
    );
    expect(valueOf(view, "Money format")).toEqual(figure("1.234,56 €"));
    expect(valueOf(view, "Missing Receipt Form limit")).toEqual(figure("1.100,00 €"));
    expect(valueOf(view, "Date format")).toEqual(figure("YYYY-MM-DD"));
    expect(valueOf(view, "Wait for a receipt (days)")).toEqual(figure("7 days"));
    expect(valueOf(view, "Wait for the bank (days)")).toEqual(figure("1 day"));
    expect(valueOf(view, "Personal cards")).toEqual(figure("1234, 5678"));
    expect(valueOf(view, "Currency")).toEqual(words("EUR"));
    expect(valueOf(view, "Year folder")).toEqual(words("{year} Demo Finances"));
    expect(valueOf(view, "Item labels")).toEqual(words("Ask Someone, Waiting for the Vendor"));
  });

  it("give a file as a link, with the ID in the address and nowhere else, and no finance sheet's", async () => {
    const view = await settingsOf(appWith({ "Blank form": "https://drive.google.com/file/d/demo-form-id/view" }));
    expect(valueOf(view, "Blank form")).toEqual({
      kind: "link",
      url: "https://drive.google.com/file/d/demo-form-id/view",
    });
    const rest = view.settings.filter((s) => s.value.kind !== "link");
    expect(JSON.stringify({ ...view, settings: rest })).not.toMatch(/demo-form-id|demo-test-copy|demo-tool-test/);
  });

  it("left blank are not set", async () => {
    const view = await settingsOf(appWith({ "Attendee terms": "", "Personal cards": "", "Amazon store": "" }));
    for (const name of ["Attendee terms", "Personal cards", "Amazon store"])
      expect(valueOf(view, name)).toEqual({ kind: "not-set" });
  });

  it("never hold a bank identifier someone typed", async () => {
    const view = await settingsOf(appWith({ "Attendee terms": "Pay to DE00 1234 5678 9012 3456 78" }));
    expect(valueOf(view, "Attendee terms")).toEqual(words("Pay to …"));
  });

  it("never hold a bank identifier typed as a number of days or as a file, which then gets no link", async () => {
    const days = await settingsOf(appWith({ "Wait for a receipt (days)": LONG_NUMBER }));
    expect(valueOf(days, "Wait for a receipt (days)")).toEqual(figure("… days"));
    for (const typed of [IBAN, IBAN.toLowerCase(), LONG_NUMBER, `https://drive.google.com/file/d/${IBAN}/view`]) {
      const view = await settingsOf(appWith({ "Blank form": typed }));
      expect(valueOf(view, "Blank form")).toEqual(words("…"));
      expect(JSON.stringify(view)).not.toMatch(/de00|12345/i);
    }
    // Part of a real ID may look like one: that link opens a file, so it goes out whole.
    const whole = await settingsOf(appWith({ "Blank form": `1a${IBAN}bCd` }));
    expect(valueOf(whole, "Blank form")).toEqual({
      kind: "link",
      url: `https://drive.google.com/file/d/1a${IBAN}bCd/view`,
    });
  });

  it("never hold the ID in a Google link typed into the wrong row", async () => {
    const view = await settingsOf(
      appWith({
        Signer: SHEET_LINK,
        "Shared drive": `https://drive.google.com/drive/folders/${SHORT_ID}?usp=sharing`,
        "Attendee terms": `See drive.google.com/open?id=${SHORT_ID}, or ask`,
      }),
    );
    expect(valueOf(view, "Signer")).toEqual(words("https://docs.google.com/spreadsheets/d/…/edit"));
    expect(valueOf(view, "Attendee terms")).toEqual(words("See drive.google.com/open?id=…, or ask"));
    expect(valueOf(view, "Shared drive")).toEqual(words("https://drive.google.com/drive/folders/…?usp=sharing"));
    expect(JSON.stringify(view)).not.toMatch(/AbCdEf/);
  });

  it.each<[string, Record<string, string>]>([
    ["when all is well", {}],
    ["while another setting needs fixing", { Signer: "" }],
  ])("in My Drive mode, give the folder config.json names in the Shared drive's place, %s", async (_when, values) => {
    const on = demoFakes();
    for (const [name, value] of Object.entries({ "Shared drive": "", ...values })) type(on.fakes, name, value);
    const program = { ...PROGRAM, sharedDriveName: "", myDriveFolderName: "Demo check" };
    const view = await settingsOf(buildApp({ on, program }));
    expect(valueOf(view, "Shared drive")).toEqual(words("Demo check (a My Drive folder)"));
    // Blank here too, and the app has it from nowhere else.
    expect(valueOf(view, "Attendee terms")).toEqual({ kind: "not-set" });
  });
});

describe("the read", () => {
  it("is the one every route goes by: while Settings are in order, opening the page adds none of its own", async () => {
    const built = appWith();
    await get(built.app, "/api/lock");
    const calls = counted(built);
    await settingsOf(built);
    await settingsOf(built);
    expect(calls()).toBe(0);
  });

  it("is made again by each open while a setting needs fixing, so a fix shows without Read Again", async () => {
    const built = appWith({ Signer: "" });
    expect(valueOf(await settingsOf(built), "Signer")).toEqual({ kind: "needs-fixing" });
    type(built.fakes, "Signer", "Another demo signer");
    expect(valueOf(await settingsOf(built), "Signer")).toEqual(words("Another demo signer"));
  });

  it("shows an edit in the tab once Read Again asks, and not before", async () => {
    const built = appWith();
    await settingsOf(built);
    type(built.fakes, "Signer", "Another demo signer");
    expect(valueOf(await settingsOf(built), "Signer")).toEqual(words("The admin"));
    expect(valueOf(await settingsOf(built, "?read=again"), "Signer")).toEqual(words("Another demo signer"));
    // It is the read the others go by too.
    expect(built.ctx.settings.latest().signer).toBe("Another demo signer");
  });

  it.each<[string, () => Built, number]>([
    ["in order", () => appWith(), 200],
    ["with a setting to fix", () => appWith({ Signer: "" }), 200],
    ["with no header row", () => withoutHeader(appWith()), 502],
    ["out of reach", () => withoutGoogle(appWith()), 502],
  ])("writes nothing, in any state: %s", async (_state, build, status) => {
    const built = build();
    const now = () => JSON.stringify([built.fakes.sheet(TOOL).tabs, built.fakes.drive.files]);
    const was = now();
    for (const query of ["", "?read=again"])
      expect((await get(built.app, `/api/settings${query}`)).status).toBe(status);
    expect(now()).toBe(was);
    expect((await post(built.app, "/api/settings", {})).status).toBe(404);
  });
});

describe("a setting to fix", () => {
  it("is named with the server's sentence, while the others still show", async () => {
    const built = appWith({ Signer: "", "Support email": "support" });
    const view = await settingsOf(built);
    expect(view.toFix).toEqual([
      "Row 26, Signer: Fill in its Value.",
      'Row 30, Support email: "support" isn\'t an email address.',
    ]);
    expect([valueOf(view, "Signer"), valueOf(view, "Support email")]).toEqual([
      { kind: "needs-fixing" },
      { kind: "needs-fixing" },
    ]);
    expect(valueOf(view, "Support name")).toEqual(words("Support"));
    expect(view.sheet).toBe("test copy");
  });

  it("has the problem the run panel shows, so there is one, and its stuck view names the setting", async () => {
    const built = appWith({ Signer: "" });
    const lock = await json<LockView & { problemId: string }>(get(built.app, "/api/lock"));
    const { problem } = await settingsOf(built);
    expect(problem).toEqual({ message: SETTINGS_NEED_FIXING, problemId: lock.problemId });
    const stuck = await json<StuckView>(get(built.app, `/api/problems/${problem!.problemId}`));
    expect(stuck.stuck).toBe("Settings need fixing: Signer.");
  });

  it("needs fixing also when its value could be read, as when the test copy's names no Test folder", async () => {
    const view = await settingsOf(appWith({ "Test folder": "" }));
    expect(valueOf(view, "Test folder")).toEqual({ kind: "needs-fixing" });
    expect(view.toFix).toEqual(["Test folder must be filled in, in the test copy's Settings."]);
  });

  it("can be the list of finance sheets, named with its tab, while every setting still shows", async () => {
    const on = demoFakes();
    await listSheets(on.fakes, TOOL, ["26", SHEET_LINK], [2027, `https://docs.google.com/document/d/${ID}/edit`]);
    const view = await settingsOf(buildApp({ on }));
    expect(view.toFix).toEqual([
      "Finance sheets: Row 2, Year: It isn't a four-digit year, such as 2027.",
      "Finance sheets: Row 3, Finance sheet: It is neither a finance sheet link nor a spreadsheet ID.",
    ]);
    expect(view.problem?.message).toBe(SETTINGS_NEED_FIXING);
    expect(view.settings.filter((s) => s.value.kind === "needs-fixing")).toEqual([]);
    expect(JSON.stringify(view)).not.toMatch(/AbCdEf/);
  });

  it("never shows a bank identifier typed in the wrong place", async () => {
    const view = await settingsOf(appWith({ "Support email": IBAN }));
    expect(view.toFix).toHaveLength(1);
    expect(JSON.stringify(view)).not.toMatch(/DE00/);
  });

  it.each([
    ["a folder's", `https://drive.google.com/drive/folders/${ID}`, "https://drive.google.com/drive/folders/…"],
    ["another site's", `https://example.org/files/${ID}`, "https://example.org/files/…"],
  ])("never shows the ID in %s link typed as Blank form", async (_whose, typed, said) => {
    const view = await settingsOf(appWith({ "Blank form": typed }));
    expect(view.toFix).toEqual([expect.stringContaining(`Blank form: "${said}" is neither`)]);
    expect(JSON.stringify(view)).not.toMatch(/AbCdEf/);
  });

  it.each(["Amazon store", "Money format"])("never shows the ID in a sheet's link typed as %s", async (name) => {
    const { toFix } = await settingsOf(appWith({ [name]: SHEET_LINK }));
    expect(toFix.find((s) => s.includes(name))).toContain('"https://docs.google.com/spreadsheets/d/…/edit"');
    expect(JSON.stringify(toFix)).not.toMatch(/AbCdEf/);
  });
});

describe("the sheet the app works on", () => {
  it("is the finance sheet under npm run app when production is asked for", async () => {
    const on = demoFakes();
    type(on.fakes, "Test folder", "");
    await listSheets(on.fakes, TOOL, [2026, PROGRAM.spreadsheetId]);
    on.fakes.drive.files.find((f) => f.id === TOOL)!.name = "Demo tool – settings and state";
    const program = { ...PROGRAM, toolSpreadsheetId: TOOL, testToolSpreadsheetId: null };
    const view = await settingsOf(buildApp({ on, program, production: true }));
    expect(view).toMatchObject({ sheet: "finance sheet", toFix: [], problem: null });
  });

  it("is the finance sheet in the installed app when Test folder is blank, and the test copy when it isn't", async () => {
    expect(await settingsOf(installedApp({ "Test folder": "" }))).toMatchObject({
      sheet: "finance sheet",
      toFix: [],
      problem: null,
    });
    expect(await settingsOf(installedApp())).toMatchObject({ sheet: "test copy", toFix: [], problem: null });
  });

  it("isn't guessed by the installed app while Test folder, which says so, needs fixing", async () => {
    const built = installedApp();
    expect((await settingsOf(built)).sheet).toBe("test copy");
    built.fakes
      .sheet(TOOL)
      .tab("Settings")
      .grid.push(["Test folder", "Twice", ""].map((t) => cell(t)));
    const view = await settingsOf(built, "?read=again");
    expect(view.toFix).toEqual([expect.stringMatching(/^Test folder is in rows/)]);
    expect(view.sheet).toBeNull();
  });
});

describe("when the settings can't be told", () => {
  it("a tab that can't be read is a 502 with the sentence, the problem and the version, and Read Again recovers", async () => {
    const built = appWith();
    const { openSheets } = built.fakes;
    built.fakes.openSheets = () => Promise.reject(googleDown(TOOL));
    const res = await get(built.app, "/api/settings");
    expect(res.status).toBe(502);
    const unread = (await res.json()) as SettingsUnread;
    expect(unread).toEqual({
      error: "The app couldn't reach Google.",
      problemId: expect.any(String),
      version: VERSION,
    });
    expect(built.served).toEqual([expect.stringMatching(/^GET \/api\/settings: google-unreachable \(problem /)]);
    built.fakes.openSheets = openSheets;
    expect((await settingsOf(built, "?read=again")).problem).toBeNull();
  });

  it("the log gets one line for a problem, however often the page is opened, and another once it comes back", async () => {
    const built = appWith();
    const { openSheets } = built.fakes;
    withoutGoogle(built);
    for (const query of ["", "", "?read=again"]) await get(built.app, `/api/settings${query}`);
    expect(built.served).toEqual([expect.stringMatching(/^GET \/api\/settings: google-unreachable/)]);

    // The run panel's lock poll finds Google back, so the next failure is a new problem.
    built.fakes.openSheets = openSheets;
    await get(built.app, "/api/lock");
    withoutGoogle(built);
    for (const query of ["?read=again", ""]) await get(built.app, `/api/settings${query}`);
    expect(built.served).toHaveLength(2);
    expect(new Set(built.served).size).toBe(2);
  });

  it.each<[string, (ports: PortFactory) => Built]>([
    ["npm run app", (ports) => buildApp({ ports })],
    ["the installed app", (ports) => installedApp({}, { ports })],
  ])("%s signs in to Google again after a sign-in failed, and doesn't repeat the failure", async (_app, build) => {
    // On realPorts, which keep a sign-in that failed. It never succeeds here, so nothing reaches the network.
    let signIns = 0;
    const signIn = async (): Promise<never> => {
      signIns++;
      throw googleDown(TOOL);
    };
    const { app } = build((program) => realPorts(program, signIn));
    for (const query of ["", "?read=again"]) expect((await get(app, `/api/settings${query}`)).status).toBe(502);
    expect(signIns).toBe(2);
  });

  it("a tab with no header row is a 502 too, and never a list of settings that aren't set", async () => {
    const res = await get(withoutHeader(appWith()).app, "/api/settings");
    expect(res.status).toBe(502);
    expect(((await res.json()) as SettingsUnread).error).toMatch(/The Settings tab has no header row/);
  });

  it("a shared drive Google can't check is a problem, and the settings still show", async () => {
    const built = appWith();
    built.fakes.openDrive = () => Promise.reject(googleDown(TOOL));
    const view = await settingsOf(built);
    expect(view.problem).toEqual({ message: "The app couldn't reach Google.", problemId: expect.any(String) });
    expect(view.toFix).toEqual([]);
    expect(valueOf(view, "Signer")).toEqual(words("The admin"));
  });
});

describe("what the settings say", () => {
  it("reaches neither the server's log nor a problem report", async () => {
    const planted = {
      "Program name": "Planted program",
      "Legal name": "Planted legal name",
      "Attendee terms": "Planted terms",
      "Support email": "planted without an at sign",
    };
    const built = appWith({ ...planted, Signer: "" });
    const view = await settingsOf(built, "?read=again");
    expect(JSON.stringify(view)).toContain("Planted legal name");
    const { text } = await json<ReportPreview>(
      post(built.app, "/api/problems/report/preview", { problemId: view.problem!.problemId, words: "Odd." }),
    );
    built.fakes.openSheets = () => Promise.reject(googleDown(TOOL));
    await get(built.app, "/api/settings?read=again");
    expect(text).toContain("Signer");
    expect(built.served).toHaveLength(1);
    expect([text, ...built.served].join("\n")).not.toMatch(/planted/i);
    expect([text, ...built.served].join("\n")).not.toContain(PROGRAM.sharedDriveName);
  });
});

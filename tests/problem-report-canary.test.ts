// The canary (#77, plan 77 §3.4, PR 107's pattern), at the module level: plant a marker in every input a problem
// could carry (the error's message and stack, a bank identifier, a sheet ID, a folder name, an email, an amount,
// Amazon's URL, the lock's Person and Process, the log's text columns, Settings values, the Mac's and the user's
// names) and assert the report holds none of them. Only the error's own text, kept for the admin's Mac, holds the
// message, with the IBAN scrubbed. Synthetic values only.

import { describe, expect, it } from "vitest";
import { classifyError } from "../src/shared/problem-report/classify";
import { cleanError, errorText } from "../src/shared/problem-report/frames";
import { checkReport, cleanWords } from "../src/shared/problem-report/gate";
import { buildReport, parseRunId, type LogSummaryRow, type RunId } from "../src/shared/problem-report/report";

const IBAN = "DE00123456780000009876";
const MARKERS = {
  message: "CanaryMessageText",
  sheetId: "1CanarySheetIdAbCdEfGhIjKlMnOpQrStUv",
  folder: "Canary Folder Name",
  email: "canary.person@example.org",
  amount: "€98.76",
  amazonUrl: "https://www.example.org/ap/signin?canaryquery=1",
  person: "Canary Admin",
  process: "Canary-MacBook",
  user: "canaryuser",
  vendor: "Canary Vendor",
  /** The vendor as a function name, which can't hold a space: planted in the stack as it is written here. */
  vendorFunction: "CanaryVendorFunction",
  rowIs: "01.10.2026 · Canary Vendor · €98.76",
  oldValue: "Canary old value",
  what: "Canary file name.pdf",
  program: "Canary Program",
  support: "Canary Support",
  supportEmail: "canary.support@example.org",
  countName: "Canary paid",
  runName: "Canary run name",
  settingName: "Canary Setting",
} as const;

const ROOT = `/Users/${MARKERS.user}/Apps/books-app`;
const CATALOGUE = { runs: ["Mark rows that need no receipt"] };

/** Where the planted error was thrown: the app's folder, and places in it and beside it as a stack names them. */
interface Places {
  root: string;
  header: string;
  handler: string;
  run: string;
  /** Paths outside the app, each with a planted value in it. */
  outside: string[];
}

const CHECKOUT: Places = {
  root: ROOT,
  header: `${ROOT}/src/shared/sheet-cells.ts:63:9`,
  handler: `${ROOT}/src/app/server/app.ts:155:12`,
  run: `file://${ROOT}/src/app/server/runs.ts:70:28`,
  outside: [],
};

/** The installed app, in the Library folder of a Mac user whose name must never get out. */
const HOME = `/Users/${MARKERS.user}/Library/Application Support/ACU Intl Books`;
const RELEASE = `${HOME}/releases/0.3.0`;
const INSTALLED: Places = {
  root: RELEASE,
  header: `file://${encodeURI(RELEASE)}/server/index.js:9120:9`,
  handler: `file://${encodeURI(RELEASE)}/server/index.js:155:12`,
  run: `file://${encodeURI(RELEASE)}/server/live-window-DwERdncA.js:70:28`,
  outside: [
    `${HOME}/data/cache/${MARKERS.what}`,
    `${HOME}/releases/0.2.0/server/index.js`,
    `/Users/${MARKERS.user}/${MARKERS.process}/server/index.js`,
    `${RELEASE}/server/../../../data/${MARKERS.vendorFunction}/index.js`,
    `${RELEASE}/server/${MARKERS.vendorFunction}.js`,
  ],
};

function runId(text: string): RunId {
  const id = parseRunId(text);
  if (id === null) throw new Error(`not a run ID: ${text}`);
  return id;
}

/** An error as a step could throw it, its message full of values, its stack through the app and elsewhere. */
function plantedError(places: Places): Error {
  const message = [
    `${MARKERS.message}: no header in ${MARKERS.folder} (sheet ${MARKERS.sheetId})`,
    `paid ${MARKERS.amount} from ${IBAN} to ${MARKERS.vendor}, signed in as ${MARKERS.email}`,
    `page ${MARKERS.amazonUrl}`,
  ].join("\n");
  const err = new Error(message);
  err.name = "HeaderNotFoundError";
  err.stack = [
    `HeaderNotFoundError: ${message}`,
    `    at findHeader (${places.header})`,
    `    at ${MARKERS.vendorFunction} (/Users/${MARKERS.user}/${MARKERS.process}/x.js:1:1)`,
    // A function named from data at run time, in the app's own code: the report drops its name, not the frame.
    `    at handlers.${MARKERS.vendorFunction} (${places.handler})`,
    `    at run (${places.run})`,
    ...places.outside.map((path) => `    at ${MARKERS.vendorFunction} (${path}:1:1)`),
  ].join("\n");
  return err;
}

/** The run's log rows as the log holds them: the text columns carry values; the summary takes none. */
function loggedRows(run: RunId): LogSummaryRow[] {
  return [1, 2, 3].map((n) => ({
    time: `2026-11-19T14:30:0${n}+01:00`,
    change: n,
    kind: "cell" as const,
    where: "Finance sheet" as const,
    ...{
      run,
      person: `${MARKERS.person} (${MARKERS.email})`,
      why: `Filing for ${MARKERS.vendor}`,
      oldValue: MARKERS.oldValue,
      newValue: `${MARKERS.amount} ${IBAN}`,
      what: MARKERS.what,
      from: MARKERS.folder,
      to: MARKERS.sheetId,
      rowIs: MARKERS.rowIs,
    },
  }));
}

/** Everything that must never be in a report: every Settings text value, the IDs, who is signed in, the Mac. */
const DENY = [
  MARKERS.program,
  MARKERS.folder,
  MARKERS.sheetId,
  MARKERS.support,
  MARKERS.supportEmail,
  MARKERS.vendor,
  MARKERS.vendorFunction,
  MARKERS.email,
  MARKERS.process,
  MARKERS.user,
  `/Users/${MARKERS.user}`,
];

function plantedReport(places = CHECKOUT): { text: string; err: Error } {
  const err = plantedError(places);
  const run = runId("20261119-143000-3fa9c1");
  const words = cleanWords(
    `It stopped on the ${MARKERS.vendor} row in ${MARKERS.folder}, ask ${MARKERS.support} at ${MARKERS.supportEmail}. ${IBAN.slice(0, 4)} ${IBAN.slice(4)}`,
    DENY,
  );
  if (!words.ok) throw new Error(`words refused: ${words.refused}`);
  const text = buildReport(
    {
      id: runId("20261119-143200-0b7e2d"),
      made: { now: new Date("2026-11-19T13:32:00Z"), offsetMinutes: 60 },
      version: "0.1.0",
      node: process.version,
      os: "24.1.0",
      sheet: "test copy",
      code: classifyError(err, "failed"),
      where: { run: MARKERS.runName, step: { n: 2, of: 3 } },
      outcome: "failed",
      counts: { marked: 2, [MARKERS.countName]: 1 },
      error: cleanError(err, places.root),
      amazonPage: "foreign",
      log: {
        readable: true,
        run,
        year: 2026,
        rows: 3,
        masked: 1,
        started: true,
        finished: false,
        shown: loggedRows(run),
        earlier: 0,
      },
      errorFile: "on the Mac",
      words: words.words,
    },
    DENY,
    CATALOGUE,
  );
  return { text, err };
}

/** A report that kept the planted frame's function name by mistake. */
function leakedReport(): string {
  return [
    "Problem report v1",
    "Report: 20261119-143200-0b7e2d",
    "Made: 19.11.2026 14:32 (+01:00)",
    "Version: 0.1.0 · Node: v22.11.0 · macOS: 24.1.0",
    "Sheet: test copy",
    "What went wrong: A step of the run failed.",
    "Error: HeaderNotFoundError",
    "In the code:",
    "  findHeader (src/shared/sheet-cells.ts:63:9)",
    `  ${MARKERS.vendorFunction} ((elsewhere))`,
    "",
  ].join("\n");
}

describe("the problem report canary", () => {
  it("holds no planted value, and passes the gate", () => {
    const { text } = plantedReport();
    expect(checkReport(text, DENY, CATALOGUE)).toEqual({ ok: true });
    for (const [what, marker] of Object.entries(MARKERS)) {
      expect(text.toLowerCase(), what).not.toContain(marker.toLowerCase());
    }
    expect(text).not.toContain(IBAN);
    expect(text).not.toContain("9876");
    expect(text).toMatch(/^Error: HeaderNotFoundError$/m);
    expect(text).toContain("\n  (anonymous) (src/app/server/app.ts:155:12)\n");
  });

  it("holds no planted value from the installed app, whose own path has the user's name in it, and passes the gate", () => {
    const { text, err } = plantedReport(INSTALLED);
    expect(err.stack).toContain(`file:///Users/${MARKERS.user}/Library/Application%20Support/`);
    expect(checkReport(text, DENY, CATALOGUE)).toEqual({ ok: true });
    for (const [what, marker] of Object.entries(MARKERS)) {
      expect(text.toLowerCase(), what).not.toContain(marker.toLowerCase());
    }
    expect(text).not.toMatch(/9876|Users|Library|ACU|releases|0\.3\.0|0\.2\.0/);
    expect(text).toContain(
      [
        "In the code:",
        "  findHeader (server/index.js:9120:9)",
        "  (anonymous) ((elsewhere))",
        "  (anonymous) (server/index.js:155:12)",
        "  run (server/live-window-DwERdncA.js:70:28)",
        ...INSTALLED.outside.map(() => "  (anonymous) ((elsewhere))"),
        "Amazon page:",
      ].join("\n"),
    );
  });

  it("keeps the message only in the error's own text, for the admin's Mac, with the IBAN scrubbed", () => {
    const { err } = plantedReport();
    const raw = errorText(err);
    expect(raw).toContain(MARKERS.message);
    expect(raw).not.toContain(IBAN);
  });

  it("holds no planted value in the settings form of Where", () => {
    const text = buildReport(
      {
        id: runId("20261119-143200-0b7e2d"),
        made: { now: new Date("2026-11-19T13:32:00Z"), offsetMinutes: 60 },
        version: "0.1.0",
        node: "v22.11.0",
        os: "24.1.0",
        sheet: "finance sheet",
        code: "settings-need-fixing",
        where: { settings: [MARKERS.settingName, "Support email", MARKERS.program] },
      },
      DENY,
      { runs: [] },
    );
    expect(text).toContain("Where: Settings: Support email\n");
    expect(text.toLowerCase()).not.toContain("canary");
    expect(checkReport(text, DENY, { runs: [] })).toEqual({ ok: true });
  });

  it("would see the stack's planted function name if it reached the report", () => {
    const leaked = leakedReport();
    expect(checkReport(leaked.replace(MARKERS.vendorFunction, "findRow"), DENY, CATALOGUE)).toEqual({ ok: true });
    expect(leaked.toLowerCase()).toContain(MARKERS.vendorFunction.toLowerCase());
    expect(checkReport(leaked, DENY, CATALOGUE)).toMatchObject({ ok: false, rule: "deny" });
  });
});

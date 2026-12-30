// Building a problem report's text (#77, plan 77 §3.1, §3.2): only typed fields, in the allow-list's lines, and
// every report the module can build passes the gate. Synthetic values only.

import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { LOG_KINDS, LOG_WHERE } from "../src/shared/log/format";
import { PROBLEM_CODES } from "../src/shared/problem-report/codes";
import { cleanError, type CleanError } from "../src/shared/problem-report/frames";
import { checkReport } from "../src/shared/problem-report/gate";
import {
  buildReport,
  parseRunId,
  type LogSummary,
  type LogSummaryRow,
  type ReportInput,
  type RunId,
} from "../src/shared/problem-report/report";
import { UPDATE_STEPS, type UpdateCheck, type UpdateStep } from "../src/shared/problem-report/update-check";
import type { Outcome } from "../src/shared/run-steps";

function runId(text: string): RunId {
  const id = parseRunId(text);
  if (id === null) throw new Error(`not a run ID: ${text}`);
  return id;
}

const REPORT_ID = runId("20261119-143200-0b7e2d");
const RUN = runId("20261119-143000-3fa9c1");
const CATALOGUE = { runs: ["Mark rows that need no receipt"] };

const ERROR: CleanError = {
  class: "HeaderNotFoundError",
  status: null,
  code: null,
  frames: [
    { fn: "findHeader", file: "src/shared/sheet-cells.ts", line: 63, column: 9 },
    { fn: "markNoReceiptTab", file: "src/tools/receipts-inbox/no-receipt.ts", line: 88, column: 20 },
    { fn: "Gaxios._request", file: "node_modules/gaxios", line: null, column: null },
    { fn: "(anonymous)", file: "(elsewhere)", line: null, column: null },
  ],
};

function row(n: number, kind: LogSummaryRow["kind"], where: LogSummaryRow["where"]): LogSummaryRow {
  return { time: `2026-11-19T14:30:0${n}+01:00`, change: n, kind, where };
}

const LOG: LogSummary = {
  readable: true,
  run: RUN,
  year: 2026,
  rows: 12,
  masked: 0,
  started: true,
  finished: false,
  shown: [row(2, "run started", "Tool spreadsheet"), row(5, "cell", "Finance sheet")],
  earlier: 10,
};

const BASE: ReportInput = {
  id: REPORT_ID,
  made: { now: new Date("2026-11-19T13:32:40Z"), offsetMinutes: 60 },
  version: "0.1.0",
  node: "v22.11.0",
  os: "24.1.0",
  sheet: "test copy",
  code: "sheet-layout",
};

describe("buildReport", () => {
  it("writes the plan's example, line for line", () => {
    const text = buildReport(
      {
        ...BASE,
        where: { run: "Mark rows that need no receipt", step: { n: 2, of: 3 } },
        outcome: "failed",
        counts: { marked: 12 },
        error: ERROR,
        log: LOG,
        errorFile: "on the Mac",
        words: "I started the run after the bank import\nand it stopped.",
      },
      [],
      CATALOGUE,
    );
    expect(text).toBe(
      [
        "Problem report v1",
        "Report: 20261119-143200-0b7e2d",
        "Made: 19.11.2026 14:32 (+01:00)",
        "Version: 0.1.0 · Node: v22.11.0 · macOS: 24.1.0",
        "Sheet: test copy",
        "What went wrong: A tab's columns aren't where the app expects them, so it can't use that tab.",
        "Where: Mark rows that need no receipt, step 2 of 3",
        "Outcome: failed",
        "Done before it stopped: marked 12",
        "Error: HeaderNotFoundError",
        "In the code:",
        "  findHeader (src/shared/sheet-cells.ts:63:9)",
        "  markNoReceiptTab (src/tools/receipts-inbox/no-receipt.ts:88:20)",
        "  Gaxios._request (node_modules/gaxios)",
        "  (anonymous) ((elsewhere))",
        "Log: run 20261119-143000-3fa9c1, Log 2026, 12 rows (0 masked), run started: yes, run finished: no",
        "Log rows:",
        "  10 earlier rows not shown",
        "  14:30:02 · 20261119-143000-3fa9c1-2 · run started · Tool spreadsheet",
        "  14:30:05 · 20261119-143000-3fa9c1-5 · cell · Finance sheet",
        "Error text: on the admin's Mac, problem-reports/20261119-143200-0b7e2d-error.txt",
        "In your words:",
        "  I started the run after the bank import",
        "  and it stopped.",
        "",
      ].join("\n"),
    );
    expect(checkReport(text, [], CATALOGUE)).toEqual({ ok: true });
  });

  it("writes only the lines a report must have when it has nothing else", () => {
    expect(buildReport({ ...BASE, code: "admin-report", sheet: "finance sheet" }, [], CATALOGUE)).toBe(
      [
        "Problem report v1",
        "Report: 20261119-143200-0b7e2d",
        "Made: 19.11.2026 14:32 (+01:00)",
        "Version: 0.1.0 · Node: v22.11.0 · macOS: 24.1.0",
        "Sheet: finance sheet",
        "What went wrong: Sent by the admin from Report a Problem.",
        "",
      ].join("\n"),
    );
  });

  it("writes an error's status and code, an Amazon page, a log that couldn't be read and a negative offset", () => {
    const text = buildReport(
      {
        ...BASE,
        made: { now: new Date("2026-11-19T13:32:40Z"), offsetMinutes: -300 },
        code: "google-unreachable",
        error: { class: "TypeError", status: 503, code: "ECONNRESET", frames: [] },
        amazonPage: "foreign",
        log: { readable: false, run: RUN },
      },
      [],
      CATALOGUE,
    );
    expect(text).toContain("Made: 19.11.2026 08:32 (-05:00)\n");
    expect(text).toContain("Error: TypeError · status 503 · code ECONNRESET\n");
    expect(text).not.toContain("In the code:");
    expect(text).toContain("Amazon page: foreign\n");
    expect(text).toContain("Log: run 20261119-143000-3fa9c1, not readable now\n");
    expect(text).not.toContain("Log rows:");
    expect(checkReport(text, [], CATALOGUE)).toEqual({ ok: true });
  });

  describe("the last update check (#701)", () => {
    const at = "2026-11-19T08:12:00Z";
    const install = (step: UpdateStep, to = "0.5.0"): UpdateCheck => ({
      unreachable: true,
      at,
      failed: { what: "install", to, step },
    });
    const CHECKS: [UpdateCheck, string][] = [
      [{ none: true, at }, "19.11.2026 09:12 (+01:00), no update"],
      [{ from: "0.3.0", to: "0.4.0", at }, "19.11.2026 09:12 (+01:00), updated from 0.3.0 to 0.4.0"],
      // A file from before launch.sh said when, and what failed.
      [{ unreachable: true }, "time unknown, failed"],
      [
        { unreachable: true, at, failed: { what: "check", curl: 22, since: "2026-11-01T08:00:00Z" } },
        "19.11.2026 09:12 (+01:00), failed: no answer (curl 22), failing since 01.11.2026 09:00 (+01:00)",
      ],
      [
        { unreachable: true, at, failed: { what: "check", curl: 0, since: at } },
        "19.11.2026 09:12 (+01:00), failed: the answer names no release, failing since 19.11.2026 09:12 (+01:00)",
      ],
      // A version that looks like an amount.
      [
        install("checksum", "0.10.12"),
        "19.11.2026 09:12 (+01:00), the update to 0.10.12 didn't install: the checksum doesn't match",
      ],
    ];

    it.each(CHECKS)("%j", (updateCheck, says) => {
      const text = buildReport({ ...BASE, updateCheck }, [], CATALOGUE);
      expect(text.split("\n")[4]).toBe(`Update check: ${says}`);
      expect(text).not.toMatch(/github|\/Users\//i);
      expect(checkReport(text, [], CATALOGUE)).toEqual({ ok: true });
    });

    it.each(Object.keys(UPDATE_STEPS) as UpdateStep[])("passes the gate with the step %s", (step) => {
      const text = buildReport({ ...BASE, updateCheck: install(step) }, [], CATALOGUE);
      expect(text).toContain(`didn't install: ${UPDATE_STEPS[step]}\n`);
      expect(checkReport(text, [], CATALOGUE)).toEqual({ ok: true });
    });
  });

  it("names Settings by the names this version knows, and drops a name typed in the sheet", () => {
    const text = buildReport(
      {
        ...BASE,
        code: "settings-need-fixing",
        where: { settings: ["Receipt window (days after)", "Example Vendor GmbH", "Support email"] },
      },
      [],
      CATALOGUE,
    );
    expect(text).toContain("Where: Settings: Receipt window (days after), Support email\n");
    expect(text).not.toContain("Example");
    const none = buildReport(
      { ...BASE, code: "settings-need-fixing", where: { settings: ["Typed Here"] } },
      [],
      CATALOGUE,
    );
    expect(none).toContain("Where: Settings\n");
    expect(checkReport(text, [], CATALOGUE)).toEqual({ ok: true });
    expect(checkReport(none, [], CATALOGUE)).toEqual({ ok: true });
  });

  it("drops a run name the catalogue doesn't hold, and a step that can't be", () => {
    const unknown = buildReport(
      { ...BASE, where: { run: "Pay Example Vendor", step: { n: 1, of: 2 } } },
      [],
      CATALOGUE,
    );
    expect(unknown).toContain("Where: step 1 of 2\n");
    expect(unknown).not.toContain("Example");
    const badStep = buildReport(
      { ...BASE, where: { run: "Mark rows that need no receipt", step: { n: 3, of: 2 } } },
      [],
      CATALOGUE,
    );
    expect(badStep).toContain("Where: Mark rows that need no receipt\n");
    expect(buildReport({ ...BASE, where: { run: "Pay Example Vendor" } }, [], CATALOGUE)).not.toContain("Where:");
  });

  it("keeps only counts with a plain name and a whole number, and says nothing when none is left", () => {
    const text = buildReport(
      {
        ...BASE,
        outcome: "stopped",
        counts: { marked: 3, "Example Vendor": 1, "paid 12.34": 2, skipped: 1.5, "rows left": 4 },
      },
      [],
      CATALOGUE,
    );
    expect(text).toContain("Done before it stopped: marked 3, rows left 4\n");
    expect(buildReport({ ...BASE, outcome: "failed", counts: {} }, [], CATALOGUE)).toContain(
      "Done before it stopped: nothing\n",
    );
    expect(buildReport({ ...BASE, counts: { marked: 3 } }, [], CATALOGUE)).not.toContain("Done before it stopped");
  });

  it("calls a version, Node or macOS of the wrong shape unknown", () => {
    const text = buildReport({ ...BASE, version: "dev build", node: "v22", os: "Example-Mac.local" }, [], CATALOGUE);
    expect(text).toContain("Version: unknown · Node: unknown · macOS: unknown\n");
    expect(checkReport(text, [], CATALOGUE)).toEqual({ ok: true });
  });

  it("holds only each log row's Time, Change, Kind and Where, the last 50, and counts the rest", () => {
    const shown = Array.from({ length: 60 }, (_, i) => ({
      time: "2026-11-19T14:30:00+01:00",
      change: i + 1,
      kind: "cell" as const,
      where: "Finance sheet" as const,
      // A row as the log holds it carries values; none of them may reach the report.
      ...{ person: "Example Admin (admin@example.org)", oldValue: "Example Vendor", rowIs: "01.10.2026 · €12.34" },
    }));
    const text = buildReport({ ...BASE, log: { ...LOG, rows: 70, shown, earlier: 10 } }, [], CATALOGUE);
    const rows = text.split("\n").filter((l) => l.startsWith("  14:30:00 · "));
    expect(rows).toHaveLength(50);
    expect(rows[0]).toBe("  14:30:00 · 20261119-143000-3fa9c1-11 · cell · Finance sheet");
    expect(text).toContain("  20 earlier rows not shown\n");
    expect(text).not.toMatch(/Example|admin@|12\.34/);
    expect(checkReport(text, [], CATALOGUE)).toEqual({ ok: true });
  });

  it("writes one row and one earlier row in the singular, and a time it can't read as dashes", () => {
    const text = buildReport(
      {
        ...BASE,
        log: { ...LOG, rows: 1, masked: 1, shown: [{ ...row(1, "cell", "Drive"), time: "soon" }], earlier: 1 },
      },
      [],
      CATALOGUE,
    );
    expect(text).toContain(", Log 2026, 1 row (1 masked), ");
    expect(text).toContain("  1 earlier row not shown\n  --:--:-- · 20261119-143000-3fa9c1-1 · cell · Drive\n");
    expect(checkReport(text, [], CATALOGUE)).toEqual({ ok: true });
  });

  const OUTCOMES: (Outcome | undefined)[] = ["finished", "stopped", "failed", "lost-lock", undefined];
  const CASES = PROBLEM_CODES.flatMap((code) =>
    OUTCOMES.flatMap((outcome) => [true, false].map((withLog) => [code, outcome ?? "none", withLog] as const)),
  );

  it.each(CASES)("renders %s, outcome %s, with a log %s, and passes the gate", (code, outcome, withLog) => {
    const shown = LOG_KINDS.map((kind, i) => row(i + 1, kind, LOG_WHERE[i % LOG_WHERE.length]!));
    const text = buildReport(
      {
        ...BASE,
        code,
        outcome: outcome === "none" ? undefined : outcome,
        counts: { marked: 2, skipped: 0 },
        where: { run: "Mark rows that need no receipt", step: { n: 1, of: 1 } },
        error: ERROR,
        amazonPage: "captcha",
        log: withLog ? { ...LOG, shown } : undefined,
        errorFile: withLog ? "beside" : "on the Mac",
        words: "It stopped.",
      },
      [],
      CATALOGUE,
    );
    expect(checkReport(text, [], CATALOGUE)).toEqual({ ok: true });
  });
});

describe("buildReport and a function name that holds a deny-list value", () => {
  /** Text Settings' values, as the repo itself gives them (program.ts and the sandbox's demo program). */
  const DENY = ["Demo program", "Personal cards", "Bank statements", "Amazon", "Demo support", "support@example.org"];
  const ROOT = "/Users/example-admin/Apps/books-app";

  /** The frame lines of a report's `In the code:` block. */
  function frameLines(text: string): string[] {
    const lines = text.split("\n");
    const start = lines.indexOf("In the code:");
    if (start < 0) return [];
    const block: string[] = [];
    for (const line of lines.slice(start + 1)) {
      if (!line.startsWith("  ")) break;
      block.push(line);
    }
    return block;
  }

  it("reports an Amazon problem thrown through app.ts's `amazon` property, without the function's name", () => {
    const openAmazon = (): never => {
      throw new Error("unexpected page");
    };
    // As src/app/server/app.ts has it: `amazon: () => ports.openAmazon()`. V8 names the frame `amazon`.
    const deps = { amazon: () => openAmazon() };
    let err: Error | undefined;
    try {
      deps.amazon();
    } catch (e) {
      err = e as Error;
    }
    if (err === undefined || err.stack === undefined) throw new Error("no error");
    // This file stands in for app.ts, so V8's own name for the frame is what the report gets.
    const appFile = `${ROOT}/src/app/server/app.ts`;
    // Three forms of this file's path: its URL, its native path and, on Windows, the native path with `/`, which
    // Vitest's stack shows there (`D:/a/...`). On macOS and Linux the last two are the same.
    const native = fileURLToPath(import.meta.url);
    err.stack = err.stack
      .replaceAll(import.meta.url, appFile)
      .replaceAll(native, appFile)
      .replaceAll(native.replaceAll("\\", "/"), appFile);
    const clean = cleanError(err, ROOT);
    const named = clean.frames.find((f) => /(^|\.)amazon$/.test(f.fn) && f.file === "src/app/server/app.ts");
    if (named === undefined) throw new Error("no amazon frame");

    const input: ReportInput = {
      ...BASE,
      code: "amazon-unexpected-page",
      outcome: "failed",
      error: clean,
      amazonPage: "foreign",
    };
    const text = buildReport(input, DENY, { runs: [] });
    expect(checkReport(text, [], { runs: [] })).toEqual({ ok: true });
    expect(checkReport(text, DENY, { runs: [] })).toEqual({ ok: true });
    // The frame keeps its file, line and column; only its name goes.
    expect(frameLines(text)).toContain(`  (anonymous) (src/app/server/app.ts:${named.line}:${named.column})`);
    // No frame holds the value as a word (`openAmazon`, this file's own function, holds it only inside one).
    expect(frameLines(text).join("\n")).not.toMatch(/(?<![\p{L}\p{N}])amazon(?![\p{L}\p{N}])/iu);
  });

  it("drops each function name that holds a value, and never shows one, keeping every frame's place", () => {
    const deny = ["Fundraiser", "Example Vendor GmbH"];
    const error: CleanError = {
      class: "Error",
      status: null,
      code: null,
      frames: [
        { fn: "findHeader", file: "src/shared/sheet-cells.ts", line: 63, column: 9 },
        { fn: "Fundraiser.run", file: "src/tools/fill-categories/plan.ts", line: 4, column: 2 },
        { fn: "handlers.FUNDRAISER", file: "src/app/server/app.ts", line: 155, column: 12 },
        { fn: "fundraiser", file: "node_modules/example-package", line: null, column: null },
      ],
    };
    const text = buildReport({ ...BASE, error }, deny, CATALOGUE);
    expect(frameLines(text)).toEqual([
      "  findHeader (src/shared/sheet-cells.ts:63:9)",
      "  (anonymous) (src/tools/fill-categories/plan.ts:4:2)",
      "  (anonymous) (src/app/server/app.ts:155:12)",
      "  (anonymous) (node_modules/example-package)",
    ]);
    expect(text.toLowerCase()).not.toContain("fundraiser");
    expect(checkReport(text, deny, CATALOGUE)).toEqual({ ok: true });
  });

  it("keeps a function name that holds a value only inside a longer word, as the gate passes it", () => {
    const error: CleanError = {
      class: "Error",
      status: null,
      code: null,
      frames: [{ fn: "openAmazon", file: "src/app/server/app.ts", line: 155, column: 12 }],
    };
    const text = buildReport({ ...BASE, error }, DENY, CATALOGUE);
    expect(frameLines(text)).toEqual(["  openAmazon (src/app/server/app.ts:155:12)"]);
    expect(checkReport(text, DENY, CATALOGUE)).toEqual({ ok: true });
  });

  it("still fails the gate closed when a value reaches a frame line by another road", () => {
    const error: CleanError = {
      class: "Error",
      status: null,
      code: null,
      frames: [{ fn: "deps.amazon", file: "src/app/server/app.ts", line: 155, column: 12 }],
    };
    // A caller that builds with the wrong deny list: the gate, given the real one, still stops the report.
    const built = buildReport({ ...BASE, error }, [], CATALOGUE);
    expect(frameLines(built)).toEqual(["  deps.amazon (src/app/server/app.ts:155:12)"]);
    expect(checkReport(built, DENY, CATALOGUE)).toMatchObject({ ok: false, rule: "deny", part: "generated" });
    // A report written by hand.
    const byHand = [
      "Problem report v1",
      "Report: 20261119-143200-0b7e2d",
      "Made: 19.11.2026 14:32 (+01:00)",
      "Version: 0.1.0 · Node: v22.11.0 · macOS: 24.1.0",
      "Sheet: test copy",
      "What went wrong: A step of the run failed.",
      "Error: Error",
      "In the code:",
      "  amazon (src/app/server/app.ts:155:12)",
      "",
    ].join("\n");
    expect(checkReport(byHand, [], CATALOGUE)).toEqual({ ok: true });
    expect(checkReport(byHand, DENY, CATALOGUE)).toEqual({ ok: false, rule: "deny", part: "generated", line: 9 });
  });
});

describe("parseRunId", () => {
  it("takes a run ID's shape only", () => {
    expect(parseRunId("20261119-143000-3fa9c1")).toBe("20261119-143000-3fa9c1");
    expect(parseRunId("20261119-143000-3FA9C1")).toBeNull();
    expect(parseRunId(" 20261119-143000-3fa9c1")).toBeNull();
    expect(parseRunId("1AbCdEfGhIjKlMnOpQrStUvWxYz")).toBeNull();
  });
});

// The gate on a problem report's final text (#77, plan 77 §3.3, §3.4): every line before the admin's words is a
// known key with a value of its shape, and no line holds a bank identifier, an email, a link, a Drive-ID-shaped
// run, an amount or a deny-list value. The admin's own words are cleaned first (Q3 (a)). Synthetic values only.

import { describe, expect, it } from "vitest";
import { scrubBankIds } from "../src/shared/bank-ids";
import { checkReport, cleanWords, MAX_WORDS, WORDS_REFUSED } from "../src/shared/problem-report/gate";
import { buildReport, parseRunId, type ReportInput, type RunId } from "../src/shared/problem-report/report";
import { SETTINGS } from "../src/shared/settings";

const RUN = "20261119-143000-3fa9c1";
const REPORT_ID = "20261119-143200-0b7e2d";

/** The app's kinds of run, by their `what`, as the gate is given them. */
const CATALOGUE = { runs: ["Mark rows that need no receipt"] };

function check(text: string, deny: readonly string[], catalogue = CATALOGUE) {
  return checkReport(text, deny, catalogue);
}

function runId(text: string): RunId {
  const id = parseRunId(text);
  if (id === null) throw new Error(`not a run ID: ${text}`);
  return id;
}

const BASE: ReportInput = {
  id: runId(REPORT_ID),
  made: { now: new Date("2026-11-19T13:32:40Z"), offsetMinutes: 60 },
  version: "0.1.0",
  node: "v22.11.0",
  os: "24.1.0",
  sheet: "test copy",
  code: "admin-report",
};

/** A report built with the admin's words, as cleanWords gave them. */
function reportWith(words: string): string {
  return buildReport({ ...BASE, words }, [], CATALOGUE);
}

/** A long note, as a pasted email thread is: `length` characters of plain sentences. */
function note(length: number): string {
  return "It stopped again. ".repeat(200).slice(0, length - 1) + " ";
}

/** The program's legal name and its signer, as Settings hold them. */
const NAMES = ["Example Vendor GmbH", "Erika Example"];
const NBSP = String.fromCodePoint(0xa0);

/** A report as the plan's example shows it (§3.2), written out by hand. */
const GOOD = [
  "Problem report v1",
  `Report: ${REPORT_ID}`,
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
  "  planCategories (src/tools/fill-categories/plan.ts:4:2)",
  "  Gaxios._request (node_modules/gaxios)",
  "  process.processTicksAndRejections (node:internal)",
  "  (anonymous) ((elsewhere))",
  `Log: run ${RUN}, Log 2026, 12 rows (0 masked), run started: yes, run finished: no`,
  "Log rows:",
  "  10 earlier rows not shown",
  `  14:30:02 · ${RUN}-1 · run started · Tool spreadsheet`,
  `  14:30:05 · ${RUN}-2 · cell · Finance sheet`,
  `Error text: on the admin's Mac, problem-reports/${REPORT_ID}-error.txt`,
  "In your words:",
  "  I started the run after the bank import and it stopped.",
  "",
].join("\n");

/** GOOD with one line replaced, or a line added before the words. */
function withLine(match: string, line: string): string {
  return GOOD.split("\n")
    .map((l) => (l.startsWith(match) ? line : l))
    .join("\n");
}
function addBeforeWords(line: string): string {
  return GOOD.replace("In your words:", `${line}\nIn your words:`);
}
function withWords(words: string): string {
  return GOOD.replace("  I started the run after the bank import and it stopped.", words);
}

describe("checkReport", () => {
  it("passes the plan's example", () => {
    expect(check(GOOD, [])).toEqual({ ok: true });
  });

  it("passes a report with only the lines it must have", () => {
    const minimal = GOOD.split("\n").slice(0, 6).join("\n");
    expect(check(minimal, [])).toEqual({ ok: true });
  });

  it("passes a log that couldn't be read, a finance sheet, an Amazon page and an error with status and code", () => {
    const text = addBeforeWords("Amazon page: foreign")
      .replace(/Log: run .*\n/, `Log: run ${RUN}, not readable now\n`)
      .replace("Sheet: test copy", "Sheet: finance sheet")
      .replace("Error: HeaderNotFoundError", "Error: TypeError · status 503 · code ECONNRESET");
    expect(check(text, [])).toEqual({ ok: true });
  });

  it("passes settings by name, a step alone, one log row and nothing done", () => {
    for (const where of ["Where: Settings: Receipt window (days after), Support email", "Where: step 1 of 1"]) {
      expect(check(withLine("Where:", where), [])).toEqual({ ok: true });
    }
    expect(check(withLine("Done before it stopped:", "Done before it stopped: nothing"), [])).toEqual({
      ok: true,
    });
    const oneRow = withLine(
      "Log:",
      `Log: run ${RUN}, Log 2026, 1 row (1 masked), run started: no, run finished: no`,
    ).replace("  10 earlier rows not shown", "  1 earlier row not shown");
    expect(check(oneRow, [])).toEqual({ ok: true });
  });

  describe("the grammar", () => {
    it.each([
      ["a wrong first line", GOOD.replace("Problem report v1", "Problem report v2")],
      ["an unknown key", addBeforeWords("Vendor: Example Vendor")],
      ["a key from Object's prototype", addBeforeWords("toString: Example Vendor")],
      ["a block key from Object's prototype", addBeforeWords("constructor:")],
      ["a line that isn't a key", addBeforeWords("Example Vendor paid twice")],
      ["a key twice", addBeforeWords("Outcome: failed")],
      ["a run ID of the wrong shape", withLine("Report:", "Report: run-3fa9c1")],
      ["a made time of the wrong shape", withLine("Made:", "Made: 2026-11-19 14:32")],
      ["a version that isn't one", withLine("Version:", "Version: example · Node: v22.11.0 · macOS: 24.1.0")],
      ["an update check with a path", addBeforeWords("Update check: time unknown, failed: /Users/example/logs")],
      ["an update check with a host", addBeforeWords("Update check: time unknown, failed: example.org gave no answer")],
      ["an update check with a sum", addBeforeWords("Update check: time unknown, updated from 12.34 to 0.4.0")],
      ["a sheet by its ID", withLine("Sheet:", "Sheet: 1AbCdEfGhIjKlMnOp")],
      ["a sentence no code has", withLine("What went wrong:", "What went wrong: Example Vendor's row broke.")],
      ["an outcome that isn't one", withLine("Outcome:", "Outcome: exploded")],
      ["a count with a value in it", withLine("Done before it stopped:", "Done before it stopped: Example 12")],
      ["an error class of the wrong shape", withLine("Error:", "Error: not a class")],
      ["a frame with a home path", withLine("  findHeader", "  findHeader (/Users/example/src/a.ts:1:1)")],
      ["a frame that leaves src again", withLine("  findHeader", "  findHeader (src/../../example/a.ts:1:1)")],
      ["a frame with a message in it", withLine("  findHeader", "  findHeader paid twice (src/a.ts:1:1)")],
      ["a frame outside a frame block", addBeforeWords("  findHeader (src/shared/a.ts:1:1)")],
      ["a log row with a value", withLine(`  14:30:05`, `  14:30:05 · ${RUN}-2 · cell · Example Vendor`)],
      ["a log row of an unknown kind", withLine(`  14:30:05`, `  14:30:05 · ${RUN}-2 · deleted · Drive`)],
      ["an Amazon page as its URL", addBeforeWords("Amazon page: www.example.org/ap/signin")],
      ["an error file somewhere else", withLine("Error text:", "Error text: on the admin's Mac, /tmp/error.txt")],
      ["no report ID", GOOD.replace(`Report: ${REPORT_ID}\n`, "")],
      ["a words line that isn't indented", withWords("I started the run.")],
      ["a hidden mark in the words", withWords(`  the Fund${String.fromCodePoint(0x200b)}raiser row`)],
      ["a tab in a line", withLine("Outcome:", "Outcome:\tfailed")],
    ])("fails %s", (_what, text) => {
      expect(check(text, [])).toMatchObject({ ok: false, rule: "grammar" });
    });
  });

  describe("a frame in the installed app's server files", () => {
    const frame = (place: string) => withLine("  findHeader", `  findHeader (${place})`);

    it.each([
      "server/index.js:9120:9",
      "server/live-window-DwERdncA.js:70:28",
      "server/print-B_gv-NgF.js:3:4",
      "server/pages-BiORuysy.js:1:1",
    ])("passes %s", (place) => {
      expect(check(frame(place), ["Amazon", "Example Vendor GmbH"])).toEqual({ ok: true });
    });

    it.each([
      "server/index.js",
      "server/live-window-DwERdncA.js",
      "server/index.js:9120",
      "server/index.js:9120:9:9",
      "server/index.js:Erika:9",
      "Server/index.js:1:1",
      "server/INDEX.JS:1:1",
      "server/index.mjs:1:1",
      "server/index.js.map:1:1",
      "server/index.js?who=erika:1:1",
      "server/erika.js:1:1",
      "server/erika-example.js:1:1",
      "server/Erika-DwERdncA.js:1:1",
      "server/erika example-DwERdncA.js:1:1",
      "server/jörg-DwERdncA.js:1:1",
      "server/erika/index.js:1:1",
      "server/../index.js:1:1",
      "server/../erika-DwERdncA.js:1:1",
      "server%2Findex.js:1:1",
      "/server/index.js:1:1",
      "./server/index.js:1:1",
      "releases/0.3.0/server/index.js:1:1",
      "/Users/example/server/index.js:1:1",
      "file:///Users/example/server/index.js:1:1",
      "server/live-window-DwERdnc.js:1:1",
      `server/${"erika-example-".repeat(5)}DwERdncA.js:1:1`,
      "xserver/index.js:1:1",
    ])("fails %s", (place) => {
      expect(check(frame(place), [])).toMatchObject({ ok: false, rule: "grammar", part: "generated" });
    });

    it("still holds the function's name to the deny list", () => {
      const text = withLine("  findHeader", "  Fundraiser.run (server/index.js:1:1)");
      expect(check(text, [])).toEqual({ ok: true });
      expect(check(text, ["Fundraiser"])).toMatchObject({ ok: false, rule: "deny", part: "generated" });
    });
  });

  it("fails a bank identifier in the words, and an IBAN shape anywhere", () => {
    expect(check(withWords("  paid from DE00123456780000009876"), [])).toMatchObject({
      ok: false,
      part: "words",
    });
    expect(check(withWords("  account de00 1234 5678 0000 0098 76"), [])).toMatchObject({
      ok: false,
      rule: "iban-shape",
    });
  });

  it("fails a long digit run, though a run ID's eight-digit date passes the typed check", () => {
    expect(scrubBankIds(RUN)).not.toBe(RUN);
    expect(check(GOOD, [])).toEqual({ ok: true });
    expect(check(withWords("  reference 123456789012"), [])).toMatchObject({ ok: false, rule: "bank-id" });
  });

  it.each([
    ["email", withWords("  write to someone@example.org")],
    ["link", withWords("  see https://example.org/x")],
    ["link", withWords("  see http://example.org/x")],
    ["long-id", withWords("  file 1AbCdEfGhIjKlMnOpQrStUvWxYz")],
  ])("fails a line holding a %s", (rule, text) => {
    expect(check(text, [])).toMatchObject({ ok: false, rule, part: "words" });
  });

  it.each([
    ["€12.34", "Done before it stopped: marked 12, paid €12 3"],
    ["12,34", "Where: Mark rows that need no receipt 12,34"],
  ])("fails an amount (%s) outside the words", (_what, line) => {
    const key = line.slice(0, line.indexOf(":"));
    const text = withLine(`${key}:`, line);
    expect(check(text, [])).toMatchObject({ ok: false, rule: "money", part: "generated" });
  });

  it("lets the admin's words name an amount", () => {
    expect(check(withWords("  it was €12.34 out"), [])).toEqual({ ok: true });
  });

  it("fails a deny-list value in a part that isn't fixed, ignoring case", () => {
    const deny = ["Example Vendor GmbH", "Fundraiser"];
    expect(check(withWords("  the fundraiser row"), deny)).toMatchObject({
      ok: false,
      rule: "deny",
      part: "words",
    });
    expect(check(withLine("  findHeader", "  Fundraiser.run (src/shared/a.ts:1:1)"), deny)).toMatchObject({
      ok: false,
      rule: "deny",
      part: "generated",
    });
  });

  it("ignores a deny-list value that only meets the report's fixed words or code paths", () => {
    expect(check(GOOD, ["Test", "Copy", "Finance sheet", "receipts", "Shared"])).toEqual({ ok: true });
  });

  it("ignores deny-list values shorter than four characters", () => {
    expect(check(GOOD, ["the", "run"])).toEqual({ ok: true });
  });

  it.each([
    ["two spaces", "  Ask Erika  Example about the row."],
    ["a no-break space", `  Ask Erika${NBSP}Example about the row.`],
    ["a line break", "  Ask Erika\n  Example about the row."],
    ["a no-break space in the legal name", `  The Example Vendor${NBSP}GmbH row stopped.`],
    ["decomposed letters", `  Ask ${"Jörg Example".normalize("NFD")} about the row.`],
  ])("fails a deny-list value in the words typed with %s", (_what, words) => {
    expect(check(withWords(words), [...NAMES, "Jörg Example"])).toMatchObject({
      ok: false,
      rule: "deny",
      part: "words",
    });
  });

  it("fails a deny-list value held decomposed when the words have it composed", () => {
    const deny = ["Jörg Example".normalize("NFD")];
    expect(check(withWords(`  Ask ${"Jörg Example".normalize("NFC")} about the row.`), deny)).toMatchObject({
      ok: false,
      rule: "deny",
    });
  });

  it("fails a card number in groups parted by hyphens", () => {
    expect(check(withWords("  Paid with card 0000-1111-2222-3333."), [])).toMatchObject({
      ok: false,
      rule: "bank-id",
      part: "words",
    });
  });

  describe("the Where line", () => {
    it("passes a Setting's own name, every Setting at once, and Settings with no name", () => {
      expect(check(withLine("Where:", "Where: Settings: Support email"), [])).toEqual({ ok: true });
      const all = `Where: Settings: ${SETTINGS.map((s) => s.name).join(", ")}`;
      expect(check(withLine("Where:", all), [])).toEqual({ ok: true });
      expect(check(withLine("Where:", "Where: Settings"), [])).toEqual({ ok: true });
    });

    it.each([
      ["a Settings name that isn't in SETTINGS, such as a vendor's", "Where: Settings: Example Vendor"],
      ["a known Setting beside one that isn't", "Where: Settings: Support email, Example Vendor"],
      ["a person's name where a run kind's name goes", "Where: Erika Example, step 2 of 3"],
      ["a vendor's name alone", "Where: Example Vendor"],
    ])("fails %s", (_what, line) => {
      expect(check(withLine("Where:", line), [])).toMatchObject({ ok: false, rule: "grammar" });
    });

    it("fails a run kind's name the catalogue it's given doesn't have", () => {
      expect(check(GOOD, [], { runs: [] })).toMatchObject({ ok: false, rule: "grammar" });
    });

    it.each([
      "Amazon store",
      "Amazon category",
      "Amazon match window (days)",
      "Personal cards",
      "Bank statements folder",
    ])("passes a Settings problem naming %s when Settings' values are denied", (setting) => {
      const deny = ["Demo program", "Personal cards", "Bank statements", "Amazon", "Demo support"];
      const text = buildReport(
        { ...BASE, code: "settings-need-fixing", where: { settings: [setting] } },
        deny,
        CATALOGUE,
      );
      expect(text).toContain(`Where: Settings: ${setting}\n`);
      expect(check(text, [])).toEqual({ ok: true });
      expect(check(text, deny)).toEqual({ ok: true });
    });

    it("passes a run kind's name when a Setting's value is a word of it", () => {
      expect(check(GOOD, ["Mark rows", "receipt"])).toEqual({ ok: true });
    });
  });

  it("names the rule and the line, never the value", () => {
    const result = check(addBeforeWords("Vendor: Example Vendor"), []);
    expect(result).toEqual({ ok: false, rule: "grammar", part: "generated", line: 23 });
  });
});

describe("cleanWords", () => {
  it("keeps plain words, and says nothing changed", () => {
    expect(cleanWords("It stopped after the import.", [])).toEqual({
      ok: true,
      words: "It stopped after the import.",
      changed: false,
    });
  });

  it("scrubs a bank identifier", () => {
    expect(cleanWords("ref 123456789012 failed", [])).toEqual({ ok: true, words: "ref … failed", changed: true });
  });

  it("refuses words holding an IBAN in lower case, which the scrub would only take part of", () => {
    expect(cleanWords("from de00 1234 5678 0000 0098 76", [])).toEqual({ ok: false, refused: "bank-details" });
    expect(cleanWords("from de00123456780000009876", [])).toEqual({ ok: false, refused: "bank-details" });
  });

  it("scrubs an IBAN in capitals, which leaves no shape behind", () => {
    expect(cleanWords("from DE00123456780000009876 today", [])).toEqual({
      ok: true,
      words: "from … today",
      changed: true,
    });
  });

  it("replaces a deny-list value with …, ignoring case, and says so", () => {
    expect(
      cleanWords("The Example Vendor GmbH row and support@example.org", ["example vendor gmbh", "support@example.org"]),
    ).toEqual({
      ok: true,
      words: "The … row and …",
      changed: true,
    });
  });

  it("replaces a deny-list value only as a whole word", () => {
    expect(cleanWords("the latest test", ["Test"])).toEqual({ ok: true, words: "the latest …", changed: true });
  });

  it.each([
    ["two spaces", "Ask Erika  Example about the row.", "Ask … about the row."],
    ["a no-break space", `Ask Erika${NBSP}Example about the row.`, "Ask … about the row."],
    ["a line break", "Ask Erika\nExample about the row.", "Ask … about the row."],
    ["a no-break space in the legal name", `The Example Vendor${NBSP}GmbH row stopped.`, "The … row stopped."],
  ])("replaces a deny-list value typed with %s", (_what, typed, words) => {
    expect(cleanWords(typed, NAMES)).toEqual({ ok: true, words, changed: true });
  });

  it("replaces a deny-list value pasted decomposed, as a Mac's file names are, or held decomposed", () => {
    const composed = "Jörg Example".normalize("NFC");
    const decomposed = composed.normalize("NFD");
    expect(decomposed).not.toBe(composed);
    const replaced = { ok: true, words: "Ask … about the row.", changed: true };
    expect(cleanWords(`Ask ${decomposed} about the row.`, [composed])).toEqual(replaced);
    expect(cleanWords(`Ask ${composed} about the row.`, [decomposed])).toEqual(replaced);
  });

  it("gives no deny-list value typed another way to the report, and the gate agrees", () => {
    for (const typed of ["Ask Erika  Example.", `Ask Erika${NBSP}Example.`, "Ask Erika\nExample."]) {
      const cleaned = cleanWords(typed, NAMES);
      expect(cleaned.ok).toBe(true);
      if (!cleaned.ok) continue;
      const text = reportWith(cleaned.words);
      expect(text).not.toMatch(/Erika\s+Example/);
      expect(check(text, NAMES)).toEqual({ ok: true });
    }
  });

  it("scrubs a card number in groups parted by hyphens", () => {
    expect(cleanWords("Paid with card 0000-1111-2222-3333.", [])).toEqual({
      ok: true,
      words: "Paid with card ….",
      changed: true,
    });
  });

  it.each([
    ["email", "write to someone@example.org"],
    ["link", "see https://example.org"],
    ["long-id", "file 1AbCdEfGhIjKlMnOpQrStUvWxYz"],
  ] as const)("refuses words holding a %s", (refused, words) => {
    expect(cleanWords(words, [])).toEqual({ ok: false, refused });
  });

  it("keeps at most 2000 characters", () => {
    const result = cleanWords("a".repeat(10) + " word".repeat(500), []);
    expect(result.ok && result.words.length).toBe(MAX_WORDS);
    expect(result.ok && result.changed).toBe(true);
  });

  it("checks the whole words before it cuts them, so no head of an email the cut lands in stays", () => {
    const head = "erika.example@exam";
    const words = `${note(MAX_WORDS - head.length)}erika.example@example.org wrote to me about it.`;
    expect(cleanWords(words, [])).toEqual({ ok: false, refused: "email" });
  });

  it("scrubs the whole words before it cuts them, so no head of an IBAN the cut lands in stays", () => {
    const head = "DE00 1234 567";
    const words = `${note(MAX_WORDS - head.length)}DE00 1234 5678 0000 0098 76 is the account.`;
    const cleaned = cleanWords(words, []);
    expect(cleaned.ok).toBe(true);
    if (!cleaned.ok) return;
    expect(cleaned.words).not.toContain("DE00");
    expect(cleaned.words.length).toBeLessThanOrEqual(MAX_WORDS);
    expect(check(reportWith(cleaned.words), [])).toEqual({ ok: true });
  });

  it("replaces a deny-list value the cut lands in", () => {
    const head = "Erika Exa";
    const words = `${note(MAX_WORDS - head.length)}Erika Example wrote to me.`;
    const cleaned = cleanWords(words, NAMES);
    expect(cleaned.ok && cleaned.words.includes("Erika")).toBe(false);
  });

  it("keeps lines, drops control characters and trims, which isn't a change to tell the admin of", () => {
    expect(cleanWords("  first\r\nsecond\u0007 \n\n", [])).toEqual({
      ok: true,
      words: "first\nsecond",
      changed: false,
    });
  });

  it("drops hidden marks, so a zero-width space can't split a deny-list value or an IBAN", () => {
    const zeroWidth = String.fromCodePoint(0x200b);
    const rightToLeft = String.fromCodePoint(0x202e);
    expect(cleanWords(`the Fund${zeroWidth}raiser row${rightToLeft}`, ["Fundraiser"])).toEqual({
      ok: true,
      words: "the … row",
      changed: true,
    });
    expect(cleanWords(`from de00${zeroWidth}123456780000009876`, [])).toEqual({ ok: false, refused: "bank-details" });
  });

  it("has a message for every refusal", () => {
    for (const text of Object.values(WORDS_REFUSED)) expect(text).toMatch(/^Your words .*\.$/);
  });

  it("gives words that then pass the gate", () => {
    const result = cleanWords("The Example Vendor row, ref 123456789012, €12.34", ["Example Vendor"]);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const words = result.words
      .split("\n")
      .map((l) => `  ${l}`)
      .join("\n");
    expect(check(withWords(words), ["Example Vendor"])).toEqual({ ok: true });
  });
});

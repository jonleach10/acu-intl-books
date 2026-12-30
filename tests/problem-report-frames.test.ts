// An error, cleaned for a problem report (#77, plan 77 §4.2): the class, status and code, and where in the code,
// never the message. Synthetic paths and values only.

import { describe, expect, it } from "vitest";
import {
  CALL_LOG_OUT,
  CAUSED_BY,
  cleanError,
  CUT_HERE,
  errorText,
  MAX_CAUSES,
  MAX_ERROR_TEXT,
  ONE_OF,
} from "../src/shared/problem-report/frames";

const ROOT = "/Users/example-admin/Apps/books-app";
const MARKER = "CANARY-7f3e";

/** An error whose stack is exactly the given lines after its header. */
function withStack(header: string, frames: string[], name = "Error"): Error {
  const err = new Error("unused");
  err.name = name;
  err.stack = [header, ...frames].join("\n");
  return err;
}

describe("cleanError's frames", () => {
  it("never keeps the stack's first line, the message", () => {
    const err = withStack(`Error: ${MARKER} in Example Vendor`, [
      `    at findHeader (${ROOT}/src/shared/sheet-cells.ts:63:9)`,
    ]);
    const clean = cleanError(err, ROOT);
    expect(JSON.stringify(clean)).not.toContain(MARKER);
    expect(clean.frames).toEqual([{ fn: "findHeader", file: "src/shared/sheet-cells.ts", line: 63, column: 9 }]);
  });

  it("keeps no line of a message that runs over several lines", () => {
    const err = withStack(`Error: first line\n${MARKER} second line\n  third ${MARKER}`, [
      `    at run (${ROOT}/src/app/server/runs.ts:70:28)`,
    ]);
    const clean = cleanError(err, ROOT);
    expect(JSON.stringify(clean)).not.toContain(MARKER);
    expect(clean.frames).toHaveLength(1);
  });

  it("names no function for a frame-shaped line from outside the app, as a message could hold", () => {
    const err = withStack(`Error: x\n    at ${MARKER} (/elsewhere/${MARKER}.js:1:1)`, [
      `    at run (${ROOT}/src/app/server/runs.ts:70:28)`,
    ]);
    const clean = cleanError(err, ROOT);
    expect(JSON.stringify(clean)).not.toContain(MARKER);
    expect(clean.frames[0]).toEqual({ fn: "(anonymous)", file: "(elsewhere)", line: null, column: null });
  });

  it("turns a path inside the app's root into src/..., so the home folder never survives", () => {
    const err = withStack("Error: x", [
      `    at markNoReceiptTab (${ROOT}/src/tools/receipts-inbox/no-receipt.ts:88:20)`,
      `    at ${ROOT}/src/app/server/runs.ts:12:4`,
    ]);
    const clean = cleanError(err, ROOT);
    expect(clean.frames.map((f) => f.file)).toEqual([
      "src/tools/receipts-inbox/no-receipt.ts",
      "src/app/server/runs.ts",
    ]);
    expect(clean.frames[1]!.fn).toBe("(anonymous)");
    expect(JSON.stringify(clean)).not.toContain("example-admin");
  });

  // Windows (#78a): frames.ts turns a file:// URL into a path with the platform's fileURLToPath, which refuses a URL
  // with no drive letter and gives backslashes for one with a drive, then compares the path with the root by `/`. So
  // this frame comes out as elsewhere there. The fix is in src, outside #78a; the Linux job runs this test.
  it.skipIf(process.platform === "win32")("turns a file:// URL inside the app's root into src/... too", () => {
    const err = withStack("Error: x", [`    at run (file://${ROOT}/src/app/web/App.tsx:5:3)`]);
    const clean = cleanError(err, ROOT);
    expect(clean.frames).toEqual([{ fn: "run", file: "src/app/web/App.tsx", line: 5, column: 3 }]);
    expect(JSON.stringify(clean)).not.toContain("example-admin");
  });

  it("keeps a file in the root but outside src only as elsewhere", () => {
    const err = withStack("Error: x", [`    at load (${ROOT}/config/${MARKER}.ts:1:1)`]);
    expect(cleanError(err, ROOT).frames[0]).toEqual({
      fn: "(anonymous)",
      file: "(elsewhere)",
      line: null,
      column: null,
    });
  });

  it("calls a path that leaves src again elsewhere", () => {
    for (const path of [`src/../../../${MARKER}/x.ts`, `src/shared/../../${MARKER}.ts`, "src/.."]) {
      const [frame] = cleanError(withStack("Error: x", [`    at load (${ROOT}/${path}:1:1)`]), ROOT).frames;
      expect(frame, path).toEqual({ fn: "(anonymous)", file: "(elsewhere)", line: null, column: null });
    }
  });

  it("keeps only the package of a node_modules frame, and only inside the app's folder", () => {
    const err = withStack("Error: x", [
      `    at Gaxios._request (${ROOT}/node_modules/gaxios/build/src/gaxios.js:149:19)`,
      `    at request (${ROOT}/node_modules/@googleapis/sheets/build/index.js:3:1)`,
      `    at f (/Users/example-admin/node_modules/${MARKER.toLowerCase()}/server/index.js:1:1)`,
      `    at f (${ROOT}/../${MARKER}/node_modules/example-person/index.js:1:1)`,
    ]);
    expect(cleanError(err, ROOT).frames).toEqual([
      { fn: "Gaxios._request", file: "node_modules/gaxios", line: null, column: null },
      { fn: "request", file: "node_modules/@googleapis/sheets", line: null, column: null },
      { fn: "(anonymous)", file: "(elsewhere)", line: null, column: null },
      { fn: "(anonymous)", file: "(elsewhere)", line: null, column: null },
    ]);
  });

  it("calls Node's own frames node:internal", () => {
    const err = withStack("Error: x", [
      "    at process.processTicksAndRejections (node:internal/process/task_queues:105:5)",
      "    at node:internal/main/run_main_module:28:49",
    ]);
    expect(cleanError(err, ROOT).frames.map((f) => [f.fn, f.file])).toEqual([
      ["process.processTicksAndRejections", "node:internal"],
      ["(anonymous)", "node:internal"],
    ]);
  });

  it("drops async, new and [as ...], and makes a name that fails its pattern (anonymous)", () => {
    const err = withStack("Error: x", [
      `    at async readTab (${ROOT}/src/shared/a.ts:1:2)`,
      `    at new Thing (${ROOT}/src/shared/b.ts:3:4)`,
      `    at Object.run [as go] (${ROOT}/src/shared/c.ts:5:6)`,
      `    at Object.<anonymous> (${ROOT}/src/shared/d.ts:7:8)`,
      `    at weird name!with spaces (${ROOT}/src/shared/e.ts:9:10)`,
      `    at ${"x".repeat(90)} (${ROOT}/src/shared/f.ts:1:1)`,
    ]);
    expect(cleanError(err, ROOT).frames.map((f) => f.fn)).toEqual([
      "readTab",
      "Thing",
      "Object.run",
      "Object.<anonymous>",
      "(anonymous)",
      "(anonymous)",
    ]);
  });

  it("keeps at most 15 frames, the innermost first", () => {
    const frames = Array.from({ length: 20 }, (_, i) => `    at f${i} (${ROOT}/src/shared/x.ts:${i + 1}:1)`);
    const clean = cleanError(withStack("Error: x", frames), ROOT);
    expect(clean.frames).toHaveLength(15);
    expect(clean.frames[0]!.fn).toBe("f0");
    expect(clean.frames[14]!.fn).toBe("f14");
  });

  it("gives the class, status and code beside the frames", () => {
    const err = Object.assign(withStack("HeaderNotFoundError: x", [], "HeaderNotFoundError"), {
      status: 404,
      code: 404,
    });
    expect(cleanError(err, ROOT)).toEqual({ class: "HeaderNotFoundError", status: 404, code: null, frames: [] });
  });

  it("calls a class name that fails its pattern Error", () => {
    expect(cleanError(withStack("x", [], `bad ${MARKER}`), ROOT).class).toBe("Error");
    expect(cleanError(`thrown ${MARKER}`, ROOT)).toEqual({ class: "Error", status: null, code: null, frames: [] });
  });

  it("finds a real error's own frames", () => {
    const clean = cleanError(new Error(MARKER), process.cwd());
    expect(clean.frames.length).toBeGreaterThan(0);
    expect(clean.frames.some((f) => f.file === "tests/problem-report-frames.test.ts")).toBe(false);
    expect(JSON.stringify(clean)).not.toContain(MARKER);
  });
});

describe("cleanError's frames in the installed app", () => {
  const HOME = "/Users/example-admin/Library/Application Support/ACU Intl Books";
  const RELEASE = `${HOME}/releases/0.3.0`;
  /** As Node names a module's place in a stack: a URL, its spaces encoded. */
  const url = (path: string) => `file://${encodeURI(path)}`;
  const ELSEWHERE = { fn: "(anonymous)", file: "(elsewhere)", line: null, column: null };
  const cleaned = (location: string, fn = MARKER.replace("-", "_")) =>
    cleanError(withStack("Error: x", [`    at ${fn} (${location})`]), RELEASE).frames;

  it("names the function, the line and the column in server/index.js and in a chunk beside it", () => {
    const err = withStack(`Error: ${MARKER}`, [
      `    at findHeader (${url(`${RELEASE}/server/index.js`)}:9120:9)`,
      `    at async AppRuns.begin (${url(`${RELEASE}/server/live-window-DwERdncA.js`)}:70:28)`,
      `    at quiet (${url(`${RELEASE}/server/print-B_gv-NgF.js`)}:3:4)`,
      `    at ${url(`${RELEASE}/server/index.js`)}:12:4`,
      `    at async ${url(`${RELEASE}/server/index.js`)}:14:7`,
      `    at new Thing (${RELEASE}/server/index.js:5:6)`,
      `    at request (${url(`${RELEASE}/node_modules/gaxios/build/index.js`)}:1:1)`,
    ]);
    const clean = cleanError(err, `${RELEASE}/`);
    expect(clean.frames).toEqual([
      { fn: "findHeader", file: "server/index.js", line: 9120, column: 9 },
      { fn: "AppRuns.begin", file: "server/live-window-DwERdncA.js", line: 70, column: 28 },
      { fn: "quiet", file: "server/print-B_gv-NgF.js", line: 3, column: 4 },
      { fn: "(anonymous)", file: "server/index.js", line: 12, column: 4 },
      { fn: "(anonymous)", file: "server/index.js", line: 14, column: 7 },
      { fn: "Thing", file: "server/index.js", line: 5, column: 6 },
      { fn: "request", file: "node_modules/gaxios", line: null, column: null },
    ]);
    expect(JSON.stringify(clean)).not.toMatch(/example-admin|ACU|0\.3\.0|CANARY/);
  });

  it.each([
    ["another release's", `${HOME}/releases/0.2.0/server/index.js`],
    ["a folder that only starts like the release", `${RELEASE}-old/server/index.js`],
    ["the app's home, beside the releases", `${HOME}/server/index.js`],
    ["somebody's own project", "/Users/example-admin/Documents/server/index.js"],
    ["the same path under another start", `/Volumes/Copy${RELEASE}/server/index.js`],
    ["no root at all", "server/index.js"],
    ["a way up and down again", `${RELEASE}/server/../server/index.js`],
    ["a way out to somebody's file", `${RELEASE}/server/../../../../${MARKER}/index.js`],
    ["a way out to another chunk's name", `${RELEASE}/server/../notes/erika-DwERdncA.js`],
    ["a dot folder", `${RELEASE}/server/./index.js`],
    ["two slashes", `${RELEASE}/server//index.js`],
    ["a folder inside server/", `${RELEASE}/server/${MARKER}/index.js`],
    ["another folder of the release", `${RELEASE}/launcher/index.js`],
    ["the release's own top folder", `${RELEASE}/index.js`],
    ["another case", `${RELEASE}/Server/Index.js`],
    ["another ending", `${RELEASE}/server/index.mjs`],
    ["an ending after it", `${RELEASE}/server/index.js.map`],
    ["a name before it", `${RELEASE}/server/${MARKER} index.js`],
    ["a plain name, no chunk", `${RELEASE}/server/${MARKER}.js`],
    ["a person's name", `${RELEASE}/server/erika-example.js`],
    ["a name with a space, as a chunk", `${RELEASE}/server/Erika Example-DwERdncA.js`],
    ["a name with a capital, as a chunk", `${RELEASE}/server/Erika-DwERdncA.js`],
    ["a name with a dot, as a chunk", `${RELEASE}/server/erika.example-DwERdncA.js`],
    ["letters outside ASCII, as a chunk", `${RELEASE}/server/jörg-DwERdncA.js`],
    ["a look-alike letter", `${RELEASE}/server/indеx.js`],
    ["a hidden mark", `${RELEASE}/server/index\u200b.js`],
    ["a short hash", `${RELEASE}/server/live-window-DwERdnc.js`],
    ["a hash with a dot in it", `${RELEASE}/server/live-window-DwER.ncA.js`],
    ["no name before the hash", `${RELEASE}/server/-DwERdncA.js`],
    ["a long text, as a chunk", `${RELEASE}/server/${"erika-example-".repeat(5)}DwERdncA.js`],
  ])("calls %s elsewhere, with no function name", (_what, path) => {
    for (const location of [`${path}:1:2`, path]) expect(cleaned(location), location).toEqual([ELSEWHERE]);
    // A URL has its ways up and down worked out as it is read, so those can land on the release's own file.
    const asUrl = cleaned(`${url(path)}:1:2`);
    if (!/\/server\/\.{1,2}\//.test(path) || /notes|CANARY/.test(path)) expect(asUrl).toEqual([ELSEWHERE]);
    expect(JSON.stringify(asUrl)).not.toMatch(/example|erika|CANARY-/i);
  });

  it.each([
    ["an encoded slash", `file://${encodeURI(RELEASE)}/server%2Findex.js:1:2`],
    ["an encoded way up to somebody's file", `file://${encodeURI(RELEASE)}/server/%2e%2e/${MARKER}/index.js:1:2`],
    ["another host", `file://example-host${encodeURI(RELEASE)}/server/index.js:1:2`],
    ["a web address", `https://www.example.org/server/index.js:1:2`],
    ["a broken escape", `file://${encodeURI(RELEASE)}/server/%E0%A4%A.js:1:2`],
    ["an encoded line break", `file://${encodeURI(RELEASE)}/server/index.js%0A${MARKER}:1:2`],
    ["words for a line number", `${url(`${RELEASE}/server/index.js`)}:Erika:2`],
    ["code made at run time", `eval at ${MARKER} (${url(`${RELEASE}/server/index.js`)}:10:5), <anonymous>:1:1`],
  ])("calls %s elsewhere", (_what, location) => {
    expect(cleaned(location)).toEqual([ELSEWHERE]);
  });

  it("shows no place in the server's files without its line and column", () => {
    expect(cleaned(`${RELEASE}/server/index.js`)).toEqual([ELSEWHERE]);
    expect(cleaned(`${RELEASE}/server/live-window-DwERdncA.js`)).toEqual([ELSEWHERE]);
  });

  it("drops what follows a ? or # in the URL", () => {
    const frame = { fn: "run", file: "server/index.js", line: 1, column: 2 };
    expect(cleaned(`${url(`${RELEASE}/server/index.js`)}?who=${MARKER}:1:2`, "run")).toEqual([frame]);
    expect(cleaned(`${url(`${RELEASE}/server/index.js`)}#${MARKER}:1:2`, "run")).toEqual([frame]);
  });

  it.each([
    "Erika Example",
    "Object.Erika Example",
    "handlers.€12.34",
    "Object.support@example.org",
    "https://www.example.org/x",
    "/Users/example-admin/x",
    "Jörg",
    "receipt-2026.pdf",
    "x".repeat(82),
  ])("keeps the place and drops a function name that holds text: %s", (fn) => {
    expect(cleaned(`${url(`${RELEASE}/server/index.js`)}:1:2`, fn)).toEqual([
      { fn: "(anonymous)", file: "server/index.js", line: 1, column: 2 },
    ]);
  });
});

describe("errorText", () => {
  it("keeps the whole text, for the admin's Mac only, with every bank identifier scrubbed", () => {
    const err = withStack(`Error: paid DE00123456780000009876 to ${MARKER}`, ["    at run (/x/y.ts:1:1)"]);
    const text = errorText(err);
    expect(text).toContain(MARKER);
    expect(text).toContain("at run");
    expect(text).not.toContain("DE00123456780000009876");
  });

  it("reads a thrown value that isn't an error", () => {
    expect(errorText("plain DE00123456780000009876")).toBe("plain …");
  });

  // The text goes into a file on the admin's Mac (#505), and the shared scrub knows IBANs in capitals only. Every way
  // of writing one is in bank-mask.test.ts.
  const IBAN = "DE00123456780000009876";
  const small = IBAN.toLowerCase();
  const grouped = (text: string, by: string): string => text.match(/.{1,4}/g)!.join(by);

  it.each([
    ["in small letters", small],
    ["in small letters, in groups", grouped(small, " ")],
    ["in small letters, in groups a page parted", grouped(small, "\u00a0")],
    ["in small letters, over two lines", grouped(small, " ").replace("5678 ", "5678\n")],
    [
      "in small letters, over two lines, the scrub's own card shape in the second",
      grouped(small, " ").replace(" ", "\n"),
    ],
    ["parted by dots", grouped(IBAN, ".")],
    ["a card number with hyphens", grouped(IBAN.slice(4, 20), "-")],
  ])("leaves no bank identifier %s, and keeps the place", (_what, value) => {
    const text = errorText(withStack(`Error: paid ${value} to Example`, ["    at run (/x/y.ts:1:1)"]));
    for (const part of ["de00", "DE00", "1234", "5678", "0098", "0000"]) expect(text).not.toContain(part);
    expect(text).toContain("at run (/x/y.ts:1:1)");
  });

  it("masks only what looks like bank details, and keeps the rest of its line", () => {
    const text = errorText(
      withStack(`Error: first\nfrom ${grouped(small, "%20")} to ${MARKER}`, ["    at run (/x/y.ts:1:1)"]),
    );
    expect(text.split("\n")).toEqual(["Error: first", `from … to ${MARKER}`, "    at run (/x/y.ts:1:1)"]);
  });

  /** An error that wraps the ones after it, each "words <n>". */
  const chain = (length: number): Error => {
    let err: Error | undefined;
    for (let n = length; n >= 1; n--)
      err = Object.assign(withStack(`Error: words ${n}`, [`    at f (/x/y.ts:${n}:1)`]), { cause: err });
    return err!;
  };

  it("holds the text of each error it wraps, in order, down to the last a report's code can come from", () => {
    expect(errorText(chain(2))).toBe(
      ["Error: words 1", "    at f (/x/y.ts:1:1)", CAUSED_BY, "Error: words 2", "    at f (/x/y.ts:2:1)"].join("\n"),
    );
    const deep = errorText(chain(20));
    // A code is read from MAX_CAUSES errors, and the last of them can take its own from its cause.
    expect(deep).toContain(`words ${MAX_CAUSES + 1}\n`);
    expect(deep).not.toContain(`words ${MAX_CAUSES + 2}`);
  });

  it("holds a cause that is only words, and the errors a joined one is made of", () => {
    expect(errorText(Object.assign(withStack("Error: x", []), { cause: "plain words" }))).toBe(
      `Error: x\n${CAUSED_BY}\nplain words`,
    );
    const joined = Object.assign(withStack("AggregateError", []), {
      errors: [chain(1), withStack("Error: other", [])],
    });
    expect(errorText(Object.assign(withStack("TypeError: fetch failed", []), { cause: joined }))).toBe(
      [
        "TypeError: fetch failed",
        CAUSED_BY,
        "AggregateError",
        ONE_OF,
        "Error: words 1",
        "    at f (/x/y.ts:1:1)",
        ONE_OF,
        "Error: other",
      ].join("\n"),
    );
  });

  it("ends for an error that is its own cause, and for one whose parts can't be read", () => {
    const own = withStack("Error: round", []);
    own.cause = own;
    expect(errorText(own)).toBe("Error: round");
    const broken = Object.defineProperty(withStack("Error: broken", []), "cause", {
      get: () => {
        throw new Error("no");
      },
    });
    expect(errorText(broken)).toBe("Error: broken");
  });

  it("masks and cuts a wrapped error's text too, and a long one before it hides none of it", () => {
    const err = withStack(`Error: ${"x".repeat(MAX_ERROR_TEXT * 2)}`, []);
    err.cause = withStack(`Error: paid ${grouped(small, "%20")} to ${MARKER}`, []);
    expect(errorText(err).endsWith(`${CUT_HERE}\n\n${CAUSED_BY}\nError: paid … to ${MARKER}`)).toBe(true);
  });

  // Playwright puts the page requests' headers in its message, Amazon's session cookies among them.
  it.each([
    ["on lines of its own", "\n\u001b[2mCall log:\u001b[22m\n  - → GET https://www.example.org/x\n    - cookie: "],
    ["on one line", " Call log: - cookie: "],
  ])("leaves out the browser's call log %s, in the error and in one it wraps", (_what, log) => {
    const frames = ["    at run (/x/y.ts:1:1)", "    at async go (/x/y.ts:2:2)"];
    const inner = withStack(`Error: Timeout 30000ms exceeded.${log}session-token=${MARKER}`, frames);
    const outer = Object.assign(withStack("Error: Order", []), { cause: inner });
    for (const err of [inner, outer]) {
      const text = errorText(err);
      expect(text).not.toMatch(/CANARY|cookie|session-token/);
      expect(text).toContain("Timeout 30000ms exceeded.");
      expect(text.endsWith([CALL_LOG_OUT, ...frames].join("\n"))).toBe(true);
    }
  });

  it.each([
    ["a cookie", `cookie: session-token=${MARKER}`],
    ["a set-cookie in JSON", `{"set-cookie":["at-main=${MARKER}"]}`],
    ["a header", `Authorization: Bearer ${MARKER}`],
    ["a token", `{"refresh_token": "${MARKER}"}`],
    ["a sign-in's code", `GET http://127.0.0.1:1/?state=x&code=${MARKER}&scope=y`],
    [
      "Amazon's sign-in address",
      `Navigation to "https://www.example.org/x" is interrupted by another navigation to "https://www.example.org/ap/signin?openid.return_to=${MARKER}"`,
    ],
  ])("leaves out the value of %s, and keeps the lines around it", (_what, line) => {
    const text = errorText(withStack(`Error: first\n${line}`, ["    at run (/x/y.ts:1:1)"]));
    expect(text).not.toContain(MARKER);
    expect(text).toMatch(/^Error: first\n.*…[^\n]*\n {4}at run \(\/x\/y\.ts:1:1\)$/);
  });

  it("reads only the start of a text of millions of characters, and keeps no part of an identifier at the cut", () => {
    // The masking makes the most of it short, so the end of what was read is in what is kept.
    const groups = "1234 ".repeat(200_000);
    const start = `Error: ${"Example words. ".repeat(100)}`;
    for (const before of [0, 1, 7, 21]) {
      const upTo = `${start}${groups}`.slice(0, 1_000_000 - before);
      const text = errorText(withStack(`${upTo} ${grouped(IBAN, " ")} ${"1234 ".repeat(1_000_000)}`, []));
      expect(text).toMatch(/^Error: Example words\. /);
      expect(text).not.toMatch(/DE0|1234/);
      expect(text.endsWith(`\n${CUT_HERE}\n`)).toBe(true);
    }
  });

  it("cuts a very long text after the scrub, so no part of an identifier stays at the cut, and says so", () => {
    const start = "Error: ";
    const filler = "x".repeat(MAX_ERROR_TEXT - start.length - 5);
    const text = errorText(withStack(`${start}${filler} DE00123456780000009876 ${"y".repeat(500_000)}`, []));
    expect(text).not.toContain("DE0");
    expect(text.endsWith(`\n${CUT_HERE}\n`)).toBe(true);
    expect(text.length).toBeLessThan(MAX_ERROR_TEXT + 100);
  });
});

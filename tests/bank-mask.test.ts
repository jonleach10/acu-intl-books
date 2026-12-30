// What the error's file on the admin's Mac may hold of an error's words (#505): no bank identifier in any common way of
// writing one, and every word support needs as it was written. Synthetic values only: the IBANs start with DE00.

import { describe, expect, it } from "vitest";
import { maskBankDetails } from "../src/shared/problem-report/bank-mask";
import { cpuTime } from "./helpers/cpu-time";
import { REAL_WORK_MS } from "./helpers/real-work";

const IBAN = "DE00123456780000009876";
const small = IBAN.toLowerCase();
const by = (text: string, sep: string): string => text.match(/.{1,4}/g)!.join(sep);
const percent = (text: string): string =>
  [...text].map((c) => `%${c.charCodeAt(0).toString(16).padStart(2, "0")}`).join("");
/** One with letters for its bank, as other countries have. */
const OTHER = `${IBAN.slice(0, 4)}ABCD${IBAN.slice(4, 14)}`;
const CREDITOR = "DE00ZZZ00000001234";
const ACCOUNT = IBAN.slice(4, 11);
const MANDATE = "MAND-1234-X";

describe("a bank identifier is masked, and the words around it stay", () => {
  const separators: [string, string][] = [
    ["a space", " "],
    ["two spaces", "  "],
    ["a tab", "\t"],
    ["a line break", "\n"],
    ["a Windows line break", "\r\n"],
    ["a line break and an indent", "\n      "],
    ["a no-break space", "\u00a0"],
    ["a dot", "."],
    ["a hyphen", "-"],
    ["an en dash", "\u2013"],
    ["an underscore", "_"],
    ["a slash", "/"],
    ["a comma and a space", ", "],
    ["a plus sign, as in an address", "+"],
    ["%20", "%20"],
    ["%C2%A0", "%C2%A0"],
    ["%2520, escaped twice", "%2520"],
    ["%0A", "%0A"],
    ["JSON's \\n", "\\n"],
    ["JSON's \\u00a0", "\\u00a0"],
    ["JSON's \\u00a0 inside JSON", "\\\\u00a0"],
    ["JavaScript's \\xa0", "\\xa0"],
    ["&nbsp;", "&nbsp;"],
    ["&amp;nbsp;", "&amp;nbsp;"],
    ["&#160;", "&#160;"],
    ["&#xA0;", "&#xA0;"],
    ["a zero-width space", "\u200b"],
    ["a word joiner", "\u2060"],
    ["a soft hyphen", "\u00ad"],
    ["a direction mark", "\u200e"],
    ["quotes and commas, as a JSON list", '","'],
    ["quoted-printable's =20", "=20"],
  ];
  const values: [string, string][] = [
    ["an IBAN", IBAN],
    ["an IBAN in small letters", small],
    ["an IBAN in mixed case", `De${IBAN.slice(2)}`],
    ["an IBAN with letters for its bank", OTHER],
    ["a card number", IBAN.slice(4, 20)],
  ];

  it.each(separators.flatMap(([how, sep]) => values.map(([what, value]) => [what, how, by(value, sep)] as const)))(
    "%s parted by %s",
    (_what, _how, written) => {
      const masked = maskBankDetails(`Error: before ${written} after`);
      expect(masked).toMatch(/^Error: before …[^A-Za-z0-9]* after$/);
    },
  );

  it.each([
    ["an IBAN in one piece", IBAN, "…"],
    ["one in small letters", small, "…"],
    ["one glued to a word, which goes with it", `iban${small}`, "…"],
    ["one glued to a word, in groups", `iban${by(small, " ")}`, "iban…"],
    ["one in fullwidth digits", IBAN.replace(/\d/g, (d) => String.fromCharCode(0xff10 + Number(d))), "…"],
    ["one with every letter escaped", percent(IBAN), "…"],
    ["one with a hidden mark after every character", [...IBAN].join("\u200b"), "…"],
    ["one over two lines", `${IBAN.slice(0, 12)}\n${IBAN.slice(12)}`, "…"],
    ["one in uneven groups", `${IBAN.slice(0, 4)} ${IBAN.slice(4, 12)} ${IBAN.slice(12)}`, "…"],
    ["a creditor ID", CREDITOR, "…"],
    ["a creditor ID in small letters", CREDITOR.toLowerCase(), "…"],
    ["a creditor ID in groups", "DE00 ZZZ 0000 0001 234", "…"],
    ["an account number", "0001234567", "…"],
    ["an account number in groups of three", "000 123 456 7", "…"],
    ["a card number with a short last group", by(IBAN.slice(4, 19), "-"), "…"],
    ["a card number in groups of 4, 6 and 5", `${IBAN.slice(4, 8)}-${IBAN.slice(6, 12)}-${IBAN.slice(4, 9)}`, "…"],
    ["a labelled account", `Kontonummer: ${ACCOUNT}`, "Kontonummer: …"],
    ["a labelled account in small letters", `kontonummer ${ACCOUNT}`, "kontonummer …"],
    ["a labelled account with an equals sign", `Kontonummer=${ACCOUNT}`, "Kontonummer=…"],
    ["a labelled account in JSON", `"accountNumber":"${ACCOUNT}"`, '"accountNumber":"…"'],
    ["a labelled account in an address", "account_number%3D123%20456", "account_number%3D…"],
    ["a bank code", `BLZ ${IBAN.slice(12, 15)} ${IBAN.slice(15, 18)}`, "BLZ …"],
    ["a mandate", `Mandatsreferenz: ${MANDATE}`, "Mandatsreferenz: …"],
    ["a mandate in small letters", `mandatsreferenz: ${MANDATE}`, "mandatsreferenz: …"],
    ["a mandate in capitals", `MANDATE REFERENCE: ${MANDATE}`, "MANDATE REFERENCE: …"],
    ["a mandate in JSON", `"Mandatsreferenz":"${MANDATE}"`, '"Mandatsreferenz":"…"'],
    ["a mandate in JSON inside JSON", '\\"mandateReference\\":\\"MAND-1234-X\\"', '\\"mandateReference\\":\\"…\\"'],
    ["a mandate in groups", `Mandate reference: ${MANDATE.replaceAll("-", " 5")}`, "Mandate reference: …"],
    ["a mandate under the bank's own key", "MREF+MAND-1234-X", "MREF+…"],
    ["a mandate on the next line", "Mandatsreferenz:\nMAND-1234-X", "Mandatsreferenz:\n…"],
    ["a mandate under its word alone", `Mandat: ${MANDATE}`, "Mandat: …"],
    ["a mandate under its word alone, with no digit", '"mandate": "ABCDEF"', '"mandate": "…"'],
    ["a SEPA mandate", `SEPA mandate ${MANDATE}`, "SEPA mandate …"],
    ["a mandate in a bank's own file", `<MndtId>${MANDATE}</MndtId>`, "<MndtId>…</MndtId>"],
    ["a BIC in a bank's own file", "<BICFI>DEMODEFFXXX</BICFI>", "<BICFI>…</BICFI>"],
    ["a BIC-Code", "BIC-Code: DEMODEFFXXX", "BIC-Code: …"],
    ["an IBAN whose rest looks like an order", `DE00 302-${IBAN.slice(4, 11)}-${IBAN.slice(4, 11)}`, "DE00 …"],
    ["a card number that starts like an order", "302-1234567-1234567-1234", "…"],
    ["a BIC in JSON", '"BIC":"DEMODEFFXXX"', '"BIC":"…"'],
    ["a BIC in small letters", "bic: demodeffxxx", "bic: …"],
  ])("%s", (_what, written, shown) => {
    expect(maskBankDetails(`Error: before ${written} after`)).toBe(`Error: before ${shown} after`);
  });

  // The shared scrub can take the label's own ending for the value, and masks it too.
  const endings = [
    " number: ",
    " number ",
    " no. ",
    " no.: ",
    " nr. ",
    "-Nr.: ",
    "nummer ",
    " Nummer: ",
    "\nnumber:\n",
  ];
  it.each(
    ["Mandate reference", "Mandate ref.", "Mandatsreferenz", "Mandats Referenz"].flatMap((label) =>
      endings.map((ending) => [label + ending]),
    ),
  )("a mandate after a label that goes on: %j", (label) => {
    const masked = maskBankDetails(`Error: before ${label}${MANDATE} after`);
    expect(masked).toMatch(/^Error: before Mandat[^]*… after$/);
    expect(masked).not.toMatch(/MAND-|1234/);
  });

  it("finds one right after a word that only starts like one", () => {
    expect(maskBankDetails(`open /ab12/${by(OTHER, "-")}/x.pdf`)).toBe("open /ab12/…/x.pdf");
    expect(maskBankDetails(`open /ab12/${by(small, "-")}/x.pdf`)).toBe("open /ab12/…/x.pdf");
  });

  it("masks each of several, with the text between them as it was", () => {
    expect(maskBankDetails(`${IBAN} caf%C3%A9 ${by(small, "%20")}, café\\u00e9 ${IBAN}`)).toBe(
      "… caf%C3%A9 …, café\\u00e9 …",
    );
  });

  it("finds nothing more in its own result", () => {
    for (const [, sep] of separators) {
      const once = maskBankDetails(`x ${by(IBAN, sep)} y ${by(small, sep)} z`);
      expect(maskBankDetails(once)).toBe(once);
    }
  });

  it("masks an ID that has the shape of one, and keeps the rest of the line", () => {
    expect(maskBankDetails(`Error: message ab12cdef${IBAN.slice(4, 12)} not found`)).toBe("Error: message … not found");
    expect(maskBankDetails("File not found: 1aB2cD3eF4gH5iJ6kL7mN8oP9qR0.")).toBe("File not found: ….");
  });
});

describe("what support needs stays as it was written", () => {
  const RELEASE = "file:///Users/example-admin/Library/Application%20Support/ACU%20Intl%20Books/releases/0.3.0";

  it.each([
    [
      "Google refusing a file",
      [
        "GaxiosError: Request failed with status code 404",
        `    at Gaxios._request (${RELEASE}/node_modules/gaxios/build/src/gaxios.js:149:19)`,
        "    at process.processTicksAndRejections (node:internal/process/task_queues:105:5)",
        `    at async OAuth2Client.requestAsync (${RELEASE}/node_modules/google-auth-library/build/src/auth/oauth2client.js:429:18)`,
        `    at async readTab (${RELEASE}/server/live-window-DwERdncA.js:1204:3377)`,
        `    at async ${RELEASE}/server/index.js:19120:9`,
      ],
    ],
    [
      "Google's quota",
      [
        "Error: Quota exceeded for quota metric 'Read requests' and limit 'Read requests per minute per user' of service 'sheets.googleapis.com'.",
        "    at Object.run (/Users/example-admin/books/src/app/server/runs.ts:404:25)",
      ],
    ],
    [
      "a range Google can't read",
      ["Error: Unable to parse range: '(11) November 2026'!A1:T500", "    at findHeader (/x/sheet-cells.ts:63:9)"],
    ],
    [
      "a network that isn't there",
      [
        "FetchError: request to https://sheets.googleapis.com/v4/spreadsheets/demo-sheet/values/Nov%202026!A1:T500?majorDimension=ROWS&fields=sheets(data) failed, reason: getaddrinfo ENOTFOUND sheets.googleapis.com",
        "    at ClientRequest.<anonymous> (/x/node_modules/node-fetch/lib/index.js:1501:11)",
        "    at TLSSocket.socketErrorListener (node:_http_client:518:5)",
      ],
    ],
    ["an address that doesn't answer", ["Error: connect ETIMEDOUT 142.250.185.174:443", "Error: read ECONNRESET"]],
    [
      "a failed secure connection",
      [
        "Error: 0A00010B:SSL routines:ssl3_get_record:wrong version number:../deps/openssl/ssl/record/ssl3_record.c:354:",
      ],
    ],
    [
      "a file that isn't there",
      ["Error: ENOENT: no such file or directory, open '/Users/example-admin/books/downloads/2026-11/receipt (2).pdf'"],
    ],
    ["a page that isn't JSON", [`SyntaxError: Unexpected token '<', "<!DOCTYPE "... is not valid JSON`]],
    ["an order", ["Error: Order 302-1234567-1234567: Timeout 30000ms exceeded."]],
    [
      "a digital order, orders in a row, and one with a part's number",
      [
        "Error: Order D01-1234567-1234567: Timeout 30000ms exceeded.",
        "302-1234567-1234567 303-1234567-1234567",
        "304-1234567-1234567, D02-1234567-1234567",
        "open '/x/302-1234567-1234567-2.pdf'",
      ],
    ],
    ["a mandate in a sentence", ["Error: the SEPA mandate is missing for 3 rows"]],
    [
      "a browser that isn't installed",
      [
        "browserType.launchPersistentContext: Executable doesn't exist at /x/chromium_headless_shell-1200/chrome-mac-arm64/headless_shell",
      ],
    ],
    [
      "times, dates, versions and amounts",
      ["Error: at 2026-12-23T10:11:12.123Z, 02.11.2026 10:00, Node v26.12.1, utf16, es2022, €1,234.56, 3 of 12 rows"],
    ],
    ["the app's own words", ["HeaderNotFoundError: The tab has no header row in rows 1 to 10. Mandates are fine."]],
  ])("%s", (_what, lines) => {
    expect(maskBankDetails(lines.join("\n"))).toBe(lines.join("\n"));
  });

  it("keeps the frames under an error that ends in a bank identifier", () => {
    const frames = "    at f1 (/x/y.ts:1:1)\n    at run2 (/x/y.ts:22:33)";
    expect(maskBankDetails(`Error: paid ${by(IBAN, " ")}\n${frames}`)).toBe(`Error: paid …\n${frames}`);
  });
});

// Half a million characters in a test, held to 5 seconds of CPU time: the clock's limit has to be longer. The short texts
// above have no such cap, so they keep Vitest's 5 seconds.
describe("a very long text", { timeout: REAL_WORK_MS }, () => {
  it.each([
    ["a web page", `${"<td>de 12 34</td> DE  \n".repeat(25_000)}`],
    ["one long word", "ab12".repeat(125_000)],
    ["digits and marks", "1,2 ".repeat(125_000)],
    ["an address of escapes", "%41%20".repeat(75_000)],
    ["labels with no value", "mandate reference ".repeat(25_000)],
    ["spaces", `ab12${" ".repeat(500_000)}`],
    ["digits in a row", "1".repeat(500_000)],
    ["groups of digits", "1234 ".repeat(200_000)],
    ["backslashes", "\\".repeat(500_000)],
  ])("is read in a fair time: %s", (_what, text) => {
    const { result: masked, ms } = cpuTime(() => maskBankDetails(`${text}\n${by(small, "%20")}`));
    expect(ms).toBeLessThan(5000);
    expect(masked.endsWith("…")).toBe(true);
  });
});

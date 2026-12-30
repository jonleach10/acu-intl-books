// The shapes and the text check: what each rule refuses, what it lets through, and that a finding never holds
// the value it found. Synthetic values only; the login and token shapes are put together at run time.

import { describe, expect, it } from "vitest";
import { explain, type FindingKind, formatFinding, textFindings } from "../scripts/guard/findings";
import { TermIndex } from "../scripts/guard/lists";
import { shapesIn } from "../scripts/guard/shapes";
import { claudeLogin, githubFineGrained, githubToken } from "./guard-plants";

const CODE = { digits: false };
const PROSE = { digits: true };
/** An address outside the example domains, which the guard has to find. Nobody can own a name that ends in .zz. */
const DOMAIN = "mail.zz";
const EMAIL = `canary@${DOMAIN}`;

describe("shapesIn", () => {
  it.each([
    ["an IBAN that isn't synthetic", "pay GB33BUKB20201555555555 now"],
    ["a grouped IBAN", "IBAN: FR76 3000 6000 0112 3456 7890 189"],
    ["a card number with hyphens", "card 4111-1111-1111-1111"],
    ["a card number with spaces", "card 4111 1111 1111 1111"],
    ["a labelled account number", "Kontonummer: 12 345"],
    ["a mandate reference", "Mandatsreferenz M-0001"],
  ])("finds a bank identifier: %s", (_, text) => {
    expect(shapesIn(text, CODE)).toEqual(["bank-id"]);
  });

  it("lets a synthetic DE00 IBAN through, whole or grouped", () => {
    expect(shapesIn("DE00123456780000000000 and DE00 1234 5678 0000 0000 00", CODE)).toEqual([]);
    expect(shapesIn("creditor DE00ZZZ00000000002", CODE)).toEqual([]);
  });

  it("still finds a real IBAN right after a synthetic one", () => {
    const real = "DE89 3704 0044 0532 0130 00";
    expect(shapesIn(`DE00 1234 5678 9012 3456 78 TO ${real}`, CODE)).toEqual(["bank-id"]);
    expect(shapesIn(`DE00 1234 5678 9012 3456 78 ${real}`, CODE)).toEqual(["bank-id"]);
    expect(shapesIn(`DE00 1234 ${real}`, CODE)).toEqual(["bank-id"]);
    expect(shapesIn("DE00123456780000000000 DE89370400440532013000", CODE)).toEqual(["bank-id"]);
  });

  it("finds a long digit run in prose only, and not in a commit SHA", () => {
    expect(shapesIn("reference 12345678", PROSE)).toEqual(["digits"]);
    expect(shapesIn("reference 12345678", CODE)).toEqual([]);
    expect(shapesIn("fixed in 1234567890abcdef1234", PROSE)).toEqual([]);
    expect(shapesIn("run 20261125-143000", PROSE)).toEqual(["digits"]);
  });

  it("finds an email outside the reserved domains", () => {
    expect(shapesIn(`mail ${EMAIL}`, CODE)).toEqual(["email"]);
    for (const ok of ["a@example.org", "b@x.example.com", "c@shop.example", "d@host.test", "e@nowhere.invalid"])
      expect(shapesIn(ok, CODE), ok).toEqual([]);
  });

  it("finds a mixed-case 44-character ID, not a long kebab-case name", () => {
    expect(shapesIn("id 1AbCdEfGhIjKlMnOpQrStUvWxYz0123456789_-abcde", CODE)).toEqual(["google-id"]);
    expect(shapesIn("id 1AbCdEfGhIjKlMnOpQrStUvWxYz0123456789_-abcd", CODE)).toEqual([]);
    expect(shapesIn("fill-categories-2026-11-12-dry-run-test-copy.md", CODE)).toEqual([]);
  });

  // Canaries: each fails if its shape stops being caught. The values are put together at run time.
  it("canary: finds a Claude login's shape, in code and in prose", () => {
    expect(shapesIn(`login = ${claudeLogin()}`, CODE)).toEqual(["claude-login"]);
    expect(shapesIn(`login ${claudeLogin()}`, PROSE)).toEqual(["claude-login"]);
    expect(shapesIn(`const key = "${["sk", "ant", "api03", "Zz9-Yy8_Xx7"].join("-")}";`, CODE)).toEqual([
      "claude-login",
    ]);
  });

  it("canary: finds a GitHub token's shape, classic and fine-grained", () => {
    expect(shapesIn(`token = ${githubToken()}`, CODE)).toEqual(["github-token"]);
    expect(shapesIn(`GH_TOKEN=${githubToken()}`, CODE)).toEqual(["github-token"]);
    for (const prefix of ["gho", "ghu", "ghs", "ghr"])
      expect(shapesIn(`${prefix}_${"A1b2C3".repeat(6)}`, CODE), prefix).toEqual(["github-token"]);
    expect(shapesIn(`token: ${githubFineGrained()}`, PROSE)).toEqual(["github-token"]);
  });

  it("lets a mention of a token's prefix through", () => {
    for (const ok of [
      "The sk-ant prefix is how Claude tokens start.",
      "Classic GitHub tokens start ghp_ and fine-grained ones github_pat_.",
      `a short ${["ghp", "abc123"].join("_")} isn't a token`,
    ])
      expect(shapesIn(ok, PROSE), ok).toEqual([]);
  });

  it("finds a login or a token right after an escaped newline or tab in a string", () => {
    for (const escape of ["\\n", "\\t", "\\r"]) {
      expect(shapesIn(`const s = "first line${escape}${githubToken()}";`, CODE), escape).toEqual(["github-token"]);
      expect(shapesIn(`const s = "first line${escape}${githubFineGrained()}";`, CODE), escape).toEqual([
        "github-token",
      ]);
      expect(shapesIn(`const s = "first line${escape}${claudeLogin()}";`, CODE), escape).toEqual(["claude-login"]);
    }
  });

  it("doesn't take an ordinary kebab-case or snake_case name for a login or a token", () => {
    for (const ok of [
      "see docs/task-ant-colony-optimization.md for the route planner",
      "the risk-ant-farm-checklist-for-today",
      "const github_pat_scopes_for_the_release_checkout = [];",
      "github_pat_settings_page_for_the_admin_and_support",
      // A word that only ends in the prefix's letters is not a token either.
      `const mightyghp_${"A1b2C3".repeat(6)} = 1;`,
    ])
      expect(shapesIn(ok, CODE), ok).toEqual([]);
  });
});

describe("textFindings", () => {
  const index = new TermIndex([["canary person", "payee"]]);

  it("finds the house rules' lines", () => {
    const text = [
      "Subject",
      "",
      "Co-Authored-By: Someone <someone@example.org>",
      "Claude-Session: https://claude.example/x",
      "🤖 Generated with [Claude Code](https://claude.example)",
      "Follows Q202 and the Q&A.",
    ].join("\n");
    expect(textFindings(text, null)).toEqual([
      { kind: "co-author", line: 3 },
      { kind: "claude-session", line: 4 },
      { kind: "generated", line: 5 },
      { kind: "queue-ref", line: 6 },
    ]);
  });

  it("finds a list term on its line, and one that only matches across a line break without one", () => {
    expect(textFindings("ok\npaid Canary Person", index)).toEqual([{ kind: "term:payee", line: 2 }]);
    expect(textFindings("paid Canary\nPerson", index)).toEqual([{ kind: "term:payee" }]);
  });

  it("finds nothing in plain text, and needs no lists for the rest", () => {
    expect(textFindings("Fixes the import's date check (#54).\n\nTests on the fakes.", index)).toEqual([]);
    expect(textFindings("paid Canary Person", null)).toEqual([]);
  });

  it("never puts the value into what it reports", () => {
    const text = `Canary Person, GB33BUKB20201555555555, ${EMAIL}, 12345678`;
    const out = textFindings(text, index).map(formatFinding).join("\n");
    expect(out).toContain("line 1:");
    for (const value of ["Canary", "GB33", DOMAIN, "12345678"]) expect(out).not.toContain(value);
  });

  it("finds a login or a token in a commit message, by kind and line, never the value", () => {
    const message = ["A plain change", "", `login ${claudeLogin()}`, `token ${githubToken()}`].join("\n");
    const findings = textFindings(message, null);
    expect(findings).toEqual([
      { kind: "claude-login", line: 3 },
      { kind: "github-token", line: 4 },
    ]);
    const out = findings.map(formatFinding).join("\n");
    expect(out).toContain("line 3: a Claude login token's shape");
    expect(out).toContain("line 4: a GitHub token's shape");
    for (const value of ["oat01", "Ab9_", "A1b2C3"]) expect(out).not.toContain(value);
  });
});

describe("explain", () => {
  it("says what each kind is and how to fix it", () => {
    const kinds: FindingKind[] = [
      "bank-id",
      "digits",
      "email",
      "google-id",
      "claude-login",
      "github-token",
      "co-author",
      "claude-session",
      "generated",
      "queue-ref",
      "file-type",
      "term:card",
      "term:order-number",
      "term:payee",
      "term:named",
    ];
    for (const kind of kinds) expect(explain(kind), kind).toMatch(/\.$/);
    expect(explain("term:card")).toContain("a card's last four");
  });
});

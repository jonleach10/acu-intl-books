// The Claude route guard (#62, 62a; plan 62 §6; door 12, tightened). `CLAUDE.md`'s AI-service rule lets only the
// app's reader send scans to Claude, and no code an agent runs may call `claude`. So one module,
// src/shared/reading/claude-cli.ts (48c-b, 62b), holds every call to Claude Code, and the sandbox's import guard
// names it. This test holds the rest of src/ and scripts/ to that: no string literal there may name the program.
// It parses source and never runs it. No module names it yet, so it passes before claude-cli.ts exists; a second
// module that runs `claude`, such as a later Category sender, fails it.

import { readdirSync, readFileSync } from "node:fs";
import { join, relative, resolve, sep } from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";

const REPO = resolve(import.meta.dirname, "..");
/** The folders whose code the app, the tools and the scripts run. */
const ROOTS = ["src", "scripts"];
/**
 * The only module that may run Claude Code: the app's reader, the one route for scans (the AI-service rule). A second
 * fails the guard.
 */
const ALLOWED = ["src/shared/reading/claude-cli.ts"];
/** A folder with one planted module that spawns `claude`. */
const PLANTED = join(REPO, "tests/fixtures/claude-route");

interface ClaudeName {
  /** Path from the root walked, with forward slashes. */
  file: string;
  line: number;
  text: string;
}

/**
 * True when a string names the claude program or Claude Code's packages: `claude` itself (in any case, with spaces
 * around it), a path inside `claude/` or ending `/claude`, a lower-case `claude` word anywhere in a command line (at
 * its start, after a space or at the end of a path, then a space or the end: "claude -p", "/opt/homebrew/bin/claude
 * --print", "exec claude"), or an `@anthropic-ai/claude` package (npx, the SDK). Interface text such as "Claude
 * hasn't answered" names it with a capital, so it never matches.
 */
function namesClaude(text: string): boolean {
  const lower = text.trim().toLowerCase();
  return (
    lower === "claude" ||
    lower.startsWith("claude/") ||
    lower.endsWith("/claude") ||
    /(?:^|[\s/])claude(?:\s|$)/.test(text) ||
    lower.includes("@anthropic-ai/claude")
  );
}

/** An escape in a string: `\x6c`, `\u{6c}`, `\u006c`, `\154` and `\l` are all an l. */
const ESCAPE = /\\(?:x([\da-f]{2})|u\{0*([\da-f]{1,5})\}|u([\da-f]{4})|([0-3]?[0-7]{1,2})|(\r\n|[^]))/gi;

/**
 * Whether a source could name the program in a string: the word stands in its text once every escape is read as the
 * letter it spells, and a backslash at a line's end as nothing.
 */
const mayNameClaude = (source: string): boolean =>
  /claude/i.test(
    source.replace(ESCAPE, (_, x?: string, braced?: string, four?: string, octal?: string, other?: string) => {
      const hex = x ?? braced ?? four;
      if (hex !== undefined) return String.fromCodePoint(parseInt(hex, 16));
      if (octal !== undefined) return String.fromCodePoint(parseInt(octal, 8));
      return /[\r\n\u2028\u2029]/.test(other!) ? "" : other!;
    }),
  );

/**
 * Every string literal and template part in one source file that names the claude program. Only a file that could name
 * it is parsed.
 */
function claudeNamesIn(file: string, source: string): ClaudeName[] {
  if (!mayNameClaude(source)) return [];
  const kind = /\.[cm]?[jt]sx$/.test(file) ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
  const sf = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, false, kind);
  const found: ClaudeName[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isStringLiteralLike(node) || ts.isTemplateLiteralToken(node)) {
      if (namesClaude(node.text)) {
        const line = sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;
        found.push({ file, line, text: node.text });
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return found;
}

/** Every module under the folders, outside the allowed one, that names the claude program. */
function findClaudeNames(root: string, folders: readonly string[], allowed: readonly string[]): ClaudeName[] {
  const found: ClaudeName[] = [];
  for (const folder of folders) {
    for (const entry of readdirSync(join(root, folder), { recursive: true, encoding: "utf8" }).sort()) {
      const file = relative(root, join(root, folder, entry))
        .split(sep)
        .join("/");
      if (!/\.[cm]?[jt]sx?$/.test(file) || allowed.includes(file)) continue;
      found.push(...claudeNamesIn(file, readFileSync(join(root, file), "utf8")));
    }
  }
  return found;
}

describe("the Claude route guard", () => {
  it("finds no module under src/ or scripts/ that names the claude program, outside the one allowed", () => {
    expect(findClaudeNames(REPO, ROOTS, ALLOWED)).toEqual([]);
  });

  it("allows exactly the reader, so a second fails", () => {
    expect(ALLOWED).toEqual(["src/shared/reading/claude-cli.ts"]);
  });

  it("catches the planted module that spawns claude", () => {
    expect(findClaudeNames(PLANTED, ["."], ALLOWED)).toEqual([{ file: "spawns-claude.ts", line: 6, text: "claude" }]);
  });

  it("lets the one allowed module name it", () => {
    expect(findClaudeNames(PLANTED, ["."], ["spawns-claude.ts"])).toEqual([]);
  });
});

describe("what names the claude program", () => {
  it.each(["claude", "CLAUDE", " claude ", "claude -p", "claude --version", "claude/bin/x", "/usr/local/bin/claude"])(
    "%j does",
    (text) => {
      expect(namesClaude(text)).toBe(true);
    },
  );

  it.each([
    "Claude hasn't answered for 4 days.",
    "Claude: not signed in, months run without it",
    "Claude Code isn't installed on this Mac",
    "./claude-cli",
    "../shared/reading/claude-cli.ts",
    "claude-failed",
    "claudeSession",
    ".claude/settings.json",
    "~/.claude/settings.json",
    "Sign In to Claude Code...",
    "Why is Claude unavailable?",
    "/opt/claude-tools/x",
  ])("%j doesn't", (text) => {
    expect(namesClaude(text)).toBe(false);
  });

  it("reads every kind of string literal and template part, in .ts and .tsx", () => {
    const source = [
      `import { execFile, spawn } from "node:child_process";`,
      `spawn('claude', []);`,
      "execFile(`claude`);",
      "const cmd = `claude -p ${'x'}`;",
      "const bin = `${process.env.HOME}/bin/claude`;",
      `const call = ["claude --print"];`,
    ].join("\n");
    expect(claudeNamesIn("a.ts", source).map((n) => [n.line, n.text])).toEqual([
      [2, "claude"],
      [3, "claude"],
      [4, "claude -p "],
      [5, "/bin/claude"],
      [6, "claude --print"],
    ]);
    const tsx = `export const A = () => <a data-run="claude">Claude</a>;\n`;
    expect(claudeNamesIn("a.tsx", tsx).map((n) => n.text)).toEqual(["claude"]);
  });

  it.each(["\\x63laude", "c\\u006caude", "cl\\u{61}ude", "c\\154aude", "c\\laude", "clau\\\nde", "clau\\\r\nde"])(
    "reads a name spelled with an escape: %j",
    (spelled) => {
      expect(claudeNamesIn("a.ts", `spawn("${spelled}");\n`).map((n) => n.text)).toEqual(["claude"]);
    },
  );

  // A second module that runs Claude Code the ways a Mac app would (review of 5509baf): an app started from the Dock
  // has no Homebrew or ~/.local/bin on its PATH, so it names the full path and its flags, or goes through a login
  // shell, npx or the SDK. Each is caught. Nothing here runs anything: the sources are parsed as text.
  it.each<[string, string]>([
    [
      "a command string with Claude Code's full path and its flags",
      [
        `import { execSync } from "node:child_process";`,
        `export function suggest(rows: string): string {`,
        `  return execSync("/opt/homebrew/bin/claude --print", { input: rows, encoding: "utf8" });`,
        `}`,
      ].join("\n"),
    ],
    [
      "a template command string under the home folder, with its flags",
      [
        `import { exec } from "node:child_process";`,
        `import { homedir } from "node:os";`,
        `export function suggest(model: string): void {`,
        "  exec(`${homedir()}/.local/bin/claude --print --model ${model}`);",
        `}`,
      ].join("\n"),
    ],
    [
      "a login shell that runs it",
      [
        `import { spawn } from "node:child_process";`,
        `export function suggest(): void {`,
        `  spawn("/bin/zsh", ["-lc", "exec claude --print"]);`,
        `}`,
      ].join("\n"),
    ],
    [
      "npx running Claude Code's package",
      [
        `import { spawn } from "node:child_process";`,
        `export function suggest(): void {`,
        `  spawn("npx", ["@anthropic-ai/claude-code", "--print"]);`,
        `}`,
      ].join("\n"),
    ],
    [
      "Claude Code's SDK, which starts Claude Code itself",
      [
        `import { query } from "@anthropic-ai/claude-agent-sdk";`,
        `export function suggest(rows: string): unknown {`,
        `  return query({ prompt: rows });`,
        `}`,
      ].join("\n"),
    ],
  ])("catches %s", (_what, source) => {
    expect(claudeNamesIn("src/app/server/categories-sender.ts", source)).not.toEqual([]);
  });

  it("leaves comments, names and interface text alone", () => {
    const source = [
      `// spawn("claude") lives in claude-cli.ts`,
      `/* "claude" */`,
      `const claude = null;`,
      `const line = "Claude didn't answer, so 1 receipt waits for the next run.";`,
      `const days = 3; const head = \`Claude hasn't answered for \${days} days.\`;`,
    ].join("\n");
    expect(claudeNamesIn("b.ts", source)).toEqual([]);
  });
});

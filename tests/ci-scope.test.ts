// CI's app checks (the sandbox run, the shots and the release dry run) run unless every changed path is docs. The rule
// on its edges, the git listing the CI step feeds it, on a real repo, and how ci.yml uses the answer.

import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { DIFF_ARGS, needsAppChecks, pathsFromDiff } from "../scripts/ci-scope";
import { REPO_ROOT } from "./helpers/source-imports";

describe("needsAppChecks", () => {
  it("skips the app checks when nothing changed", () => {
    expect(needsAppChecks([])).toBe(false);
  });

  it("skips them for docs alone", () => {
    expect(needsAppChecks(["docs/architecture.md", "docs/adr/0002.md"])).toBe(false);
    expect(needsAppChecks(["README.md", "GLOSSARY.md"])).toBe(false);
    expect(needsAppChecks(["docs/sandbox.md", "CLAUDE.md"])).toBe(false);
  });

  it("skips them for a .md file at the top or under .github/, which nothing the app checks read or pack", () => {
    expect(needsAppChecks(["README.md", "CLAUDE.md"])).toBe(false);
    expect(needsAppChecks([".github/pull_request_template.md"])).toBe(false);
  });

  // Vite copies src/app/web/public/ into the screens, the release packs launcher/ whole and scans both, and the
  // sandbox's guard refuses a root .env* name. A .md there reaches the app checks, so it runs them.
  it("runs them for a .md file the screens, the launcher or the sandbox's guard can reach", () => {
    expect(needsAppChecks(["src/app/web/public/x.md"])).toBe(true);
    expect(needsAppChecks(["src/app/web/NOTES.md"])).toBe(true);
    expect(needsAppChecks(["launcher/README.md"])).toBe(true);
    expect(needsAppChecks([".env.md"])).toBe(true);
    expect(needsAppChecks([".ENV.local.md"])).toBe(true);
  });

  it("runs them for a .md file anywhere else outside docs/", () => {
    expect(needsAppChecks(["tests/fixtures/README.md"])).toBe(true);
    expect(needsAppChecks(["scripts/README.md"])).toBe(true);
    expect(needsAppChecks(["release/notes.md"])).toBe(true);
    expect(needsAppChecks(["downloads/x.md"])).toBe(true);
    expect(needsAppChecks(["fixtures-private/x.md"])).toBe(true);
  });

  it("runs them when any one path is something else", () => {
    expect(needsAppChecks(["README.md", "src/app/server/start.ts"])).toBe(true);
    expect(needsAppChecks(["docs/sandbox.md", "src/sandbox/run.ts"])).toBe(true);
  });

  it("runs them for CI itself, the packages and the lock file", () => {
    expect(needsAppChecks([".github/workflows/ci.yml"])).toBe(true);
    expect(needsAppChecks(["package.json"])).toBe(true);
    expect(needsAppChecks(["package-lock.json"])).toBe(true);
  });

  it("runs them for the acceptance scenarios and any test", () => {
    expect(needsAppChecks(["tests/acceptance/173-sandbox-plant-a-row-fill.test.ts"])).toBe(true);
    expect(needsAppChecks(["tests/app-paths.test.ts"])).toBe(true);
  });

  it("runs them for the scope rule and any other script", () => {
    expect(needsAppChecks(["scripts/ci-scope.ts"])).toBe(true);
    expect(needsAppChecks(["scripts/release/check.ts"])).toBe(true);
  });

  it("runs them for CHANGES.md, which the release dry run reads", () => {
    expect(needsAppChecks(["CHANGES.md"])).toBe(true);
    expect(needsAppChecks(["docs/x.md", "CHANGES.md"])).toBe(true);
  });

  it("matches docs/ by its whole name at the top, not a lookalike", () => {
    expect(needsAppChecks(["docsx/a.ts"])).toBe(true);
    expect(needsAppChecks(["docs"])).toBe(true);
    expect(needsAppChecks(["src/docs/a.ts"])).toBe(true);
    expect(needsAppChecks(["src/a.md.ts"])).toBe(true);
  });
});

const CI = readFileSync(join(REPO_ROOT, ".github/workflows/ci.yml"), "utf8");

describe("ci.yml", () => {
  it("runs the tests once and whole, so no test file can be missed", () => {
    expect(CI.match(/^.*npm run test\b.*$/gm)).toEqual(["      - run: npm run test -- --maxWorkers=100%"]);
  });

  it("asks once, and runs the app checks unless the answer is no", () => {
    expect(CI.match(/^.*npm run ci:scope\b.*$/gm)).toEqual(["        run: npm run ci:scope"]);
    // The two sandbox runs, Chromium's install, which the shots wait for, and the release dry run.
    expect(CI.match(/steps\.scope\.outputs\.app != 'false'/g)).toHaveLength(4);
    expect(CI).not.toContain("steps.scope.outputs.app ==");
  });

  it("names every action by its full commit, with the version beside it: a tag can be moved (#713)", () => {
    const uses = CI.split("\n").filter((line) => /\buses:/.test(line));

    expect(uses.length).toBeGreaterThan(0);
    for (const line of uses) expect(line).toMatch(/^ +(?:- )?uses: [\w./-]+@[0-9a-f]{40} # v\d+\.\d+\.\d+$/);
  });
});

describe("pathsFromDiff", () => {
  it("reads NUL-separated names, the last NUL included", () => {
    expect(pathsFromDiff("a.ts\0docs/b c.md\0")).toEqual(["a.ts", "docs/b c.md"]);
    expect(pathsFromDiff("")).toEqual([]);
  });
});

describe("the git listing CI feeds the rule", () => {
  const repo = mkdtempSync(join(tmpdir(), "ci-scope-"));
  afterAll(() => rmSync(repo, { recursive: true, force: true }));
  const git = (...args: string[]) =>
    execFileSync(
      "git",
      ["-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false", ...args],
      {
        cwd: repo,
        encoding: "utf8",
      },
    );

  it("names both sides of a move, so moving app code into docs/ still runs the app checks", () => {
    git("init", "-q", "-b", "main");
    mkdirSync(join(repo, "src/app"), { recursive: true });
    mkdirSync(join(repo, "docs"), { recursive: true });
    writeFileSync(join(repo, "src/app/start.ts"), "export const started = true;\n".repeat(5));
    git("add", "-A");
    git("commit", "-q", "-m", "base");
    renameSync(join(repo, "src/app/start.ts"), join(repo, "docs/start.ts"));
    git("add", "-A");
    git("commit", "-q", "-m", "move");

    // With renames on, git would name docs/start.ts alone, and the rule would skip the app checks.
    expect(git("diff", "--name-only", "-M", "HEAD^1", "HEAD")).toBe("docs/start.ts\n");
    const paths = pathsFromDiff(git(...DIFF_ARGS, "HEAD^1", "HEAD"));
    expect(paths.sort()).toEqual(["docs/start.ts", "src/app/start.ts"]);
    expect(needsAppChecks(paths)).toBe(true);
  });
});

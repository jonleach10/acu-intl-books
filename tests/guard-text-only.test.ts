// The text-only check: a command that only searches or edits text and holds words an "ask" rule stops for is refused at
// once, and one that could run a tool is left to the rule. Then the hook for real, fed the hook's JSON.

import { execFile } from "node:child_process";
import { cpSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, onTestFinished } from "vitest";
import { askedWords, textOnlyRefusal } from "../scripts/guard/text-only";
import { REPO_ROOT } from "./helpers/source-imports";

const FLAG = "--production";
const ASKED = [FLAG];
const HOOK = ".claude/hooks/text-only-check";
const settings = readFileSync(join(REPO_ROOT, ".claude/settings.json"), "utf8");

/** The shapes that waited for hours in December, then others of the same kind. */
const TEXT_ONLY = [
  `grep -c -- "${FLAG}" notes.txt`,
  `git grep -nE "never runs with ${FLAG}|only with ${FLAG}" -- tests scripts`,
  `sed -i '' -e 's/with ${FLAG}/on production/' docs/a.md`,
  `grep -c -- "${FLAG}" notes.txt 2>&1`,
  `grep -n "${FLAG}" a.md 2>&1 | head -20`,
  `grep -n "${FLAG}" a.md &>out.txt`,
  `grep -n "${FLAG}" a.md 2>/dev/null || true`,
  `cd docs && grep -n "${FLAG}" a.md | head -5`,
  `find docs -name "*.md" | grep "${FLAG}"`,
  `LC_ALL=C grep -n "${FLAG}" a.md`,
  `/usr/bin/grep -n "${FLAG}" a.md`,
  `git -C ../lane log --oneline --grep "${FLAG}"`,
  `git commit -m "Say what ${FLAG} does"`,
];

/** Commands that run a tool, or could: the rule asks about each, as before. */
const COULD_RUN = [
  `npm run tool-setup -- ${FLAG}`,
  `cd ../lane && npm run tool-setup -- ${FLAG}`,
  `echo go; npm run tool-setup -- ${FLAG}`,
  `echo go 2>&1; npm run tool-setup -- ${FLAG}`,
  `echo go & npm run tool-setup -- ${FLAG}`,
  `echo "npm run tool-setup -- ${FLAG}" | sh`,
  `echo "$(npm run tool-setup -- ${FLAG})"`,
  "echo ${X:-$(npm run tool-setup -- " + FLAG + ")}",
  `echo $'a\\'' ; npm run tool-setup -- ${FLAG} ; echo '`,
  `grep -l x a.md | xargs npm run tool-setup -- ${FLAG}`,
  `find . -name "*.md" -exec grep -n -- "${FLAG}" {} +`,
  `awk 'BEGIN{system("npm run tool-setup -- ${FLAG}")}'`,
  `sort --compress-program="npm run tool-setup -- ${FLAG}" a.txt`,
  `rg --pre ./x.sh -- ${FLAG}`,
  `git grep -O'npm run tool-setup -- ${FLAG}' x`,
  `git -c core.pager='npm run tool-setup -- ${FLAG}' log`,
  `git push origin ${FLAG}`,
  `tsx src/tools/tool-setup/index.ts ${FLAG}`,
  `MODE=x npm run tool-setup -- ${FLAG}`,
  `grep "${FLAG} notes.txt`,
];

describe("textOnlyRefusal", () => {
  it.each(TEXT_ONLY)("refuses %s", (command) => {
    expect(textOnlyRefusal(command, ASKED)).toContain("Use the Read tool");
  });

  it.each(COULD_RUN)("leaves to the rule: %s", (command) => {
    expect(textOnlyRefusal(command, ASKED)).toBeNull();
  });

  it("says nothing about a command without the words", () => {
    expect(textOnlyRefusal("grep -rn production docs", ASKED)).toBeNull();
    expect(textOnlyRefusal(`grep -c "${FLAG}" a.md`, [])).toBeNull();
  });
});

describe("the hook", () => {
  const run = (command: string, root = REPO_ROOT) =>
    new Promise<{ code: number; out: string; err: string }>((done) => {
      const child = execFile(join(root, HOOK), [], (error, out, err) =>
        done({ code: error ? ((error as { code?: number }).code ?? -1) : 0, out, err }),
      );
      child.stdin!.end(JSON.stringify({ tool_name: "Bash", tool_input: { command }, cwd: REPO_ROOT }));
    });

  it("refuses a search for the words, says what to do, and is silent on the rest", async () => {
    const refused = await run(TEXT_ONLY[0]!);
    expect(refused.code).toBe(2);
    expect(refused.err).toContain("Read tool");
    expect(await run(COULD_RUN[0]!)).toEqual({ code: 0, out: "", err: "" });
    expect(await run("git status")).toEqual({ code: 0, out: "", err: "" });
  }, 30_000);

  it("leaves the call to the rule when the check can't run, as in a folder with no packages", async () => {
    const bare = mkdtempSync(join(tmpdir(), "books-text-only-"));
    onTestFinished(() => rmSync(bare, { recursive: true, force: true }));
    cpSync(join(REPO_ROOT, HOOK), join(bare, HOOK), { recursive: true });
    expect(await run(TEXT_ONLY[0]!, bare)).toMatchObject({ code: 0, out: "" });
  }, 30_000);

  it("starts Node for every text a rule in settings.json asks about", () => {
    const asked = askedWords(settings);
    expect(asked).toEqual(ASKED);
    const shim = readFileSync(join(REPO_ROOT, HOOK), "utf8");
    for (const words of asked) expect(shim).toMatch(new RegExp(`\\*"?${words}"?\\*`));
  });

  it("runs before every Bash call", () => {
    const { hooks } = JSON.parse(settings) as {
      hooks: { PreToolUse: { matcher: string; hooks: { command: string }[] }[] };
    };
    const forBash = hooks.PreToolUse.filter((entry) => entry.matcher === "Bash").flatMap((entry) => entry.hooks);
    expect(forBash.map((hook) => hook.command)).toContain(`"$CLAUDE_PROJECT_DIR"/${HOOK}`);
  });
});

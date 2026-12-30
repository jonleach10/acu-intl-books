// The gh text hook: what a Bash command would post to GitHub (pure), then the shim for real, fed the hook's JSON
// with synthetic sources through the env vars. Synthetic values only; the shapes are put together at run time, so
// this file holds none of them whole.

import { execFile } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ghPosts } from "../scripts/guard/gh";
import { SHAPES_ONLY } from "../scripts/guard/hooks";
import { COMMERZBANK_HEADER } from "../src/tools/import-bank-statement/formats/commerzbank";

const none = { refusals: [], files: [], texts: [] };

describe("ghPosts", () => {
  it("passes a command that posts nothing to GitHub", () => {
    for (const command of [
      "git status",
      "gh pr view 12 --json title",
      "gh pr list --state open",
      "gh run list --limit 5",
      "gh api repos/o/r/pulls/12",
      "gh pr edit 12 --add-label bug",
      "gh pr review 12 --approve",
      'grep -n "gh pr create --body x" notes.md',
      'git commit -m "Run gh pr create with --body-file"',
      "git log --author gh",
    ])
      expect(ghPosts(command), command).toEqual(none);
  });

  it("reads gh wherever it sits in a command, so a wrapper can't hide it, and an echo of one is refused too", () => {
    for (const command of [
      "timeout 60 gh pr create --title T --body x",
      "sudo -u someone gh pr comment 1 -b x",
      "nice -n 5 /usr/local/bin/gh issue comment 2 --body x",
      "echo gh pr comment 1 --body hi",
    ])
      expect(ghPosts(command).refusals, command).toHaveLength(1);
  });

  it("reads the script of any shell's -c, whatever flags go with it", () => {
    for (const command of [
      "bash -lc 'gh pr comment 1 -b x'",
      "dash -c 'gh pr comment 1 -b x'",
      "zsh -ec 'gh issue comment 2 --body x'",
      "ksh -c 'gh issue comment 2 --body x'",
    ])
      expect(ghPosts(command).refusals, command).toHaveLength(1);
  });

  it("refuses a body file another part of the command names, since it may write it after the check reads it", () => {
    const heredoc = ["cat > /abs/body.md <<'EOF'", "Text", "EOF", "gh pr create --title T --body-file /abs/body.md"];
    expect(ghPosts(heredoc.join("\n")).refusals).toHaveLength(1);
    expect(ghPosts("printf x >body.md && gh pr comment 1 -F body.md").refusals).toHaveLength(1);
    expect(ghPosts("cp a.md /abs/b.md; gh issue comment 2 --body-file=/abs/b.md").refusals).toHaveLength(1);
    expect(ghPosts("git push && gh pr comment 1 -F /abs/notes-body.md").refusals).toEqual([]);
    expect(ghPosts("cat body.md.bak && gh pr comment 1 -F /abs/body.md").refusals).toEqual([]);
  });

  it("checks a body file and an inline title", () => {
    expect(ghPosts('gh pr create --title "Add the guard" --body-file /abs/body.md --base main')).toEqual({
      refusals: [],
      files: [{ label: "gh pr create --body-file", path: "/abs/body.md" }],
      texts: [{ label: "gh pr create --title", text: "Add the guard" }],
    });
    expect(ghPosts("gh issue create -t 'A title' -F body.md")).toEqual({
      refusals: [],
      files: [{ label: "gh issue create -F", path: "body.md" }],
      texts: [{ label: "gh issue create -t", text: "A title" }],
    });
  });

  it("reads --flag=value and a short flag's joined value", () => {
    expect(ghPosts("gh pr edit 3 --title=New --body-file=b.md")).toEqual({
      refusals: [],
      files: [{ label: "gh pr edit --body-file", path: "b.md" }],
      texts: [{ label: "gh pr edit --title", text: "New" }],
    });
    expect(ghPosts("gh issue comment 4 -Fb.md")).toMatchObject({ files: [{ path: "b.md" }] });
  });

  it("refuses an inline body, and says to use a body file", () => {
    for (const command of [
      'gh pr create --title T --body "Some text"',
      "gh pr comment 12 -b hi",
      "gh issue comment 4 --body=hi",
      "gh issue create -t T -b x",
      "gh pr review 12 --comment --body looks-good",
      "gh pr merge 12 --body x",
      "gh release create v1 --notes x",
    ]) {
      const post = ghPosts(command);
      expect(post.refusals, command).toHaveLength(1);
      expect(post.refusals[0], command).toMatch(/file/);
    }
  });

  it("refuses the body that Claude Code's usual heredoc makes", () => {
    const command = ["gh pr create --title T --body \"$(cat <<'EOF'", "Body text", "EOF", ')"'].join("\n");
    expect(ghPosts(command).refusals).toHaveLength(1);
  });

  it("refuses text the shell would change: a variable, a substitution or backticks", () => {
    for (const command of [
      'gh pr create --title "$TITLE" --body-file b.md',
      "gh pr create --title T --body-file $FILE",
      'gh issue close 4 --comment "see `cat x`"',
      "gh api repos/o/r/issues -f title=$(cat t)",
    ])
      expect(ghPosts(command).refusals, command).toHaveLength(1);
  });

  it("refuses a body read from stdin, the editor, or the commits", () => {
    for (const command of [
      "gh pr create -t T --body-file -",
      "gh pr comment 1 --editor",
      "gh issue create -e",
      "gh pr create --fill",
      "gh pr create -f",
      "gh pr create --fill-verbose",
      "gh api repos/o/r/issues --input -",
      "gh api repos/o/r/issues -F body=@-",
    ])
      expect(ghPosts(command).refusals, command).toHaveLength(1);
  });

  it("checks the comment that close and reopen post", () => {
    expect(ghPosts('gh pr close 9 -c "Superseded by 10"')).toEqual({
      refusals: [],
      files: [],
      texts: [{ label: "gh pr close -c", text: "Superseded by 10" }],
    });
    expect(ghPosts("gh issue reopen 9 --comment back").texts).toHaveLength(1);
  });

  it("refuses a gist: its files aren't checked", () => {
    expect(ghPosts("gh gist create notes.md").refusals).toHaveLength(1);
    expect(ghPosts("gh gist list")).toEqual(none);
  });

  it("checks gh api's fields: a body only from a file, other fields inline, an --input file", () => {
    expect(ghPosts("gh api repos/o/r/issues/4/comments -F body=@c.md")).toEqual({
      refusals: [],
      files: [{ label: "gh api -F body", path: "c.md" }],
      texts: [],
    });
    expect(ghPosts("gh api repos/o/r/issues -f title=Hello -F labels[]=bug")).toEqual({
      refusals: [],
      files: [],
      texts: [
        { label: "gh api -f title", text: "Hello" },
        { label: "gh api -F labels[]", text: "bug" },
      ],
    });
    expect(ghPosts("gh api graphql --raw-field query='mutation { x }'").texts).toEqual([
      { label: "gh api --raw-field query", text: "mutation { x }" },
    ]);
    expect(ghPosts("gh api repos/o/r/issues --input req.json").files).toEqual([
      { label: "gh api --input", path: "req.json" },
    ]);
    expect(ghPosts("gh api repos/o/r/issues/4/comments -f body=hi").refusals).toHaveLength(1);
    expect(ghPosts("gh api repos/o/r/issues/4/comments --raw-field=body=hi").refusals).toHaveLength(1);
  });

  it("finds gh after other commands, an env prefix, a path, or inside a substitution or sh -c", () => {
    expect(ghPosts("git push -u origin x && gh pr comment 1 -F /abs/c.md").files).toHaveLength(1);
    expect(ghPosts("GH_PAGER= env NO_COLOR=1 gh pr comment 1 -F /abs/c.md").files).toHaveLength(1);
    expect(ghPosts("/opt/homebrew/bin/gh pr comment 1 -b hi").refusals).toHaveLength(1);
    expect(ghPosts("url=$(gh pr create -t T -b x)").refusals).toHaveLength(1);
    expect(ghPosts("sh -c 'gh issue comment 2 -b hi'").refusals).toHaveLength(1);
    expect(ghPosts("echo 1; (gh pr comment 1 -b hi)").refusals).toHaveLength(1);
  });

  it("refuses gh run through xargs or eval, where the text isn't on the line", () => {
    expect(ghPosts("cat ids | xargs -I{} gh pr comment {} -F c.md").refusals).toHaveLength(1);
    expect(ghPosts("eval gh pr list").refusals).toHaveLength(1);
  });

  it("refuses a relative file after a cd, since the hook can't tell where it is", () => {
    expect(ghPosts("cd sub && gh pr comment 1 -F c.md").refusals).toHaveLength(1);
    expect(ghPosts("cd sub && gh pr comment 1 -F /abs/c.md").refusals).toEqual([]);
  });

  it("refuses a command it can't read, when it names gh", () => {
    expect(ghPosts("gh pr comment 1 -b 'unterminated").refusals).toHaveLength(1);
    expect(ghPosts("echo 'unterminated")).toEqual(none);
  });
});

// The shim's tsx command opens a pipe, which a sandboxed session refuses. The real hook runs outside the sandbox, and CI
// runs these.
describe.skipIf(process.platform === "win32")("the shim, fed the hook's JSON", () => {
  const SHIM = resolve(__dirname, "../.claude/hooks/gh-text-check");
  const IBAN = ["GB33B", "UKB20", "20155", "55555", "55"].join("");
  let tmp: string;
  let env: NodeJS.ProcessEnv;

  const hook = (command: string, extra: NodeJS.ProcessEnv = {}, tool = "Bash") =>
    new Promise<{ code: number; out: string; err: string }>((done) => {
      const child = execFile(SHIM, [], { env: { ...env, ...extra } }, (error, stdout, stderr) =>
        done({ code: error ? ((error as { code?: number }).code ?? -1) : 0, out: stdout, err: stderr }),
      );
      child.stdin!.end(JSON.stringify({ tool_name: tool, tool_input: { command }, cwd: tmp }));
    });

  beforeAll(async () => {
    tmp = await mkdtemp(join(tmpdir(), "guard-gh-"));
    const files: Record<string, string> = {
      "real/config.json": JSON.stringify({ personalCards: ["4321"] }),
      "real/config/vendor-aliases.json": JSON.stringify({ vendors: [], credits: [], creditDefault: "PAYMENT" }),
      "real/downloads/302-5550001-0000001/invoice.pdf": "",
      "exports/2026.csv": [
        COMMERZBANK_HEADER,
        ["05.10.2026", "05.10.2026", "Transfer", "Canary Person text", "-5", "EUR", "DE00123456780000000000"]
          .concat(["", "", "Canary Person", ""])
          .join(";"),
      ].join("\r\n"),
      "clean.md": "## At a glance\n\nAdds the guard.\n",
      "iban.md": `Pay to ${IBAN} please.\n`,
      "term.md": "Ask Canary Person.\n",
    };
    for (const [path, text] of Object.entries(files)) {
      await mkdir(join(tmp, path, ".."), { recursive: true });
      await writeFile(join(tmp, path), text);
    }
    await mkdir(join(tmp, "control"));
    env = {
      PATH: process.env.PATH,
      HOME: tmp,
      GUARD_REAL_DATA_DIR: join(tmp, "real"),
      GUARD_BANK_EXPORTS_DIR: join(tmp, "exports"),
      GUARD_CONTROL_DIR: join(tmp, "control"),
    };
  }, 60_000);

  afterAll(async () => {
    await rm(tmp, { recursive: true, force: true });
  });

  it("lets through a command without gh, another tool, and a clean post", async () => {
    expect(await hook("git status")).toMatchObject({ code: 0 });
    expect(await hook("gh pr comment 1 -b x", {}, "Read")).toMatchObject({ code: 0 });
    expect(await hook('gh pr create --title "Add the guard" --body-file clean.md')).toMatchObject({ code: 0 });
  }, 30_000);

  it("blocks a body file with a bank identifier or a list term, by kind and place only", async () => {
    const iban = await hook("gh pr create --title T --body-file iban.md");
    expect(iban.code).toBe(2);
    expect(iban.err).toContain("iban.md: line 1");
    expect(iban.err).not.toContain(IBAN);
    const term = await hook(`gh issue comment 4 --body-file ${join(tmp, "term.md")}`);
    expect(term.code).toBe(2);
    expect(term.err).not.toContain("Canary Person");
  }, 30_000);

  it("blocks a title with a queue reference, an inline body, and a file it can't read", async () => {
    expect(await hook("gh pr create --title 'Fix Q12' --body-file clean.md")).toMatchObject({ code: 2 });
    expect(await hook("gh pr comment 1 --body hi")).toMatchObject({ code: 2 });
    expect(await hook("gh pr comment 1 --body-file missing.md")).toMatchObject({ code: 2 });
  }, 30_000);

  it("blocks when the lists can't be read or found, except with shapes only, which checks shapes", async () => {
    // The control folder is there, with none of the real files in it.
    const empty = await hook("gh pr comment 1 --body-file clean.md", { GUARD_REAL_DATA_DIR: join(tmp, "control") });
    expect([empty.code, empty.err]).toEqual([2, expect.stringContaining("The real-data lists can't be read")]);

    const unset = { GUARD_REAL_DATA_DIR: undefined, GUARD_BANK_EXPORTS_DIR: undefined, GUARD_CONTROL_DIR: undefined };
    for (const away of [{ GUARD_REAL_DATA_DIR: join(tmp, "nowhere") }, { GUARD_CONTROL_DIR: "" }, unset]) {
      const refused = await hook("gh pr comment 1 --body-file clean.md", away);
      expect([refused.code, refused.out]).toEqual([2, ""]);
      expect(refused.err).toMatch(
        /so the command is blocked: The guard can't find the real files, so nothing passes\./,
      );
      expect(refused.err).toContain("Write ~/.config/acu-intl-books/guard.json");
      expect(refused.err).not.toContain(tmp);
    }
    // A command that posts nothing asks for no folder.
    expect(await hook("gh pr list", unset)).toEqual({ code: 0, out: "", err: "" });

    const session = { ...unset, GUARD_SHAPES_ONLY: "1" };
    expect(await hook("gh pr comment 1 --body-file term.md", session)).toMatchObject({ code: 0 });
    expect(await hook("gh pr comment 1 --body-file iban.md", session)).toMatchObject({ code: 2 });
  }, 30_000);

  it("says in one line that the lists are skipped, whether it lets the post through or blocks it", async () => {
    const said = `The gh text check: ${SHAPES_ONLY}`;
    const session = { GUARD_SHAPES_ONLY: "1" };
    const passed = await hook("gh pr comment 1 --body-file clean.md", session);
    // Claude Code shows a systemMessage. It shows no stderr of a hook that lets the call run.
    expect(passed).toEqual({ code: 0, out: `${JSON.stringify({ systemMessage: said })}\n`, err: "" });
    const blocked = await hook("gh pr comment 1 --body-file iban.md", session);
    expect([blocked.code, blocked.out, blocked.err.split("\n")[0]]).toEqual([2, "", said]);
    // With the lists on, or nothing to post, there is nothing to say.
    expect(await hook("gh pr comment 1 --body-file clean.md")).toEqual({ code: 0, out: "", err: "" });
    expect(await hook("gh pr list", session)).toEqual({ code: 0, out: "", err: "" });
  }, 30_000);

  it("blocks JSON it can't read", async () => {
    const result = await new Promise<number>((done) => {
      const child = execFile(SHIM, [], { env }, (error) => done(error ? ((error as { code?: number }).code ?? -1) : 0));
      child.stdin!.end("{ not json, but it names gh");
    });
    expect(result).toBe(2);
  }, 30_000);
});

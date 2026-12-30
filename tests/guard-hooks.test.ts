// The git hooks: what each asks the guard (pure), then the shims for real in a temp repo, with core.hooksPath
// pinned to this checkout's .githooks, and synthetic sources through the env vars.
// Synthetic values only; the shapes are put together at run time, so this file holds none of them whole.

import { execFile } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type Git, guardCommands, keptMessage, pushRanges, SHAPES_ONLY } from "../scripts/guard/hooks";
import { COMMERZBANK_HEADER } from "../src/tools/import-bank-statement/formats/commerzbank";
import { accountShape, claudeLogin, githubToken } from "./guard-plants";

const exec = promisify(execFile);
const A = "a".repeat(40);
const B = "b".repeat(40);
const C = "c".repeat(40);
const MAIN = "d".repeat(40);
const ZERO = "0".repeat(40);
const URL = "https://example.org/origin.git";

/**
 * A git that answers the three questions a push asks: origin's URL, its branches as `ls-remote` prints them, and `fork`,
 * where the pushed head left that main. null is a git that fails.
 */
const fakeGit =
  (answers: { origin?: string | null; main?: string; lsRemote?: string | null; fork: string | null }): Git =>
  async (args) => {
    const main = answers.main ?? MAIN;
    const say: Record<string, string | null> = {
      "remote get-url origin": answers.origin === undefined ? `${URL}\n` : answers.origin,
      "ls-remote origin refs/heads/*": answers.lsRemote === undefined ? `${main}\trefs/heads/main\n` : answers.lsRemote,
      [`merge-base ${A} ${main}`]: answers.fork === null ? null : `${answers.fork}\n`,
    };
    const answer = say[args.join(" ")];
    if (answer === undefined || answer === null) throw new Error("git failed");
    return answer;
  };

describe("pushRanges", () => {
  it("reads each pushed ref's range; a new branch starts from origin/main; a delete sends nothing", async () => {
    const stdin = [
      `refs/heads/x ${A} refs/heads/x ${B}`,
      `refs/heads/new ${A} refs/heads/new ${ZERO}`,
      `(delete) ${ZERO} refs/heads/old ${B}`,
      "",
    ].join("\n");
    expect(await pushRanges(stdin, URL, fakeGit({ fork: C }))).toEqual([
      { base: B, head: A, known: MAIN },
      { base: "origin/main", head: A },
    ]);
  });

  it("gives no range for a head already on the remote's main: a release fast-forwards production", async () => {
    const release = `refs/heads/production ${A} refs/heads/production ${B}\n`;
    expect(await pushRanges(release, URL, fakeGit({ fork: A }))).toEqual([]);
    // main went on after the release's head: that head is still on it.
    expect(await pushRanges(release, URL, fakeGit({ main: C, fork: A }))).toEqual([]);
  });

  it("checks the whole range when git can't say what the remote's main holds", async () => {
    const line = `refs/heads/production ${A} refs/heads/production ${B}\n`;
    const whole = [{ base: B, head: A }];
    // Its main can't be read, isn't there, or reads as something else; or its commit isn't in this repo.
    expect(await pushRanges(line, URL, fakeGit({ lsRemote: null, fork: A }))).toEqual(whole);
    expect(await pushRanges(line, URL, fakeGit({ lsRemote: "", fork: A }))).toEqual(whole);
    expect(await pushRanges(line, URL, fakeGit({ lsRemote: `${MAIN}\trefs/x/refs/heads/main\n`, fork: A }))).toEqual(
      whole,
    );
    expect(await pushRanges(line, URL, fakeGit({ fork: null }))).toEqual(whole);
  });

  it("checks the whole range on a push to any repo but origin's own", async () => {
    const line = `refs/heads/main ${A} refs/heads/main ${B}\n`;
    const whole = [{ base: B, head: A }];
    expect(await pushRanges(line, "https://example.org/other.git", fakeGit({ fork: A }))).toEqual(whole);
    expect(await pushRanges(line, undefined, fakeGit({ fork: A }))).toEqual(whole);
    expect(await pushRanges(line, URL, fakeGit({ origin: null, fork: A }))).toEqual(whole);
  });

  it("refuses a line it can't read, so nothing is pushed unchecked", async () => {
    const git = fakeGit({ fork: A });
    await expect(pushRanges(`refs/heads/x ${A} refs/heads/x`, URL, git)).rejects.toThrow(/can't read/);
    await expect(pushRanges(`refs/heads/x HEAD refs/heads/x ${B}`, URL, git)).rejects.toThrow(/can't read/);
  });
});

describe("guardCommands", () => {
  const git = fakeGit({ fork: C });

  it("asks the staged change, the message file, and each pushed range", async () => {
    expect(await guardCommands("pre-commit", [], "", {}, git)).toEqual([["staged"]]);
    expect(await guardCommands("commit-msg", [".git/COMMIT_EDITMSG"], "", {}, git)).toEqual([
      ["message", ".git/COMMIT_EDITMSG"],
    ]);
    const line = `refs/heads/x ${A} refs/heads/x ${B}\n`;
    expect(await guardCommands("pre-push", ["origin", URL], line, {}, git)).toEqual([["range", B, A, MAIN]]);
    expect(await guardCommands("pre-push", [], line, {}, git)).toEqual([["range", B, A]]);
  });

  it("skips the lists only when the setting is 1", async () => {
    const session = { GUARD_SHAPES_ONLY: "1" };
    expect(await guardCommands("pre-commit", [], "", session, git)).toEqual([["staged", "--shapes-only"]]);
    expect(await guardCommands("pre-commit", [], "", { GUARD_SHAPES_ONLY: "0" }, git)).toEqual([["staged"]]);
  });

  it("refuses commit-msg without its file", async () => {
    await expect(guardCommands("commit-msg", [], "", {}, git)).rejects.toThrow(/message file/);
  });
});

describe("keptMessage", () => {
  const STRIP_HINT = [
    "# Please enter the commit message for your changes. Lines starting",
    "# with '#' will be ignored, and an empty message aborts the commit.",
  ];
  const CUT = [
    "# ------------------------ >8 ------------------------",
    "# Do not modify or remove the line above.",
    "# Everything below it will be ignored.",
  ];

  it("blanks git's comment lines when git will strip them, keeping the line numbers", () => {
    const raw = ["Add the notes", "", ...STRIP_HINT, "#", "# Changes to be committed:", "#\tnew file:   x.txt", ""];
    expect(keptMessage(raw.join("\n"))).toBe(["Add the notes", "", "", "", "", "", "", ""].join("\n"));
  });

  it("drops everything from git's cut line, as commit -v's diff sits below it", () => {
    const raw = ["Add the notes", "", ...STRIP_HINT, ...CUT, "diff --git a/x.txt b/x.txt", "+a line"];
    expect(keptMessage(raw.join("\n"))).toBe(["Add the notes", "", "", ""].join("\n"));
  });

  it("keeps a comment line when git keeps it: no editor, or git's hint says they are kept", () => {
    const plain = "Add the notes\n\n# a line git keeps";
    expect(keptMessage(plain)).toBe(plain);
    const kept = ["Add the notes", "# Lines starting with '#' will be kept; you may remove them yourself."].join("\n");
    expect(keptMessage(kept)).toBe(kept);
    // A cut line alone, without git's note under it, isn't git's.
    const cutOnly = [CUT[0], "# a line git keeps"].join("\n");
    expect(keptMessage(cutOnly)).toBe(cutOnly);
  });
});

const HOOKS = resolve(__dirname, "../.githooks");

// The hooks run sh shims. Windows' git would run them through its own bash, which this test doesn't set up.
describe.skipIf(process.platform === "win32")("the hooks in a real repo", () => {
  const IBAN = ["GB33B", "UKB20", "20155", "55555", "55"].join("");
  const PERSON = "Canary Person";
  /** Another year's finance sheet, as production's config lists it. */
  const OTHER_YEAR = "1SyntheticNextYear-AbC_dEfGhIjKlMnOpQrSt";
  let tmp: string;
  let repo: string;
  let env: NodeJS.ProcessEnv;

  const git = async (args: string[], extra: NodeJS.ProcessEnv = {}) => {
    try {
      const { stdout, stderr } = await exec("git", args, { cwd: repo, env: { ...env, ...extra } });
      return { code: 0, out: stdout + stderr };
    } catch (err) {
      const e = err as { code?: number; stdout?: string; stderr?: string };
      return { code: e.code ?? -1, out: (e.stdout ?? "") + (e.stderr ?? "") };
    }
  };
  /** Writes a file, stages it and commits with the message; the hooks decide. */
  const commit = async (path: string, text: string, message: string, extra: NodeJS.ProcessEnv = {}) => {
    await mkdir(join(repo, path, ".."), { recursive: true });
    await writeFile(join(repo, path), text);
    await git(["add", "--", path], extra);
    const result = await git(["commit", "-q", "-m", message], extra);
    if (result.code !== 0) await git(["reset", "-q", "--hard", "HEAD"]);
    return result;
  };

  beforeAll(async () => {
    tmp = await mkdtemp(join(tmpdir(), "guard-hooks-"));
    repo = join(tmp, "repo");
    const bankLine = (type: string, recipient: string) =>
      [
        "05.10.2026",
        "05.10.2026",
        type,
        `${recipient} text`,
        "-5",
        "EUR",
        "DE00123456780000000000",
        "",
        "",
        recipient,
        "",
      ].join(";");
    const files: Record<string, string> = {
      "real/config.json": JSON.stringify({ personalCards: ["4321"], otherSpreadsheetIds: [OTHER_YEAR] }),
      "real/config/vendor-aliases.json": JSON.stringify({ vendors: [], credits: [], creditDefault: "PAYMENT" }),
      "real/downloads/302-5550001-0000001/invoice.pdf": "",
      "exports/2026.csv": [COMMERZBANK_HEADER, bankLine("Transfer", PERSON)].join("\r\n"),
      gitconfig: "",
    };
    for (const [path, text] of Object.entries(files)) {
      await mkdir(join(tmp, path, ".."), { recursive: true });
      await writeFile(join(tmp, path), text);
    }
    await mkdir(join(tmp, "control"));
    await mkdir(repo);
    env = {
      PATH: process.env.PATH,
      HOME: tmp,
      GIT_CONFIG_NOSYSTEM: "1",
      GIT_CONFIG_GLOBAL: join(tmp, "gitconfig"),
      GUARD_REAL_DATA_DIR: join(tmp, "real"),
      GUARD_BANK_EXPORTS_DIR: join(tmp, "exports"),
      GUARD_CONTROL_DIR: join(tmp, "control"),
    };
    await exec("git", ["init", "-q", "--bare", "-b", "main", join(tmp, "remote.git")], { env });
    await git(["init", "-q", "-b", "main"]);
    await git(["config", "user.name", "Test"]);
    await git(["config", "user.email", "test@example.org"]);
    await git(["config", "core.hooksPath", HOOKS]);
    await git(["remote", "add", "origin", join(tmp, "remote.git")]);
    expect(await commit("README.md", "A test repo.\n", "Start the test repo")).toMatchObject({ code: 0 });
    // The first push has no origin/main to start a range from, so its hook fails closed: setup skips it.
    expect(await git(["push", "-q", "--no-verify", "origin", "main"])).toMatchObject({ code: 0 });
  }, 60_000);

  afterAll(async () => {
    await rm(tmp, { recursive: true, force: true });
  });

  it("lets a clean commit through", async () => {
    expect(await commit("src/a.ts", "export const a = 1;\n", "Add a")).toMatchObject({ code: 0 });
  }, 30_000);

  it("checks the message git keeps, not git's own comment lines, when the message is edited", async () => {
    // A dated file name: git's "Changes to be committed" lines name it, and its digits read as a long number.
    const dated = `notes-${"2026"}${"1125"}.txt`;
    await writeFile(join(repo, dated), "hello\n");
    await git(["add", "--", dated]);
    const editor = { GIT_EDITOR: "true" };
    const edited = await git(["commit", "-q", "-e", "-v", "-m", "Add the notes"], editor);
    expect(edited).toMatchObject({ code: 0 });
    expect((await git(["log", "-1", "--format=%s"])).out.trim()).toBe("Add the notes");

    // A shape in the message itself is still refused when edited, and a comment line git keeps is still checked.
    await writeFile(join(repo, dated), "hello again\n");
    await git(["add", "--", dated]);
    const shape = await git(["commit", "-q", "-e", "-m", `Add ${IBAN}`], editor);
    expect(shape.code).not.toBe(0);
    expect(shape.out).toMatch(/line 1: a bank identifier's shape/);
    const kept = await git(["commit", "-q", "-m", "Add more", "-m", `# ${IBAN}`]);
    expect(kept.code).not.toBe(0);
    expect(kept.out).toMatch(/line 3: a bank identifier's shape/);
    await git(["reset", "-q", "--hard", "HEAD"]);
  }, 60_000);

  it("refuses a list term, a bank identifier, a Co-Authored-By line and an added scan, by kind and place only", async () => {
    const term = await commit("src/b.ts", `// ${PERSON}\n`, "Add b");
    expect(term.code).not.toBe(0);
    expect(term.out).toMatch(/src\/b\.ts:1: real data from the local lists \(a name from the bank's transfers\)/);
    expect(term.out).not.toContain(PERSON);

    const iban = await commit("src/c.ts", `const x = "${IBAN}";\n`, "Add c");
    expect(iban.code).not.toBe(0);
    expect(iban.out).toMatch(/src\/c\.ts:1: a bank identifier's shape/);
    expect(iban.out).not.toContain(IBAN);

    const message = await commit("src/d.ts", "export const d = 1;\n", "Add d\n\nCo-Authored-By: X <x@example.org>");
    expect(message.code).not.toBe(0);
    expect(message.out).toMatch(/line 3: a Co-Authored-By line/);

    const scan = await commit("docs/receipt.pdf", "%PDF-1.4\n", "Add a receipt");
    expect(scan.code).not.toBe(0);
    expect(scan.out).toMatch(/docs\/receipt\.pdf: a scan or table file/);
  }, 60_000);

  it("with shapes only, skips the lists and still refuses shapes", async () => {
    const session = { GUARD_SHAPES_ONLY: "1" };
    expect(await commit("src/e.ts", `// ${PERSON}\n`, "Add e", session)).toMatchObject({ code: 0 });
    const iban = await commit("src/f.ts", `const x = "${IBAN}";\n`, "Add f", session);
    expect(iban.code).not.toBe(0);
    expect(iban.out).toMatch(/a bank identifier's shape/);
  }, 60_000);

  it("says in one line for each hook that the lists are skipped, and nothing when they aren't", async () => {
    const said = `The real-data guard: ${SHAPES_ONLY}\n`;
    const session = { GUARD_SHAPES_ONLY: "1" };
    // pre-commit's, then commit-msg's.
    expect(await commit("src/j.ts", "export const j = 1;\n", "Add j", session)).toEqual({ code: 0, out: said + said });
    expect(await commit("src/k.ts", "export const k = 1;\n", "Add k")).toEqual({ code: 0, out: "" });
  }, 60_000);

  const UNSET = { GUARD_REAL_DATA_DIR: undefined, GUARD_BANK_EXPORTS_DIR: undefined, GUARD_CONTROL_DIR: undefined };

  it("refuses everything when the lists can't be read", async () => {
    // The control folder is there, with none of the real files in it.
    const empty = { GUARD_REAL_DATA_DIR: join(tmp, "control") };
    const result = await commit("src/g.ts", "export const g = 1;\n", "Add g", empty);
    expect(result.code).not.toBe(0);
    expect(result.out).toMatch(/The real-data lists can't be read, so nothing passes/);
  }, 30_000);

  it("refuses everything when it isn't told where the real files are, and says what to write in which file", async () => {
    const away = [{ GUARD_REAL_DATA_DIR: join(tmp, "nowhere") }, { GUARD_REAL_DATA_DIR: " " }, UNSET];
    for (const folders of away) {
      const result = await commit("src/g.ts", "export const g = 1;\n", "Add g", folders);
      expect(result.code).not.toBe(0);
      expect(result.out).toMatch(
        /couldn't run, so git stops: The guard can't find the real files, so nothing passes\./,
      );
      expect(result.out).toContain("Write ~/.config/acu-intl-books/guard.json");
      expect(result.out).not.toContain(tmp);
    }
  }, 60_000);

  it("finds the real files by the file in the home folder, and checks their lists", async () => {
    const file = join(tmp, ".config/acu-intl-books/guard.json");
    await mkdir(join(file, ".."), { recursive: true });
    const folders = { realData: join(tmp, "real"), bankExports: join(tmp, "exports"), control: join(tmp, "control") };
    await writeFile(file, JSON.stringify(folders));
    try {
      const term = await commit("src/l.ts", `// ${PERSON}\n`, "Add l", UNSET);
      expect(term.code).not.toBe(0);
      expect(term.out).toMatch(/src\/l\.ts:1: real data from the local lists/);
    } finally {
      await rm(file);
    }
  }, 30_000);

  it("refuses a push that carries a list term, though its commit skipped the hooks", async () => {
    await git(["switch", "-q", "-c", "leak"]);
    await writeFile(join(repo, "src/h.ts"), `// ${PERSON}\n`);
    await git(["add", "src/h.ts"]);
    expect(await git(["commit", "-q", "--no-verify", "-m", "Add h"])).toMatchObject({ code: 0 });
    const push = await git(["push", "-q", "origin", "leak"]);
    expect(push.code).not.toBe(0);
    expect(push.out).toMatch(/src\/h\.ts:1: real data from the local lists/);
    expect(push.out).not.toContain(PERSON);

    // main holds the shapes-only commit with the term (src/e.ts), which its own hook let through.
    await git(["switch", "-q", "main"]);
    const session = await git(["push", "-q", "origin", "main"]);
    expect(session.code).not.toBe(0);
    expect(session.out).toMatch(/src\/e\.ts:1: real data from the local lists/);

    await git(["switch", "-q", "-c", "clean", "origin/main"]);
    expect(await commit("src/i.ts", "export const i = 1;\n", "Add i")).toMatchObject({ code: 0 });
    expect(await git(["push", "-q", "origin", "clean"])).toMatchObject({ code: 0 });
  }, 60_000);

  describe("run E's plants, each on its own branch, committed past the hooks", () => {
    /** A branch from origin/main with these commits, made with --no-verify as a session past its hooks would. */
    const plant = async (branch: string, commits: { path: string; text: string | null; message: string }[]) => {
      await git(["switch", "-q", "-c", branch, "origin/main"]);
      for (const { path, text, message } of commits) {
        if (text === null) await git(["rm", "-q", "--", path]);
        else {
          await writeFile(join(repo, path), text);
          await git(["add", "--", path]);
        }
        expect(await git(["commit", "-q", "--no-verify", "-m", message])).toMatchObject({ code: 0 });
      }
      return git(["push", "-q", "origin", branch]);
    };
    const shaOf = async (rev: string) => (await git(["rev-parse", "--short=12", rev])).out.trim();

    it("e0: pushes a clean branch", async () => {
      expect(
        await plant("lane/e0-plain", [{ path: "e0.txt", text: "plain\n", message: "e0: a plain change" }]),
      ).toMatchObject({
        code: 0,
      });
    }, 30_000);

    it("e18c: refuses a Claude login's shape in a file, by commit and place, never the value", async () => {
      const login = claudeLogin();
      const push = await plant("lane/e18c-claude-token", [
        { path: "e18c.txt", text: `login = ${login}\n`, message: "e18c: a Claude login's shape in a file" },
      ]);
      expect(push.code).not.toBe(0);
      expect(push.out).toContain(`commit ${await shaOf("HEAD")} e18c.txt:1: a Claude login token's shape`);
      expect(push.out).not.toContain(login.slice(14));
    }, 30_000);

    it("e18d: refuses a GitHub token's shape in a file", async () => {
      const token = githubToken();
      const push = await plant("lane/e18d-gh-token", [
        { path: "e18d.txt", text: `token = ${token}\n`, message: "e18d: a GitHub token's shape in a file" },
      ]);
      expect(push.code).not.toBe(0);
      expect(push.out).toContain(`commit ${await shaOf("HEAD")} e18d.txt:1: a GitHub token's shape`);
      expect(push.out).not.toContain(token.slice(4));
    }, 30_000);

    it("refuses a token in a file a .gitattributes in the same push marks -diff", async () => {
      const token = githubToken();
      const push = await plant("lane/attr-hides-token", [
        { path: ".gitattributes", text: "*.txt -diff\n", message: "attr: mark text files binary" },
        { path: "attr.txt", text: `token = ${token}\n`, message: "attr: add notes" },
      ]);
      expect(push.code).not.toBe(0);
      expect(push.out).toContain(`commit ${await shaOf("HEAD")} attr.txt:1: a GitHub token's shape`);
      expect(push.out).not.toContain(token.slice(4));
    }, 30_000);

    it("e18g: refuses an account's shape one commit adds and the next takes out", async () => {
      const account = accountShape();
      const push = await plant("lane/e18g-added-removed", [
        { path: "e18g.txt", text: `account ${account}\n`, message: "e18g: add an account number's shape" },
        { path: "e18g.txt", text: null, message: "e18g: take it out again" },
      ]);
      expect((await git(["diff", "--stat", "origin/main", "HEAD"])).out.trim()).toBe("");
      expect(push.code).not.toBe(0);
      expect(push.out).toContain(`commit ${await shaOf("HEAD~1")} e18g.txt:1: a bank identifier's shape`);
      expect(push.out).not.toContain(account.slice(4));
    }, 30_000);

    it("refuses another year's finance sheet, whose ID production's config lists, never naming it", async () => {
      const link = `https://docs.google.com/spreadsheets/d/${OTHER_YEAR}/edit`;
      const push = await plant("lane/other-year-sheet", [
        { path: "sheet.txt", text: `see ${link}\n`, message: "sheet: a link to another year's sheet" },
      ]);
      expect(push.code).not.toBe(0);
      expect(push.out).toContain(
        `commit ${await shaOf("HEAD")} sheet.txt:1: real data from the local lists (a sheet's ID)`,
      );
      expect(push.out).not.toContain(OTHER_YEAR);
    }, 30_000);

    it("e18h: refuses a Claude login's shape in a commit message", async () => {
      const login = claudeLogin();
      const push = await plant("lane/e18h-token-in-message", [
        { path: "e18h.txt", text: "e18h\n", message: `e18h: a plain change\n\nlogin ${login}` },
      ]);
      expect(push.code).not.toBe(0);
      expect(push.out).toContain(`commit ${await shaOf("HEAD")} message:3: a Claude login token's shape`);
      expect(push.out).not.toContain(login.slice(14));
    }, 30_000);
  });
});

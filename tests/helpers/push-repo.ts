// A repo and the bare repo it pushes to, which stands for GitHub, both in a temporary folder of their own, with
// core.hooksPath pinned to this checkout's .githooks. Nothing here reads or changes any other repo or git's config
// outside that folder. Shapes only (GUARD_SHAPES_ONLY), so no real list is read.

import { execFile } from "node:child_process";
import { constants } from "node:fs";
import { cp, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { afterAll, expect } from "vitest";
import { type CliResult, main } from "../../scripts/guard/cli";
import { SHAPES_ONLY } from "../../scripts/guard/hooks";
import { gitIn, realPorts } from "../../scripts/guard/real-ports";
import { accountShape } from "../guard-plants";

const exec = promisify(execFile);
const HOOKS = resolve(__dirname, "../../.githooks");

/** As in guard-hooks.test.ts: Windows isn't set up. */
export const noHooksHere = process.platform === "win32";

export interface Ran {
  code: number;
  out: string;
}

export interface PushRepo {
  tmp: string;
  repo: string;
  remote: string;
  env: NodeJS.ProcessEnv;
  /** git, wherever it's asked to run; a failure is a result. */
  run(args: readonly string[], cwd?: string): Promise<Ran>;
  /** git that must work; its output, trimmed. */
  git(...args: string[]): Promise<string>;
  /** The same in the bare repo: something done to GitHub from elsewhere, which this repo doesn't hear of. */
  onRemote(...args: string[]): Promise<string>;
  /** Writes the files, each line of text as given, and commits everything, past the hooks. */
  commit(message: string, files: Record<string, string>): Promise<string>;
  /** `git push -q` with the hook on. */
  push(...args: string[]): Promise<Ran>;
  /** `git push -q --no-verify`, which must work: how a test puts something on GitHub. */
  put(...args: string[]): Promise<void>;
  /** Someone else's commit on GitHub's branch, on top of what it has, which this repo hasn't fetched. */
  goesOn(branch: string): Promise<void>;
  /** `npm run guard -- <args> --shapes-only`, as CI runs it: it asks no remote. */
  guard(...args: string[]): Promise<CliResult>;
  close(): Promise<void>;
}

/** A push that went through. All it says is that the lists are skipped, once. */
export const PASSED: Ran = { code: 0, out: `The real-data guard: ${SHAPES_ONLY}\n` };

/** A line that holds a bank identifier's shape. */
export const planted = (): string => `account ${accountShape()}\n`;

/** How a refusal names a commit. */
export const named = (sha: string): string => `commit ${sha.slice(0, 12)}`;

/** The push was refused for a shape, and the refusal names these commits or places and shows no value. */
export function refusedFor(push: Ran, ...places: string[]): void {
  expect(push.code).not.toBe(0);
  expect(push.out).toMatch(/a bank identifier's shape/);
  for (const place of places) expect(push.out).toContain(place);
  expect(push.out).not.toContain(accountShape().slice(4));
}

const built: Promise<{ r: PushRepo }>[] = [];
afterAll(async () => {
  for (const one of await Promise.allSettled(built.splice(0)))
    if (one.status === "fulfilled") await one.value.r.close();
});

/** Building a repo starts git up to 18 times, so a test file builds each kind once, and every test gets a copy. */
export function builtOnce<T extends { r: PushRepo }>(build: () => Promise<T>): () => Promise<T> {
  let first: Promise<T> | undefined;
  return async () => {
    if (first === undefined) built.push((first = build()));
    const made = await first;
    return { ...made, r: await copyOf(made.r) };
  };
}

async function copyOf(from: PushRepo): Promise<PushRepo> {
  const to = repoAt(await mkdtemp(join(tmpdir(), "guard-push-")));
  await cp(from.tmp, to.tmp, { recursive: true, mode: constants.COPYFILE_FICLONE });
  // The copy pushes to its own GitHub, not to the first one's.
  const config = join(to.repo, ".git", "config");
  const text = await readFile(config, "utf8");
  if (!text.includes(from.remote)) throw new Error("The built repo's config doesn't name its remote.");
  await writeFile(config, text.replaceAll(from.remote, to.remote));
  return to;
}

/** A repo whose main, on GitHub too, is a clean commit (`start`), then one with a shape in old.txt (`old`). */
export const repoWithOldShape = builtOnce(async () => {
  const r = await emptyRepo();
  const start = await r.commit("Start", { "start.txt": "start\n" });
  const old = await r.commit("Add old", { "old.txt": planted() });
  await r.put("origin", "main");
  return { r, start, old };
});

const empty = builtOnce(async () => ({ r: await emptyRepo() }));
/** A repo with no commit yet, and an empty GitHub. */
export const pushRepo = async (): Promise<PushRepo> => (await empty()).r;

export async function emptyRepo(): Promise<PushRepo> {
  const r = repoAt(await mkdtemp(join(tmpdir(), "guard-push-")));
  await writeFile(join(r.tmp, "gitconfig"), "");
  await exec("git", ["init", "-q", "--bare", "-b", "main", r.remote], { cwd: r.tmp, env: r.env });
  await exec("git", ["init", "-q", "-b", "main", r.repo], { cwd: r.tmp, env: r.env });
  for (const [key, value] of [
    ["user.name", "Test"],
    ["user.email", "test@example.org"],
    ["core.hooksPath", HOOKS],
  ] as const)
    await r.git("config", key, value);
  await r.git("remote", "add", "origin", r.remote);
  return r;
}

/** The repo in this folder, and what a test does with it. */
function repoAt(tmp: string): PushRepo {
  const repo = join(tmp, "repo");
  const remote = join(tmp, "remote.git");
  const env: NodeJS.ProcessEnv = {
    PATH: process.env.PATH,
    HOME: tmp,
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_CONFIG_GLOBAL: join(tmp, "gitconfig"),
    GUARD_SHAPES_ONLY: "1",
  };
  const run: PushRepo["run"] = async (args, cwd = repo) => {
    try {
      const { stdout, stderr } = await exec("git", args, { cwd, env });
      return { code: 0, out: stdout + stderr };
    } catch (err) {
      const e = err as { code?: number; stdout?: string; stderr?: string };
      return { code: e.code ?? -1, out: (e.stdout ?? "") + (e.stderr ?? "") };
    }
  };
  const must = async (args: readonly string[], cwd?: string) => {
    const { code, out } = await run(args, cwd);
    if (code !== 0) throw new Error(`git ${args[0]} failed: ${out}`);
    return out.trim();
  };
  const git: PushRepo["git"] = (...args) => must(args);
  return {
    tmp,
    repo,
    remote,
    env,
    run,
    git,
    onRemote: (...args) => must(args, remote),
    async commit(message, files) {
      for (const [path, text] of Object.entries(files)) await writeFile(join(repo, path), text);
      await git("add", "-A");
      await git("commit", "-q", "--no-verify", "-m", message);
      return git("rev-parse", "HEAD");
    },
    push: (...args) => run(["push", "-q", ...args]),
    put: async (...args) => void (await git("push", "-q", "--no-verify", ...args)),
    async goesOn(branch) {
      const who = ["-c", "user.name=T", "-c", "user.email=t@example.org"];
      const theirs = ["commit-tree", `refs/heads/${branch}^{tree}`, "-p", `refs/heads/${branch}`, "-m", "Theirs"];
      await must(["update-ref", `refs/heads/${branch}`, await must([...who, ...theirs], remote)], remote);
    },
    async guard(...args) {
      const allow = join(tmp, "allow.json");
      await writeFile(allow, JSON.stringify({ termHashes: [], files: [], shapeFiles: [] }));
      const paths = { realData: tmp, bankExports: tmp, control: tmp, allow };
      return main([...args, "--shapes-only"], { ...realPorts, git: gitIn(repo, env) }, paths);
    },
    close: () => rm(tmp, { recursive: true, force: true }),
  };
}

// The pre-push check on real git: a release push of commits the remote's main holds isn't read again, and a push that
// carries any commit that main lacks still is. Each test has its own repo and bare remote in a temp folder, and
// core.hooksPath pinned to this checkout's .githooks. Shapes only (GUARD_SHAPES_ONLY), so no list is read: the
// lists on a push are guard-hooks.test.ts's. Synthetic shapes, put together at run time.

import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { builtOnce, emptyRepo, noHooksHere, PASSED, planted as shape, type PushRepo } from "./helpers/push-repo";

/** A commit on the current branch, past the hooks; `planted` puts a bank identifier's shape in its file. */
const commitIn = (r: PushRepo, name: string, planted = false) =>
  r.commit(`Add ${name}`, { [`${name}.txt`]: planted ? shape() : `${name}\n` });

/** A release: main on the remote already holds a commit with a planted shape, and production is behind it. */
const releaseRepo = builtOnce(async () => {
  const r = await emptyRepo();
  const start = await commitIn(r, "start");
  await r.put("origin", "main", "main:production");
  const old = await commitIn(r, "old", true);
  const tip = await commitIn(r, "tip");
  await r.put("origin", "main");
  await r.git("branch", "-q", "production", start);
  return { r, start, old, tip };
});

describe.skipIf(noHooksHere)("pre-push on real git", () => {
  const REFUSED = /a bank identifier's shape/;
  let r: PushRepo;
  let start: string;
  let old: string;
  let tip: string;
  beforeEach(async () => {
    ({ r, start, old, tip } = await releaseRepo());
  }, 60_000);
  afterEach(() => r.close());

  const run = (args: string[], cwd?: string) => r.run(args, cwd);
  const git = (...args: string[]) => r.git(...args);
  const commit = (name: string, planted = false) => commitIn(r, name, planted);
  const short = (sha: string) => `commit ${sha.slice(0, 12)}`;
  const onRemote = async (ref: string) => (await run(["rev-parse", ref], r.remote)).out.trim();
  /** Another clone's push to the remote's main: this repo's refs/remotes/origin/main doesn't hear of it. */
  const elsewhere = async (sha: string) => {
    expect(await run(["update-ref", "refs/heads/main", sha], r.remote)).toMatchObject({ code: 0 });
  };

  describe("passes", () => {
    it("a release: production fast-forwards to the remote's main", async () => {
      await git("switch", "-q", "production");
      await git("merge", "-q", "--ff-only", "main");
      expect(await run(["push", "-q", "origin", "production"])).toEqual(PASSED);
      expect(await onRemote("production")).toBe(tip);
    }, 60_000);

    it("a release behind the remote's main, with this repo's origin/main out of date", async () => {
      // origin/main here is older than the remote's main, whose commit this repo does hold.
      await git("update-ref", "refs/remotes/origin/main", start);
      expect(await run(["push", "-q", "origin", `${old}:refs/heads/production`])).toMatchObject({ code: 0 });
    }, 60_000);

    it("a clean new commit on a branch that merged main, though main holds an old shape", async () => {
      await git("switch", "-q", "-c", "lane", "production");
      await commit("lane");
      await git("push", "-q", "origin", "lane");
      await git("switch", "-q", "main");
      // A merge is read against its first parent, so main comes first here.
      await git("merge", "-q", "--no-ff", "--no-verify", "-m", "Merge lane", "lane");
      expect(await run(["push", "-q", "origin", "main:lane"])).toMatchObject({ code: 0 });
    }, 60_000);
  });

  describe("still refuses, by commit", () => {
    const refuses = async (planted: string, ...push: string[]) => {
      const before = await onRemote("production");
      const result = await run(["push", "-q", ...push]);
      expect(result.code).not.toBe(0);
      expect(result.out).toMatch(REFUSED);
      expect(result.out).toContain(short(planted));
      expect(await onRemote("production")).toBe(before);
      return result.out;
    };

    it("a new commit on top of main, and only that one", async () => {
      const planted = await commit("planted", true);
      const out = await refuses(planted, "origin", "main:production");
      expect(out).not.toContain(short(old));
    }, 60_000);

    it("a merge commit whose second parent is new, naming the new commit and not the merge", async () => {
      await git("switch", "-q", "-c", "side", "main");
      const planted = await commit("planted", true);
      await git("switch", "-q", "main");
      await git("merge", "-q", "--no-ff", "--no-verify", "-m", "Merge side", "side");
      const out = await refuses(planted, "origin", "main:production");
      expect(out).not.toContain(short(await git("rev-parse", "HEAD")));
      expect(out).not.toContain(short(old));
    }, 60_000);

    it("a merge that adds the shape itself, with both parents on main", async () => {
      await git("switch", "-q", "--detach", old);
      await git("merge", "-q", "--no-ff", "--no-verify", "--no-commit", "main");
      const planted = await commit("planted", true);
      expect((await git("rev-list", "--parents", "-1", planted)).split(" ")).toEqual([planted, old, tip]);
      await refuses(planted, "origin", `${planted}:refs/heads/production`);
    }, 60_000);

    it("a branch behind main with a new commit of its own", async () => {
      await git("switch", "-q", "production");
      const planted = await commit("planted", true);
      await refuses(planted, "origin", "production");
    }, 60_000);

    it("a forced push that rewrites the branch", async () => {
      await git("push", "-q", "--no-verify", "origin", "main:production");
      await git("switch", "-q", "production");
      const planted = await commit("planted", true);
      await refuses(planted, "--force", "origin", "production");
    }, 60_000);

    it("a forced push over a commit this repo doesn't have", async () => {
      const other = join(r.tmp, "other");
      expect(await run(["clone", "-q", r.remote, other], r.tmp)).toMatchObject({ code: 0 });
      const theirs = ["-c", "user.name=Test", "-c", "user.email=test@example.org"];
      await run([...theirs, "commit", "-q", "--allow-empty", "-m", "Theirs"], other);
      expect(await run(["push", "-q", "origin", "HEAD:production"], other)).toMatchObject({ code: 0 });
      const before = await onRemote("production");
      await commit("planted", true);
      const push = await run(["push", "-q", "--force", "origin", "main:production"]);
      expect(push.code).not.toBe(0);
      expect(push.out).toMatch(/couldn't run, so git stops/);
      expect(await onRemote("production")).toBe(before);
    }, 60_000);

    it("two branches in one push, when only one of them is on main", async () => {
      await git("switch", "-q", "-c", "lane", "production");
      const planted = await commit("planted", true);
      await refuses(planted, "origin", "main:production", "lane");
    }, 60_000);

    it("a new branch with a new commit, as before", async () => {
      await git("switch", "-q", "-c", "lane", "main");
      const planted = await commit("planted", true);
      await refuses(planted, "origin", "lane");
    }, 60_000);
  });

  describe("when this repo's origin/main is wrong, the remote's own main decides", () => {
    it("refuses a commit origin/main holds here and the remote's main doesn't", async () => {
      // The remote's main was wound back elsewhere.
      await elsewhere(start);
      expect(await git("rev-parse", "refs/remotes/origin/main")).toBe(tip);
      const push = await run(["push", "-q", "origin", "main:production"]);
      expect(push.code).not.toBe(0);
      expect(push.out).toContain(short(old));
    }, 60_000);

    it("checks every commit, as before, when the remote's main isn't in this repo", async () => {
      const tree = (await run(["rev-parse", "main^{tree}"], r.remote)).out.trim();
      const args = ["-c", "user.name=T", "-c", "user.email=t@example.org", "commit-tree", tree, "-p", tip, "-m", "New"];
      await elsewhere((await run(args, r.remote)).out.trim());
      const push = await run(["push", "-q", "origin", "main:production"]);
      expect(push.code).not.toBe(0);
      expect(push.out).toContain(short(old));
      // The way out: fetch, then push again.
      await git("fetch", "-q", "origin");
      expect(await run(["push", "-q", "origin", "main:production"])).toMatchObject({ code: 0 });
    }, 60_000);

    it("isn't fooled by a branch or a tag called origin/main", async () => {
      const planted = await commit("planted", true);
      await git("branch", "-q", "origin/main", planted);
      await git("tag", "origin/main", planted);
      const push = await run(["push", "-q", "origin", "main:production"]);
      expect(push.code).not.toBe(0);
      expect(push.out).toContain(short(planted));
    }, 60_000);
  });

  it("checks every commit on a push to another repo, which has none of origin's main", async () => {
    const other = join(r.tmp, "other.git");
    await git("init", "-q", "--bare", "-b", "main", other);
    await git("push", "-q", "--no-verify", other, `${start}:refs/heads/main`);
    const byUrl = await run(["push", "-q", other, "main"]);
    expect(byUrl.code).not.toBe(0);
    expect(byUrl.out).toContain(short(old));
    // The same when origin itself pushes somewhere other than where its main was read.
    await git("remote", "set-url", "--push", "origin", other);
    const byPushUrl = await run(["push", "-q", "origin", "main"]);
    expect(byPushUrl.code).not.toBe(0);
    expect(byPushUrl.out).toContain(short(old));
  }, 60_000);
});

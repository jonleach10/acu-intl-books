// The pre-push check on real git, through the real hook: what a new branch or a tag carries that GitHub, here a second
// repo in the same temporary folder, doesn't have now. The first five are the probes that found the gaps; more on
// merges is in guard-push-merges.test.ts. Synthetic shapes, put together at run time.

import { chmod, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ASK_LIMIT_MS, UNASKED } from "../scripts/guard/remote";
import { accountShape } from "./guard-plants";
import { named, noHooksHere, PASSED, planted, type PushRepo, refusedFor, repoWithOldShape } from "./helpers/push-repo";

describe.skipIf(noHooksHere)("pre-push, against what the remote has now", () => {
  let r: PushRepo;
  /** main's first commit, clean; `old` is a later one with a shape, on GitHub's main since long ago. */
  let start: string;
  let old: string;

  beforeEach(async () => {
    ({ r, start, old } = await repoWithOldShape());
  }, 60_000);
  afterEach(() => r.close());

  describe("the five probes", () => {
    it("merge-main: a pushed branch that merges main into itself, with nothing new in it, passes", async () => {
      await r.git("switch", "-q", "-c", "lane", start);
      await r.commit("Add lane", { "lane.txt": "lane\n" });
      await r.put("origin", "lane");
      await r.git("merge", "-q", "--no-ff", "--no-verify", "-m", "Merge main", "main");
      expect(await r.push("origin", "lane")).toEqual(PASSED);
    }, 60_000);

    it("wound-back: a new branch or tag carrying a commit the remote's main dropped is refused", async () => {
      await r.onRemote("update-ref", "refs/heads/main", start);
      expect(await r.git("rev-parse", "refs/remotes/origin/main")).toBe(old);
      refusedFor(await r.push("origin", `${old}:refs/heads/again`), named(old));
      refusedFor(await r.push("origin", `${old}:refs/tags/again`), named(old));
    }, 60_000);

    it("named-ref: a new branch is checked though a local tag or branch is called origin/main", async () => {
      const sha = await r.commit("Add planted", { "planted.txt": planted() });
      await r.git("tag", "origin/main", sha);
      refusedFor(await r.push("origin", "main:refs/heads/fresh"), named(sha));
      await r.git("tag", "-d", "origin/main");
      await r.git("branch", "origin/main", sha);
      refusedFor(await r.push("origin", "main:refs/heads/fresh"), named(sha));
    }, 60_000);

    it("tag-message: an annotated tag with a shape in its message is refused, new or moved", async () => {
      await r.git("tag", "-a", "v1", "-m", "Clean", start);
      expect(await r.push("origin", "v1")).toEqual(PASSED);
      await r.git("tag", "-f", "-a", "v1", "-m", planted(), start);
      const place = `tag ${(await r.git("rev-parse", "v1")).slice(0, 12)} message:1`;
      refusedFor(await r.push("--force", "origin", "v1"), place);
      refusedFor(await r.push("origin", "v1:refs/tags/v2"), place);
    }, 60_000);

    it("blob-tag: a tag on a file with a shape is refused, new or moved, and a clean one passes", async () => {
      const blob = async (name: string, text: string) => {
        await writeFile(join(r.tmp, name), text);
        return r.git("hash-object", "-w", join(r.tmp, name));
      };
      const clean = await blob("clean.txt", "nothing here\n");
      const leak = await blob("leak.txt", `first line\n${planted()}`);
      expect(await r.push("origin", `${clean}:refs/tags/blobby`)).toEqual(PASSED);
      refusedFor(await r.push("--force", "origin", `${leak}:refs/tags/blobby`), `file ${leak.slice(0, 12)}:2`);
      refusedFor(await r.push("origin", `${leak}:refs/tags/fresh`), `file ${leak.slice(0, 12)}:2`);
      // Moved off the file and onto a new commit, all of that commit's own is read.
      const sha = await r.commit("Add planted", { "planted.txt": planted() });
      refusedFor(await r.push("--force", "origin", `${sha}:refs/tags/blobby`), named(sha));
    }, 60_000);
  });

  describe("a tag, or a ref on something that isn't a commit", () => {
    it("reads every message of a tag on a tag, and the file one names", async () => {
      await r.git("tag", "-a", "inner", "-m", planted(), start);
      const inner = await r.git("rev-parse", "inner");
      await r.git("tag", "-a", "outer", "-m", "Clean", "inner");
      refusedFor(await r.push("origin", "outer"), `tag ${inner.slice(0, 12)} message:1`);

      await writeFile(join(r.tmp, "leak.txt"), planted());
      const leak = await r.git("hash-object", "-w", join(r.tmp, "leak.txt"));
      await r.git("tag", "-a", "on-file", "-m", "Clean", leak);
      refusedFor(await r.push("origin", "on-file"), `file ${leak.slice(0, 12)}:1`);
    }, 60_000);

    it("reads a new annotated tag's commits as well as its message", async () => {
      const sha = await r.commit("Add planted", { "planted.txt": planted() });
      await r.git("tag", "-a", "v1", "-m", "Clean", sha);
      const push = await r.push("origin", "v1");
      refusedFor(push, named(sha));
      expect(push.out).not.toContain(named(old));
    }, 60_000);

    it("reads a ref that is neither a branch nor a tag: a file, a commit and a note", async () => {
      await writeFile(join(r.tmp, "leak.txt"), planted());
      const leak = await r.git("hash-object", "-w", join(r.tmp, "leak.txt"));
      refusedFor(await r.push("origin", `${leak}:refs/odd/file`), `file ${leak.slice(0, 12)}:1`);

      await r.git("notes", "add", "-m", planted().trim(), start);
      refusedFor(await r.push("origin", "refs/notes/commits"), named(await r.git("rev-parse", "refs/notes/commits")));

      const sha = await r.commit("Add planted", { "planted.txt": planted() });
      refusedFor(await r.push("origin", `${sha}:refs/odd/commit`), named(sha));
    }, 60_000);

    it("refuses a ref on a folder, on a file that isn't plain text, or on a tag git didn't write", async () => {
      const can = /can't read what this ref is on, so nothing passes/;
      const folder = await r.push("origin", `${await r.git("rev-parse", "main^{tree}")}:refs/tags/folder`);
      expect(folder.code).not.toBe(0);
      expect(folder.out).toMatch(can);

      // A NUL alone, and a byte that isn't UTF-8 alone.
      for (const bytes of [Buffer.from("a\0b\n"), Buffer.from("f\xfcr\n", "latin1")]) {
        await writeFile(join(r.tmp, "scan.bin"), bytes);
        const scan = await r.git("hash-object", "-w", join(r.tmp, "scan.bin"));
        const binary = await r.push("origin", `${scan}:refs/tags/scan`);
        expect(binary.code).not.toBe(0);
        expect(binary.out).toMatch(can);
      }

      const odd = `object ${start}\ntype commit\ntag odd\ntagger T <t@example.org> 0 +0000\nnote ${accountShape()}\n\nClean\n`;
      await writeFile(join(r.tmp, "odd.txt"), odd);
      const tag = await r.git("hash-object", "-w", "--literally", "-t", "tag", join(r.tmp, "odd.txt"));
      const strange = await r.push("origin", `${tag}:refs/tags/odd`);
      expect(strange.code).not.toBe(0);
      expect(strange.out).toMatch(can);
      expect(strange.out).not.toContain(accountShape().slice(4));
    }, 60_000);
  });

  /** A branch from main with one clean commit, checked out. */
  const cleanLane = async (name = "lane") => {
    await r.git("switch", "-q", "-c", name, "main");
    await r.commit(`Add ${name}`, { [`${name}.txt`]: `${name}\n` });
  };

  describe("a new branch or tag, less what GitHub's branches hold now", () => {
    it("goes by GitHub's branches, not by this repo's older copy of its main", async () => {
      await cleanLane();
      await r.git("update-ref", "refs/remotes/origin/main", start);
      expect(await r.push("origin", "lane")).toEqual(PASSED);
    }, 60_000);

    it("passes a release's tag on production's own head, though main has moved on unfetched", async () => {
      await r.put("origin", "main:production");
      await r.goesOn("main");
      // As scripts/release/publish.ts makes it and pushes it.
      await r.git("tag", "--no-sign", "v1.0.0", old);
      const push = await r.run(["push", "--no-follow-tags", "origin", "refs/tags/v1.0.0:refs/tags/v1.0.0"]);
      expect(push.code).toBe(0);
      expect(push.out.split("\n").filter((line) => line.includes("real-data guard"))).toEqual([PASSED.out.trim()]);
      expect(await r.onRemote("rev-parse", "refs/tags/v1.0.0")).toBe(old);
    }, 60_000);

    it("passes a clean branch on top of one GitHub has, though main has moved on unfetched", async () => {
      await cleanLane("below");
      await r.put("origin", "below");
      await r.goesOn("main");
      await r.git("switch", "-q", "-c", "above");
      await r.commit("Add above", { "above.txt": "above\n" });
      expect(await r.push("origin", "above")).toEqual(PASSED);
    }, 60_000);

    it("reads what only a branch this repo hasn't fetched holds, and says how to go on", async () => {
      await cleanLane();
      await r.goesOn("main");
      const push = await r.push("origin", "lane");
      refusedFor(push, named(old));
      expect(push.out).toContain("run git fetch origin, then push again");
      expect(push.out).not.toContain(UNASKED);
      await r.git("fetch", "-q", "origin");
      expect(await r.push("origin", "lane")).toEqual(PASSED);
    }, 60_000);

    it("reads a tag's commits when only a tag on GitHub holds them, whatever that tag is called", async () => {
      await r.onRemote("update-ref", "refs/tags/kept", old);
      await r.onRemote("update-ref", "refs/tags/refs/heads/kept", old);
      await r.onRemote("update-ref", "refs/heads/main", start);
      refusedFor(await r.push("origin", `${old}:refs/tags/fresh`), named(old));
      const top = await r.commit("On top", { "top.txt": "top\n" });
      refusedFor(await r.push("origin", `${top}:refs/tags/kept`), named(old));
    }, 60_000);

    it("reads everything on a first push: a clean one passes, a planted one doesn't", async () => {
      await r.onRemote("update-ref", "-d", "refs/heads/main");
      refusedFor(await r.push("origin", "main"), named(old));
      expect(await r.push("origin", `${start}:refs/heads/main`)).toEqual(PASSED);
    }, 60_000);

    describe("a value main has dropped, and an old branch on GitHub still holds", () => {
      beforeEach(async () => {
        await r.put("origin", "main:stale");
        await r.onRemote("update-ref", "refs/heads/main", start);
        await r.git("fetch", "-q", "origin");
      }, 60_000);

      it("isn't refused on a new branch: GitHub has it. A new value on top is", async () => {
        await cleanLane();
        expect(await r.push("origin", "lane")).toEqual(PASSED);
        const sha = await r.commit("Add planted", { "planted.txt": planted() });
        const push = await r.push("origin", "lane:refs/heads/more");
        refusedFor(push, `${named(sha)} planted.txt:1`);
        expect(push.out).not.toContain(named(old));
      }, 60_000);

      it("is refused on a branch GitHub has, which is read against itself and main", async () => {
        await r.git("switch", "-q", "-c", "lane", start);
        await r.commit("Add lane", { "lane.txt": "lane\n" });
        await r.put("origin", "lane");
        await r.git("merge", "-q", "--no-ff", "--no-verify", "-m", "Merge stale", "origin/stale");
        refusedFor(await r.push("origin", "lane"), `${named(old)} old.txt:1`);
      }, 60_000);

      it("is refused by CI, which reads a pull request against main", async () => {
        await cleanLane();
        const ci = await r.guard("range", "origin/main", "HEAD");
        expect(ci.exitCode).toBe(1);
        expect(ci.output).toContain(`${named(old)} old.txt:1`);
      }, 60_000);
    });
  });

  describe("when GitHub can't be asked", () => {
    it("checks all a push to another repo holds", async () => {
      const other = join(r.tmp, "other.git");
      await r.git("init", "-q", "--bare", "-b", "main", other);
      await cleanLane();
      const push = await r.push(other, "lane");
      refusedFor(push, named(old));
      expect(push.out).toContain("doesn't go to the address origin is read from");
    }, 60_000);

    it("checks all a push to origin's own push address holds, and says what to do", async () => {
      await r.git("remote", "set-url", "--push", "origin", `file://${r.remote}`);
      await cleanLane();
      const push = await r.push("origin", "lane");
      refusedFor(push, named(old));
      expect(push.out).toContain("push to origin's own address");
      expect(push.out).not.toContain("git fetch");
      expect(await r.push(r.remote, "lane")).toEqual(PASSED);
    }, 60_000);

    /** origin over a stand-in for ssh that runs git's command here, but does `read` when git asks what refs there are. */
    const overSsh = async (read: string) => {
      const script = join(r.tmp, "ssh");
      await writeFile(script, `#!/bin/sh\ncase "$2" in git-upload-pack*) ${read} ;; esac\nexec sh -c "$2"\n`);
      await chmod(script, 0o755);
      Object.assign(r.env, { GIT_SSH_COMMAND: script, GIT_SSH_VARIANT: "simple" });
      await r.git("remote", "set-url", "origin", `ssh://stand-in${r.remote}`);
    };

    it("checks all it holds and says so", async () => {
      await cleanLane();
      await overSsh("exit 1");
      const push = await r.push("origin", "lane");
      refusedFor(push, named(old));
      expect(push.out).toContain(
        "The remote couldn't say which branches it has, so every commit in this push is checked",
      );
      expect(push.out).toContain(UNASKED);
      expect(push.code).toBe(1);
    }, 60_000);

    it("still lets a clean push through, and refuses a tag's message without blaming the remote", async () => {
      await overSsh("exit 1");
      const clean = await r.push("origin", `${start}:refs/heads/fresh`);
      expect(clean.code).toBe(0);
      expect(clean.out).not.toContain(UNASKED);
      await r.git("tag", "-a", "v1", "-m", planted(), start);
      const tag = await r.push("origin", "v1");
      refusedFor(tag, "message:1");
      expect(tag.out).not.toContain(UNASKED);
    }, 60_000);

    it("a refusal made with GitHub's answer says nothing of the remote", async () => {
      await r.commit("Add planted", { "planted.txt": planted() });
      const push = await r.push("origin", "main:fresh");
      refusedFor(push);
      expect(push.out).not.toMatch(/git fetch|couldn't/);
    }, 60_000);

    it("waits for GitHub up to the limit, once, then checks all it holds and says so", async () => {
      await cleanLane();
      await overSsh("exec sleep 25");
      const from = Date.now();
      const push = await r.push("origin", "lane", "lane:refs/tags/fresh", "lane:main");
      const took = Date.now() - from;
      refusedFor(push, named(old));
      expect(push.out).toContain("The remote didn't say which branches it has within 10 seconds, so every commit");
      expect(push.out).toContain(UNASKED);
      expect(took).toBeGreaterThanOrEqual(ASK_LIMIT_MS);
      expect(took).toBeLessThan(ASK_LIMIT_MS + 9_000);
    }, 60_000);
  });

  describe("says nothing that isn't so", () => {
    it("on an update of a branch that shares no history with main", async () => {
      await r.git("switch", "-q", "--orphan", "pages");
      await r.commit("Pages", { "pages.txt": "one\n" });
      expect(await r.push("origin", "pages")).toEqual(PASSED);
      await r.commit("Pages two", { "pages.txt": "two\n" });
      expect(await r.push("origin", "pages")).toEqual(PASSED);
      await r.commit("Pages three", { "pages.txt": planted() });
      const push = await r.push("origin", "pages");
      refusedFor(push, "pages.txt:1");
      expect(push.out).not.toContain("git fetch");
    }, 60_000);

    it("when git itself fails: its own reason, with none of its advice on grafts", async () => {
      await cleanLane();
      await r.put("origin", "lane");
      await r.goesOn("lane");
      await r.commit("More", { "more.txt": "more\n" });
      const push = await r.push("--force", "origin", "lane");
      expect(push.code).not.toBe(0);
      expect(push.out).toContain("couldn't run, so git stops");
      expect(push.out).not.toMatch(/graft/i);
    }, 60_000);
  });

  describe("reads each commit as a push sends it", () => {
    it("though git replace shows a clean one in its place", async () => {
      const sha = await r.commit("Add planted", { "planted.txt": planted() });
      await r.git("switch", "-q", "--detach", old);
      await r.git("replace", sha, await r.commit("Add nothing", { "clean.txt": "clean\n" }));
      refusedFor(await r.push("origin", `${sha}:refs/heads/fresh`), named(sha));
    }, 60_000);

    it("though a graft makes GitHub's main look as if it held the new commit", async () => {
      const sha = await r.commit("Add planted", { "planted.txt": planted() });
      await writeFile(join(r.repo, ".git/info/grafts"), `${old} ${start} ${sha}\n${sha}\n`);
      refusedFor(await r.push("origin", `${sha}:refs/heads/fresh`), named(sha));
    }, 60_000);
  });

  it("npm run guard's range names origin/main in full, so no branch or tag can stand in for it", async () => {
    const sha = await r.commit("Add planted", { "planted.txt": planted() });
    await r.git("branch", "origin/main", sha);
    await r.git("tag", "origin/main", sha);
    const result = await r.guard("range", "origin/main", "HEAD");
    expect(result.exitCode).toBe(1);
    expect(result.output).toContain(named(sha));
    expect(result.output).not.toContain(named(old));
  }, 60_000);
});

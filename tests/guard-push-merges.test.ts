// The pre-push check on real git, through the real hook: a merge is read for what none of its parents holds, and each
// parent GitHub lacks is read itself. GitHub here is a second repo in the same temporary folder. Synthetic shapes, put
// together at run time.

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { accountShape } from "./guard-plants";
import { named, noHooksHere, PASSED, planted, type PushRepo, refusedFor, repoWithOldShape } from "./helpers/push-repo";

describe.skipIf(noHooksHere)("pre-push, on a push that holds a merge", () => {
  let r: PushRepo;
  let start: string;
  let old: string;

  beforeEach(async () => {
    ({ r, start, old } = await repoWithOldShape());
  }, 60_000);
  afterEach(() => r.close());

  /** A lane from `start`, pushed clean, and checked out. */
  const pushedLane = async (name = "lane") => {
    await r.git("switch", "-q", "-c", name, start);
    await r.commit(`Add ${name}`, { [`${name}.txt`]: `${name}\n` });
    await r.put("origin", name);
  };
  const merge = (...args: string[]) => r.git("merge", "-q", "--no-ff", "--no-verify", ...args);
  const head = () => r.git("rev-parse", "HEAD");

  /** main and the lane each change the same line, so a merge of the two stops for a person to settle it. */
  const conflict = async () => {
    await r.git("switch", "-q", "main");
    await r.commit("Main's side", { "start.txt": "main's\n" });
    await r.put("origin", "main");
    await r.git("switch", "-q", "-c", "lane", start);
    await r.commit("Lane's side", { "start.txt": "lane's\n" });
    await r.put("origin", "lane");
    expect((await r.run(["merge", "-q", "--no-verify", "main"])).code).not.toBe(0);
  };

  describe("refuses what the merge itself adds", () => {
    it("a shape written while settling a conflict, naming only the merge's line", async () => {
      await conflict();
      const sha = await r.commit("Merge main", { "start.txt": `lane's\n${planted()}main's\n` });
      expect((await r.git("rev-list", "--parents", "-1", sha)).split(" ")).toHaveLength(3);
      const push = await r.push("origin", "lane");
      refusedFor(push, `${named(sha)} start.txt:2`);
      expect(push.out).toContain("1 found");
    }, 60_000);

    it("a shape in a merge that took neither side, though an older commit on GitHub holds it", async () => {
      // main takes the shape out again, so GitHub's history holds it and neither parent does.
      await r.git("switch", "-q", "main");
      await r.commit("Take old out", { "old.txt": "gone\n" });
      await r.put("origin", "main");
      await pushedLane();
      await merge("--no-commit", "main");
      const sha = await r.commit("Merge main", { "old.txt": planted() });
      refusedFor(await r.push("origin", "lane"), `${named(sha)} old.txt:1`);
    }, 60_000);

    it("main's old shape, when the merge puts it in another file", async () => {
      await pushedLane();
      await merge("--no-commit", "main");
      const sha = await r.commit("Merge main", { "copied.txt": planted() });
      const push = await r.push("origin", "lane");
      refusedFor(push, `${named(sha)} copied.txt:1`);
      expect(push.out).not.toContain("old.txt");
    }, 60_000);

    it("a scan file, or a file named with a shape, which has no line to go by", async () => {
      await pushedLane();
      await merge("--no-commit", "main");
      const scan = await r.commit("Merge main", { "receipt.pdf": "%PDF-1.4\n" });
      const push = await r.push("origin", "lane");
      expect(push.code).toBe(1);
      expect(push.out).toContain(`${named(scan)} receipt.pdf: a scan or table file`);
      expect(push.out).toContain("1 found");

      await r.git("reset", "-q", "--hard", "HEAD~1");
      await merge("--no-commit", "main");
      const sha = await r.commit("Merge main", { [`x-${accountShape()}.txt`]: "clean\n" });
      const byName = await r.push("origin", "lane");
      expect(byName.code).toBe(1);
      expect(byName.out).toMatch(new RegExp(`${named(sha)} x-\\S+\\.txt: a bank identifier's shape`));
      expect(byName.out).toContain("1 found");
    }, 60_000);

    it("a shape in the merge's own message", async () => {
      await pushedLane();
      await merge("-m", planted().trim(), "main");
      refusedFor(await r.push("origin", "lane"), `${named(await head())} message:1`);
    }, 60_000);

    it("a shape of its own in a merge of three; a clean one passes", async () => {
      await pushedLane("third");
      await pushedLane();
      await merge("-m", "Merge main and third", "main", "third");
      expect((await r.git("rev-list", "--parents", "-1", "HEAD")).split(" ")).toHaveLength(4);
      expect(await r.push("origin", "lane")).toEqual(PASSED);
      await r.git("reset", "-q", "--hard", "HEAD~1");
      await merge("--no-commit", "main", "third");
      const sha = await r.commit("Merge main and third", { "own.txt": planted() });
      expect((await r.git("rev-list", "--parents", "-1", sha)).split(" ")).toHaveLength(4);
      const push = await r.push("--force", "origin", "lane");
      refusedFor(push, `${named(sha)} own.txt:1`);
      expect(push.out).not.toContain("old.txt");
    }, 60_000);

    it("a line though git's settings print unchanged lines between the changed ones", async () => {
      const lines = Array.from({ length: 9 }, (_, i) => `line ${i}`);
      await r.git("switch", "-q", "main");
      await r.commit("Main's lines", { "long.txt": `${lines.join("\n")}\n` });
      await r.put("origin", "main");
      await pushedLane();
      await merge("--no-commit", "main");
      const settled = [...lines];
      settled[1] = "settled";
      settled[4] = planted().trim();
      const sha = await r.commit("Merge main", { "long.txt": `${settled.join("\n")}\n` });
      r.env.GIT_DIFF_OPTS = "--unified=3";
      refusedFor(await r.push("origin", "lane"), `${named(sha)} long.txt:5`);
      delete r.env.GIT_DIFF_OPTS;
      await r.git("config", "diff.interHunkContext", "10");
      refusedFor(await r.push("origin", "lane"), `${named(sha)} long.txt:5`);
    }, 60_000);

    it("a line after blank ones, though git's settings print an unchanged blank line with nothing in it", async () => {
      const lines = ["line 0", "", "", "", "line 4", "", "line 6"];
      await r.git("switch", "-q", "main");
      await r.commit("Main's lines", { "long.txt": `${lines.join("\n")}\n` });
      await r.put("origin", "main");
      await pushedLane();
      await merge("--no-commit", "main");
      const settled = [...lines];
      settled[0] = "settled";
      settled[4] = planted().trim();
      const sha = await r.commit("Merge main", { "long.txt": `${settled.join("\n")}\n` });
      await r.git("config", "diff.interHunkContext", "10");
      await r.git("config", "diff.suppressBlankEmpty", "true");
      refusedFor(await r.push("origin", "lane"), `${named(sha)} long.txt:5`);
    }, 60_000);
  });

  it("passes when a conflict is settled with nothing planted", async () => {
    await conflict();
    await r.commit("Merge main", { "start.txt": "both\n" });
    expect(await r.push("origin", "lane")).toEqual(PASSED);
  }, 60_000);

  describe("reads a parent GitHub lacks itself, and names it, not the merge", () => {
    it("one of three, new and planted", async () => {
      await r.git("switch", "-q", "-c", "fresh", start);
      const fresh = await r.commit("Add fresh", { "fresh.txt": planted() });
      await pushedLane();
      await merge("-m", "Merge main and fresh", "main", "fresh");
      const push = await r.push("origin", "lane");
      refusedFor(push, `${named(fresh)} fresh.txt:1`);
      expect(push.out).toContain("1 found");
    }, 60_000);

    it("whichever side comes first, and though the merge took nothing from it", async () => {
      await r.git("switch", "-q", "-c", "side", start);
      const side = await r.commit("Side", { "side.txt": planted() });
      await r.git("switch", "-q", "-c", "lane", "main");
      await merge("-m", "Merge side", "side");
      refusedFor(await r.push("origin", "lane"), `${named(side)} side.txt:1`);
      await r.git("switch", "-q", "-C", "lane", "main");
      await merge("-s", "ours", "-m", "Merge side", "side");
      refusedFor(await r.push("origin", "lane"), `${named(side)} side.txt:1`);
    }, 60_000);

    it("a merge inside the merge, whose own shape the outer one took out", async () => {
      await pushedLane();
      await r.git("switch", "-q", "-c", "inner");
      await merge("--no-commit", "main");
      const inner = await r.commit("Inner merge", { "old.txt": `${planted()}more ${accountShape()}\n` });
      await r.git("switch", "-q", "lane");
      await merge("--no-commit", "inner");
      await r.commit("Outer merge", { "old.txt": planted() });
      const push = await r.push("origin", "lane");
      refusedFor(push, `${named(inner)} old.txt:2`);
      expect(push.out).toContain("1 found");
    }, 60_000);

    it("main's old commit, once GitHub's main has dropped it", async () => {
      await pushedLane();
      await merge("-m", "Merge main", "main");
      await r.onRemote("update-ref", "refs/heads/main", start);
      refusedFor(await r.push("origin", "lane"), `${named(old)} old.txt:1`);
    }, 60_000);
  });

  describe("of the branch below in a stack, which merged main itself", () => {
    beforeEach(async () => {
      await pushedLane("below");
      await r.git("switch", "-q", "-c", "above");
      await r.commit("Add above", { "above.txt": "above\n" });
      await r.put("origin", "above");
      await r.git("switch", "-q", "below");
      await merge("-m", "Merge main", "main");
      await r.git("switch", "-q", "above");
      await merge("-m", "Merge below", "below");
    }, 60_000);

    it("passes, whether or not that branch is on GitHub yet", async () => {
      expect(await r.push("origin", "above")).toEqual(PASSED);
      expect(await r.push("origin", "below")).toEqual(PASSED);
    }, 60_000);

    it("passes when GitHub's branch has gone on past the commit merged, fetched or not", async () => {
      await r.put("origin", "below");
      await r.goesOn("below");
      expect(await r.push("origin", "above")).toEqual(PASSED);
    }, 60_000);

    it("passes in CI, which asks no remote", async () => {
      expect(await r.guard("range", "origin/main", "HEAD")).toMatchObject({ exitCode: 0 });
    }, 60_000);

    it("is refused once GitHub's main has dropped what it took, by its commit there", async () => {
      await r.onRemote("update-ref", "refs/heads/main", start);
      // A branch whose newest commit isn't here holds nothing this repo can count on.
      await r.onRemote("update-ref", "refs/heads/theirs", start);
      await r.goesOn("theirs");
      for (const dst of ["above", "fresh"]) {
        const push = await r.push("origin", `above:refs/heads/${dst}`);
        refusedFor(push, `${named(old)} old.txt:1`);
        expect(push.out).toContain("1 found");
      }
    }, 60_000);
  });

  it("in CI: a branch that merged main passes, and a shape written in a merge is refused, also in GitHub's own", async () => {
    await pushedLane();
    await merge("-m", "Merge main", "main");
    expect(await r.guard("range", "origin/main", "HEAD")).toMatchObject({ exitCode: 0 });
    await r.git("reset", "-q", "--hard", "HEAD~1");
    await merge("--no-commit", "main");
    const sha = await r.commit("Merge main", { "own.txt": planted() });
    // As GitHub checks a pull request out: main first, its head second.
    await r.git("switch", "-q", "--detach", "main");
    await merge("-m", "Merge the pull request", sha);
    const ci = await r.guard("range", "origin/main", "HEAD");
    expect(ci.exitCode).toBe(1);
    expect(ci.output).toContain(`${named(sha)} own.txt:1`);
    expect(ci.output).toContain("1 found");
  }, 60_000);
});

import { describe, expect, it } from "vitest";
import { shotStamp } from "../src/sandbox/shots/stamp";

// A shot folder is named for the commit it shows (docs/sandbox.md, Stage 2): the short hash, and -dirty when the
// worktree has changes git hasn't committed, so a shot is never taken for a commit it doesn't show.
describe("shotStamp", () => {
  it("is the short hash for a clean worktree", () => {
    expect(shotStamp("6c68fb3\n", "")).toBe("6c68fb3");
  });

  it("adds -dirty when git status shows any change, tracked or not", () => {
    expect(shotStamp("6c68fb3", " M src/app/web/App.tsx\n")).toBe("6c68fb3-dirty");
    expect(shotStamp("6c68fb3", "?? probes/look.ts\n")).toBe("6c68fb3-dirty");
  });

  it.each(["", "not a hash", "6c68fb3/../..", "6C68FB3"])("refuses %j as a commit hash", (head) => {
    expect(() => shotStamp(head, "")).toThrow(/commit/);
  });
});

import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { parseShotsArgs, pickScenes } from "../src/sandbox/shots/args";
import { SCENES } from "../src/sandbox/shots/scenes";

describe("parseShotsArgs", () => {
  it("takes sandbox:run's seed and output folder, and every scene unless one is named", () => {
    expect(parseShotsArgs([], "/repo", "/here")).toEqual({
      seed: 1,
      out: join("/repo", "sandbox-output"),
      scene: null,
    });
    expect(parseShotsArgs(["--seed", "4", "--out", "o", "--scene", "run"], "/repo", "/here")).toEqual({
      seed: 4,
      out: resolve("/here", "o"),
      scene: "run",
    });
  });

  it("refuses a seed sandbox:run would refuse", () => {
    expect(() => parseShotsArgs(["--seed", "x"], "/repo", "/here")).toThrow(/--seed/);
  });
});

describe("pickScenes", () => {
  it("is every scene, or the one named", () => {
    expect(pickScenes(SCENES, null)).toEqual(SCENES);
    expect(pickScenes(SCENES, "run").map((s) => s.name)).toEqual(["run"]);
  });

  it("refuses a scene there isn't, and names the ones there are", () => {
    expect(() => pickScenes(SCENES, "no-such-scene")).toThrow(/No scene "no-such-scene"\. The scenes are: months, /);
  });
});

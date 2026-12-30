import { lstatSync, mkdirSync, mkdtempSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  findForbidden,
  guardRepoRoot,
  type GuardFs,
  type RootEntry,
  SandboxRefusedError,
} from "../src/sandbox/forbidden-files";

const file = (path: string): RootEntry => ({ path, kind: "file" });

describe("findForbidden", () => {
  it("refuses a config.json at the repo root", () => {
    expect(findForbidden([file("README.md"), file("config.json")])).toEqual(["config.json"]);
  });

  const FORBIDDEN = [
    "config.json",
    "config/vendor-aliases.json",
    ".secrets",
    ".profiles",
    "downloads",
    "fixtures-private",
    "problem-reports",
    ".env",
    ".env.local",
    ".envrc",
  ];
  const KINDS = ["file", "directory", "symlink", "other"] as const;

  describe.each(FORBIDDEN)("%s", (path) => {
    it.each(KINDS)("refuses it as a %s", (kind) => {
      expect(findForbidden([file("package.json"), { path, kind }])).toEqual([path]);
    });
  });

  it.each([
    "config.example.json",
    "config",
    "config/vendor-aliases.example.json",
    "config/vendor-aliases.json.bak",
    "downloads-notes.md",
    "my-downloads",
    "secrets",
    "profiles",
    "fixtures",
    "fixtures-private-notes.md",
    "problem-report",
    "problem-reports-notes.md",
    "src/shared/problem-report",
    "env",
    "src/env.ts",
    "src/.env",
    "docs/config.json",
    "tests/downloads",
    "tests/.secrets",
  ])("lets the look-alike %s pass", (path) => {
    expect(findForbidden([{ path, kind: "file" }])).toEqual([]);
    expect(findForbidden([{ path, kind: "directory" }])).toEqual([]);
  });

  it("names every forbidden path it finds, sorted, and nothing else", () => {
    const entries: RootEntry[] = [
      file("README.md"),
      { path: "downloads", kind: "symlink" },
      file("config.json"),
      { path: ".secrets", kind: "directory" },
      file("config.example.json"),
    ];
    expect(findForbidden(entries)).toEqual([".secrets", "config.json", "downloads"]);
  });

  it("refuses a forbidden folder written with a trailing slash or a leading ./", () => {
    expect(findForbidden([{ path: "downloads/", kind: "directory" }])).toEqual(["downloads"]);
    expect(findForbidden([{ path: "./config.json", kind: "file" }])).toEqual(["config.json"]);
  });

  it("refuses a name that differs only in case, as macOS treats it as the same file", () => {
    expect(findForbidden([file("Config.json"), { path: ".ENV", kind: "file" }])).toEqual([".ENV", "Config.json"]);
    expect(findForbidden([file("CONFIG/Vendor-Aliases.json")])).toEqual(["CONFIG/Vendor-Aliases.json"]);
  });

  it("refuses a config folder that is a link, since the alias file behind it would be real", () => {
    expect(findForbidden([{ path: "config", kind: "symlink" }])).toEqual(["config"]);
  });
});

// A made-up repo root in a temp folder. Never the real checkout, whose links may be real data.
describe("guardRepoRoot", () => {
  let root: string;
  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "sandbox-guard-"));
    mkdirSync(join(root, "config"));
    writeFileSync(join(root, "config", "vendor-aliases.example.json"), "{}");
    writeFileSync(join(root, "config.example.json"), "{}");
    writeFileSync(join(root, "package.json"), "{}");
  });
  afterEach(() => rmSync(root, { recursive: true, force: true }));

  const refusal = (): SandboxRefusedError => {
    try {
      guardRepoRoot(root);
    } catch (e) {
      if (e instanceof SandboxRefusedError) return e;
      throw e;
    }
    throw new Error("expected a refusal");
  };

  it("refuses a broken link, naming it", () => {
    symlinkSync(join(root, "no-such-folder"), join(root, "downloads"));
    expect(() => guardRepoRoot(root)).toThrow(/downloads/);
  });

  it("lets a clean root with look-alike names pass", () => {
    writeFileSync(join(root, "downloads-notes.md"), "notes");
    mkdirSync(join(root, "src"));
    writeFileSync(join(root, "src", "env.ts"), "export {};");
    expect(() => guardRepoRoot(root)).not.toThrow();
  });

  type Make = (path: string) => void;
  const asFile: Make = (p) => writeFileSync(p, "made-up");
  const asFolder: Make = (p) => mkdirSync(p);
  const asLink: Make = (p) => {
    writeFileSync(join(root, "elsewhere"), "made-up");
    symlinkSync(join(root, "elsewhere"), p);
  };
  const asBrokenLink: Make = (p) => symlinkSync(join(root, "missing-target"), p);
  const FORMS: [string, Make][] = [
    ["a file", asFile],
    ["a folder", asFolder],
    ["a link", asLink],
    ["a broken link", asBrokenLink],
  ];
  const ON_DISK = [
    "config.json",
    "config/vendor-aliases.json",
    ".secrets",
    ".profiles",
    "downloads",
    "fixtures-private",
    "problem-reports",
    ".env",
    ".env.local",
  ];

  describe.each(ON_DISK)("%s", (path) => {
    it.each(FORMS)("refuses it as %s", (_form, make) => {
      make(join(root, path));
      expect(refusal().paths).toEqual([path]);
    });
  });

  it("refuses a config folder that is a link, and doesn't look through it", () => {
    rmSync(join(root, "config"), { recursive: true });
    const real = join(root, "real-config");
    mkdirSync(real);
    writeFileSync(join(real, "vendor-aliases.json"), "{}");
    symlinkSync(real, join(root, "config"));
    expect(refusal().paths).toEqual(["config"]);
  });

  it("names the paths only, never what they hold", () => {
    writeFileSync(join(root, "config.json"), "MADE-UP-MARKER-VALUE");
    writeFileSync(join(root, ".env"), "MADE-UP-MARKER-VALUE");
    const error = refusal();
    expect(error.paths).toEqual([".env", "config.json"]);
    expect(error.message).toContain(".env, config.json");
    expect(error.message).not.toContain("MADE-UP-MARKER-VALUE");
  });

  it("lists only the root and a real config folder, so it never opens a forbidden folder", () => {
    mkdirSync(join(root, ".secrets"));
    mkdirSync(join(root, "downloads"));
    const listed: string[] = [];
    const fs: GuardFs = {
      readdir: (p) => {
        listed.push(p);
        return readdirSync(p);
      },
      lstat: (p) => lstatSync(p),
    };
    expect(() => guardRepoRoot(root, fs)).toThrow(SandboxRefusedError);
    expect(listed).toEqual([root, join(root, "config")]);
  });
});

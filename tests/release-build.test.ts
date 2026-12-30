// buildRelease on a made-up repo in a temp folder: which commit it builds, what a published build adds to a dry run's,
// and that nothing is written when the check refuses. git, npm and vite are stand-ins that write made-up files; only
// tar is real, inside the temp folder. CI's dry run builds the real thing.

import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { TermIndex } from "../scripts/guard/lists";
import { type BuildOptions, buildRelease, type BuildShell } from "../scripts/release/archive";

const SHA = "a1".repeat(20);
const CLIENT = '{"installed":{"client_id":"made-up.apps.googleusercontent.com","client_secret":"made-up-secret"}}\n';
const LISTS = new TermIndex([["canary person", "payee"]]);

let tmp: string;
let out: string;
let lines: string[];
let calls: string[];
/** The made-up repo's files, and what the made-up build of the server writes. */
let repo: Record<string, string>;
let server: string;
/** The commit's install.sh, when git exports another. */
let committed: string | null;

beforeEach(() => {
  committed = null;
  tmp = mkdtempSync(join(tmpdir(), "release-build-"));
  out = join(tmp, "out");
  lines = [];
  calls = [];
  server = "export const x = 1;\n";
  repo = {
    "package.json": '{"name":"acu-intl-books","version":"0.3.0"}',
    "package-lock.json": "{}",
    "CHANGES.md": "# What was fixed\n\n## 0.3.0\n\n- A made-up fix.\n",
    "release/node-version": "26.1.0\n",
    ".nvmrc": "26\n",
    "launcher/install.sh": "#!/bin/bash\necho made-up install\n",
  };
});
afterEach(() => rmSync(tmp, { recursive: true, force: true }));

function write(root: string, files: Record<string, string>): void {
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }
}

const filesUnder = (dir: string): string[] => readdirSync(dir, { recursive: true }).map(String);

const shell: BuildShell = {
  read(command, args) {
    calls.push([command, ...args].join(" "));
    return args[0] === "cat-file" ? (committed ?? repo["launcher/install.sh"]!) : `${SHA}\n`;
  },
  run(command, args, cwd) {
    if (command === "tar") {
      execFileSync("tar", args, { cwd, stdio: "ignore", env: { PATH: process.env.PATH, COPYFILE_DISABLE: "1" } });
      return;
    }
    calls.push([command, ...args.filter((a) => !a.startsWith("/"))].join(" "));
    // No command but tar runs while the client is there to be read, or printed.
    expect(filesUnder(cwd).filter((f) => f.endsWith("oauth-client.json"))).toEqual([]);
    if (command === "git") {
      const exported = join(tmp, "exported");
      write(exported, repo);
      execFileSync("tar", ["-cf", args[args.indexOf("-o") + 1]!, "-C", exported, "."], { stdio: "ignore" });
    } else if (command === "npx") write(cwd, { "dist/app/index.html": "<!doctype html>" });
    else if (args.includes("app:build-server")) write(cwd, { "dist/server/index.js": server });
  },
};

const build = (opts: Partial<BuildOptions> = {}) =>
  buildRelease({ root: tmp, commit: "HEAD", out, log: (line) => lines.push(line), ...opts }, shell);
const publish = { oauthClient: CLIENT, lists: LISTS };

/** A file of the packed archive, as text. */
const packed = (archive: string, path: string): string =>
  execFileSync("tar", ["-xzOf", archive, `acu-intl-books-0.3.0/${path}`], { encoding: "utf8" });
const packedNames = (archive: string): string[] =>
  execFileSync("tar", ["-tzf", archive], { encoding: "utf8" }).split("\n");

describe("which commit is built", () => {
  it("asks git once for the commit the ref names, and exports that commit, not the ref", () => {
    const built = build({ commit: "refs/tags/v0.3.0" });

    expect(calls[0]).toBe("git rev-parse --verify refs/tags/v0.3.0^{commit}");
    expect(calls[1]).toBe(`git archive --format=tar -o ${SHA}`);
    expect(calls.filter((c) => c.startsWith("git"))).toHaveLength(2);
    expect(built.commit).toBe(SHA);
  });

  it("refuses a ref git would read as an option, before any command", () => {
    expect(() => build({ commit: "--output=x" })).toThrow(/commit/);
    expect(calls).toEqual([]);
  });

  it("names HEAD in a dry run's first line, as before", () => {
    build();

    expect(lines[0]).toBe("1/6 Exporting HEAD with git archive");
  });
});

describe("a dry run", () => {
  it("writes the archive and release.json, with no client and no install.sh beside them", () => {
    const built = build();

    expect(readdirSync(out).sort()).toEqual(["acu-intl-books-0.3.0.tar.gz", "release.json"]);
    expect(packedNames(built.archive).filter((n) => n.includes("oauth-client"))).toEqual([]);
    expect(built.installScript).toBeNull();
  });
});

describe("a published release", () => {
  it("holds the client, and gives the commit's own install.sh and the archive's checksum beside it", () => {
    const built = build({ publish });

    expect(readdirSync(out).sort()).toEqual(["acu-intl-books-0.3.0.tar.gz", "install.sh", "release.json"]);
    expect(packed(built.archive, "oauth-client.json")).toBe(CLIENT);
    expect(readFileSync(built.installScript!, "utf8")).toBe(repo["launcher/install.sh"]);
    const sha256 = createHash("sha256").update(readFileSync(built.archive)).digest("hex");
    expect(JSON.parse(readFileSync(built.releaseJson, "utf8"))).toMatchObject({ version: "0.3.0", sha256 });
    expect(built).toMatchObject({ version: "0.3.0", commit: SHA, sha256, notes: ["A made-up fix."] });
    expect(lines.join("\n")).not.toMatch(/made-up-secret|googleusercontent/);
  });

  it.each([
    ["the bundled server", () => (server = 'const who = "Canary Person";')],
    ["the install script", () => (repo["launcher/install.sh"] = "# Canary Person")],
    ["the notes", () => (repo["CHANGES.md"] = "## 0.3.0\n\n- Fixed for Canary Person.\n")],
    ["package.json", () => (repo["package.json"] = '{"version":"0.3.0","author":"Canary Person"}')],
  ])("is refused before packing when %s holds a listed value, which a dry run can't know", (_where, plant) => {
    plant();

    let message = "";
    try {
      build({ publish });
    } catch (err) {
      message = (err as Error).message;
    }

    expect(message).toMatch(/The release check refused/);
    expect(message).not.toMatch(/canary/i);
    expect(existsSync(out)).toBe(false);
    expect(() => build()).not.toThrow();
  });

  it("is refused before the long steps when git exports another install.sh than the commit's", () => {
    committed = repo["launcher/install.sh"]!;
    repo["launcher/install.sh"] = committed.replaceAll("\n", "\r\n");

    expect(() => build({ publish })).toThrow(/another launcher\/install\.sh than the commit's/);
    expect(calls).toContain(`git cat-file blob ${SHA}:launcher/install.sh`);
    expect(calls.some((c) => c.startsWith("npm"))).toBe(false);
    expect(existsSync(out)).toBe(false);
  });

  it("is refused without an install.sh", () => {
    delete repo["launcher/install.sh"];

    expect(() => build({ publish })).toThrow(/install\.sh/);
    expect(existsSync(out)).toBe(false);
  });

  it("is refused when the commit's launcher is a rehearsal's, or holds its file", () => {
    const launcher = repo["launcher/install.sh"]!;
    repo["launcher/install.sh"] = `${launcher}# ACU Intl Books Rehearsal\n`;
    expect(() => build({ publish })).toThrow(/launcher\/install\.sh: a rehearsal's launcher/);

    repo["launcher/install.sh"] = launcher;
    repo["launcher/rehearsal.json"] = "{}";
    expect(() => build({ publish })).toThrow(/launcher\/rehearsal\.json: a rehearsal's file/);
    expect(existsSync(out)).toBe(false);
  });

  it("holds nothing of a rehearsal.json at the repo's top, which no build takes in", () => {
    repo["rehearsal.json"] = "{}";

    expect(packedNames(build({ publish }).archive).filter((n) => /rehearsal/i.test(n))).toEqual([]);
  });
});

describe("a rehearsal", () => {
  const LAUNCHER = join(import.meta.dirname, "..", "launcher");
  const FOLDER = "Made-up demo folder";
  const rehearsal = { oauthClient: CLIENT, myDriveFolderName: FOLDER, as: null, lists: null };
  beforeEach(() => {
    for (const name of readdirSync(LAUNCHER)) repo[`launcher/${name}`] = readFileSync(join(LAUNCHER, name), "utf8");
    repo["package-lock.json"] = '{"version":"0.3.0","packages":{"":{"version":"0.3.0"},"x":{"version":"1.0.0"}}}';
  });

  it("holds the client and rehearsal.json, in a folder named for its version, under its own archive name", () => {
    const built = build({ rehearsal });

    expect(readdirSync(out)).toEqual(["0.3.0"]);
    expect(readdirSync(join(out, "0.3.0")).sort()).toEqual([
      "acu-intl-books-rehearsal-0.3.0.tar.gz",
      "install.sh",
      "release.json",
    ]);
    expect(packed(built.archive, "oauth-client.json")).toBe(CLIENT);
    expect(JSON.parse(packed(built.archive, "rehearsal.json"))).toEqual({ v: 1, myDriveFolderName: FOLDER });
    expect(readFileSync(built.installScript!, "utf8")).toBe(packed(built.archive, "launcher/install.sh"));
    for (const name of readdirSync(LAUNCHER))
      expect(packed(built.archive, `launcher/${name}`), name).not.toMatch(/ACU Int'?l Books(?! Rehearsal)/);
  });

  it("--as gives it another version everywhere the app and the scripts read one, with a made-up note", () => {
    let seenByTheBuild = "";
    const spying: BuildShell = {
      ...shell,
      run: (command, args, cwd, env) => {
        if (args.includes("app:build-server")) seenByTheBuild = readFileSync(join(cwd, "package.json"), "utf8");
        shell.run(command, args, cwd, env);
      },
    };
    const built = buildRelease(
      { root: tmp, commit: "HEAD", out, log: () => {}, rehearsal: { ...rehearsal, as: "0.3.1" } },
      spying,
    );
    const inside = (path: string): string =>
      execFileSync("tar", ["-xzOf", built.archive, `acu-intl-books-0.3.1/${path}`], { encoding: "utf8" });

    expect(built.version).toBe("0.3.1");
    // The server's own version is package.json's, when it is built.
    expect(JSON.parse(seenByTheBuild)).toMatchObject({ version: "0.3.1" });
    expect(JSON.parse(inside("package.json"))).toMatchObject({ version: "0.3.1" });
    expect(JSON.parse(inside("package-lock.json"))).toEqual({
      version: "0.3.1",
      packages: { "": { version: "0.3.1" }, x: { version: "1.0.0" } },
    });
    expect(JSON.parse(inside("release.json"))).toMatchObject({ version: "0.3.1", notes: built.notes });
    const { entries } = JSON.parse(inside("changes.json")) as { entries: { version: string; notes: string[] }[] };
    expect(entries.map((e) => e.version)).toEqual(["0.3.1", "0.3.0"]);
    expect(entries[0]!.notes).toEqual(["A made-up change, to rehearse the update to 0.3.1."]);
  });

  it("--as an older version keeps the notes newest first", () => {
    const built = build({ rehearsal: { ...rehearsal, as: "0.2.9" } });
    const text = execFileSync("tar", ["-xzOf", built.archive, "acu-intl-books-0.2.9/changes.json"], {
      encoding: "utf8",
    });

    expect((JSON.parse(text) as { entries: { version: string }[] }).entries.map((e) => e.version)).toEqual([
      "0.3.0",
      "0.2.9",
    ]);
  });

  it("is checked against the real-data lists only when given them, and then as a published release is", () => {
    server = 'const who = "Canary Person";';

    expect(() => build({ rehearsal })).not.toThrow();
    rmSync(out, { recursive: true });
    expect(() => build({ rehearsal: { ...rehearsal, lists: LISTS } })).toThrow(/server\/index\.js/);
    expect(existsSync(out)).toBe(false);
  });

  it("is never built to publish", () => {
    expect(() => build({ publish, rehearsal })).toThrow(/never published/);
    expect(calls).toEqual([]);
  });

  it("stops before the long steps when a script names the app or the archive in another way", () => {
    repo["launcher/launch.sh"] = repo["launcher/launch.sh"]!.replace(
      'Application Support/ACU Intl Books"',
      'Application Support/$APP_NAME"',
    );

    expect(() => build({ rehearsal })).toThrow(/launcher\/launch\.sh/);
    expect(calls.some((c) => c.startsWith("npm"))).toBe(false);
    expect(() => build()).not.toThrow();
  });

  it("stops before the long steps when launcher/ holds what isn't a text file, by its name", () => {
    repo["launcher/icons/app.txt"] = "made up";
    expect(() => build({ rehearsal })).toThrow(/^launcher\/icons isn't a text file/);
    delete repo["launcher/icons/app.txt"];
    rmSync(join(tmp, "exported"), { recursive: true });

    // Bytes that are no UTF-8 text would come out of the change of names as others.
    const withIcon: BuildShell = {
      ...shell,
      run: (command, args, cwd, env) => {
        shell.run(command, args, cwd, env);
        if (command === "tar" && args[0] === "-xf") writeFileSync(join(cwd, "src/launcher/app.icns"), ICON);
      },
    };
    const ICON = Buffer.from([0x69, 0x63, 0x6e, 0x73, 0xff, 0xfe]);
    const opts = { root: tmp, commit: "HEAD", out, log: () => {}, rehearsal };
    expect(() => buildRelease(opts, withIcon)).toThrow(/^launcher\/app\.icns isn't a text file/);
    expect(calls.some((c) => c.startsWith("npm"))).toBe(false);
  });
});

// Where the guard finds the real files: ~/.config/acu-intl-books/guard.json, or a setting in place of a folder of the
// file's. In every other case it refuses and says why, so it never checks against fewer names unsaid. First the rules by
// themselves, then realPaths on a made-up home folder. The hooks and the gh check on the same refusals are in
// guard-hooks.test.ts and guard-gh.test.ts.

import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type FolderPorts, FOLDERS_FILE, foldersFrom } from "../scripts/guard/folder-setting";
import { realPaths } from "../scripts/guard/real-ports";
import { REPO_ROOT, sourceFiles } from "./helpers/source-imports";

const FOLDERS = { realData: "/made-up/books", bankExports: "/made-up/exports", control: "/made-up/control" };
const SETTINGS = {
  GUARD_REAL_DATA_DIR: FOLDERS.realData,
  GUARD_BANK_EXPORTS_DIR: FOLDERS.bankExports,
  GUARD_CONTROL_DIR: FOLDERS.control,
};
const KEY_OF = {
  GUARD_REAL_DATA_DIR: "realData",
  GUARD_BANK_EXPORTS_DIR: "bankExports",
  GUARD_CONTROL_DIR: "control",
} as const;
const NAMES = Object.keys(SETTINGS) as (keyof typeof SETTINGS)[];

/** A Mac with that file, or none, on which only the three made-up folders are there. */
const mac = (file: string | null | Error): FolderPorts => ({
  readFile: () => {
    if (file instanceof Error) throw file;
    return file;
  },
  isFolder: (path) => Object.values(FOLDERS).includes(path),
});
const FILE = JSON.stringify(FOLDERS);

const refusal = (env: Record<string, string | undefined>, ports: FolderPorts): string => {
  try {
    foldersFrom(env, ports);
  } catch (err) {
    return (err as Error).message;
  }
  throw new Error("It didn't refuse.");
};

describe("foldersFrom", () => {
  it("takes the three folders from the file, or from the settings, or some from each", () => {
    expect(foldersFrom({}, mac(FILE))).toEqual(FOLDERS);
    // With all three set, the file isn't asked for.
    expect(foldersFrom(SETTINGS, mac(new Error("not read")))).toEqual(FOLDERS);
    const { control, ...rest } = FOLDERS;
    expect(foldersFrom({ GUARD_CONTROL_DIR: control }, mac(JSON.stringify(rest)))).toEqual(FOLDERS);
  });

  it("a setting stands in for the file's folder", () => {
    const file = JSON.stringify({ ...FOLDERS, control: "/made-up/elsewhere" });
    expect(foldersFrom({ GUARD_CONTROL_DIR: FOLDERS.control }, mac(file))).toEqual(FOLDERS);
  });

  it("with no file and no setting, refuses and says what to write in which file, or to set in its place", () => {
    const said = refusal({}, mac(null));
    expect(said).toContain("nothing passes");
    expect(said).toContain(`Write ~/${FOLDERS_FILE}`);
    for (const key of Object.keys(FOLDERS)) expect(said).toMatch(new RegExp(`"${key}": "/Users/you/[a-z-]+"`));
    expect(said).toContain("GUARD_SHAPES_ONLY=1");
  });

  it.each(NAMES)("refuses with no file when %s alone is unset: two of three aren't enough", (name) => {
    expect(refusal({ ...SETTINGS, [name]: undefined }, mac(null))).toContain("Nothing says where they are.");
  });

  // An expansion that came out blank is as unusable as an empty one: it would be a folder named by spaces.
  it.each(NAMES.flatMap((name) => ["", " ", "\n", "  \t"].map((blank) => [name, blank] as const)))(
    "refuses %s set to %j and names it, and never takes the file's instead",
    (name, blank) => {
      expect(refusal({ [name]: blank }, mac(FILE))).toContain(`${name} names no folder.`);
    },
  );

  it.each(NAMES)("refuses %s when it's a part of a path, or a folder that isn't there", (name) => {
    expect(refusal({ ...SETTINGS, [name]: "books" }, mac(null))).toContain(`${name} isn't a whole path`);
    expect(refusal({ ...SETTINGS, [name]: "~/books" }, mac(null))).toContain(`${name} isn't a whole path`);
    expect(refusal({ ...SETTINGS, [name]: "/nowhere" }, mac(null))).toContain(
      `${name} names a folder that isn't there.`,
    );
  });

  it.each(Object.keys(FOLDERS))(
    "refuses a file whose %s is missing, blank, no text, or a folder that isn't there",
    (key) => {
      const withKey = (value: unknown) => mac(JSON.stringify({ ...FOLDERS, [key]: value }));
      for (const value of [undefined, "", "  ", 7, null])
        expect(refusal({}, withKey(value))).toContain(`"${key}" in ~/${FOLDERS_FILE} names no folder.`);
      expect(refusal({}, withKey("books"))).toContain(`"${key}" in ~/${FOLDERS_FILE} isn't a whole path`);
      expect(refusal({}, withKey("/nowhere"))).toContain(
        `"${key}" in ~/${FOLDERS_FILE} names a folder that isn't there.`,
      );
    },
  );

  it.each([
    ["can't be read", new Error("EACCES /made-up/secret")],
    ["isn't a JSON object", "{ not json /made-up/secret"],
    ["isn't a JSON object", '["/made-up/secret"]'],
    ["isn't a JSON object", "null"],
  ])("refuses a file that %s", (why, file) => {
    const said = refusal({}, mac(file));
    expect(said).toContain(`~/${FOLDERS_FILE} ${why}.`);
    expect(said).not.toContain("secret");
  });

  it("names every folder that is wrong at once, and shows no path", () => {
    const said = refusal({ GUARD_CONTROL_DIR: "/private/place" }, mac(JSON.stringify({ realData: "/private/other" })));
    expect(said).toContain('"realData" in');
    expect(said).toContain('"bankExports" in');
    expect(said).toContain("GUARD_CONTROL_DIR names a folder that isn't there.");
    expect(said).not.toContain("private");
  });
});

describe("realPaths, on a Mac with a made-up home folder", () => {
  let home: string;
  const write = (text: string): string => {
    const file = join(home, FOLDERS_FILE);
    mkdirSync(join(file, ".."), { recursive: true });
    writeFileSync(file, text);
    return file;
  };

  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), "books-guard-home-"));
    vi.stubEnv("HOME", home);
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    rmSync(home, { recursive: true, force: true });
  });

  it("reads the file in the home folder", () => {
    write(JSON.stringify({ realData: home, bankExports: home, control: home }));
    expect(realPaths({})).toMatchObject({ realData: home, bankExports: home, control: home });
  });

  it("has no folder of its own for any of the three: each refuses", () => {
    for (const key of Object.values(KEY_OF)) expect(() => realPaths({})[key]).toThrow(/nothing passes/);
  });

  it("asks for no folder until one is needed, so a check of shapes alone runs without any", () => {
    expect(realPaths({}).allow).toMatch(/real-data-allow\.json$/);
  });

  it("refuses a file or a folder that is there and isn't what it should be", () => {
    const file = write("{}");
    expect(
      () => realPaths({ GUARD_REAL_DATA_DIR: file, GUARD_BANK_EXPORTS_DIR: home, GUARD_CONTROL_DIR: home }).control,
    ).toThrow(/GUARD_REAL_DATA_DIR names a folder that isn't there/);
  });

  // The superuser can read any file.
  it.skipIf(process.getuid?.() === 0)("refuses a file it isn't allowed to read, rather than take it for none", () => {
    chmodSync(write("{}"), 0o000);
    expect(() => realPaths({}).realData).toThrow(/guard\.json can't be read/);
  });

  it("nothing else in scripts/ or src/ reads the settings, or names a folder under a home folder for the guard", () => {
    const texts = [...sourceFiles("scripts"), ...sourceFiles("src")].map(
      (file) => [file, readFileSync(join(REPO_ROOT, file), "utf8")] as const,
    );
    const reading = texts.filter(([, text]) =>
      /env(\.|\[\s*["'`])GUARD_(REAL_DATA|BANK_EXPORTS|CONTROL)_DIR\b/.test(text),
    );
    expect(reading.map(([file]) => file)).toEqual([]);
    const homes = texts.filter(([file, text]) => file.startsWith("scripts/guard/") && text.includes("homedir()"));
    expect(homes.map(([file, text]) => [file, text.match(/homedir\(\)/g)!.length])).toEqual([
      ["scripts/guard/real-ports.ts", 1],
    ]);
  });
});

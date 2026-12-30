// A scene can hand the page a made-up file, held in memory only: it can never open a file on the Mac (door 12,
// docs/sandbox.md, Guards). Playwright's own function for it opens a file when it is given a string, so the stand-in here
// does the same: a path that got as far as Playwright would bring the marker file's content with it. No browser starts.

import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import ts from "typescript";
import { afterAll, beforeEach, describe, expect, expectTypeOf, it, vi } from "vitest";
import { openShotBrowser, type ShotPage } from "../src/sandbox/shots/browser";
import { type MadeUpFile, madeUpText } from "../src/sandbox/shots/made-up-file";
import type { SceneStep } from "../src/sandbox/shots/scenes";
import { DISK_FS, findImportViolations } from "./helpers/import-graph";

type Payload = { name: string; mimeType: string; buffer: Buffer };

const playwright = vi.hoisted(() => ({
  pressed: [] as string[],
  arrived: [] as { name: string; type: string | null; text: string }[],
}));

vi.mock("playwright", () => {
  /** As Playwright's `convertInputFiles`: a string is a path, whose file is read, and anything else is sent as it is. */
  const setFiles = async (files: string | Payload | (string | Payload)[]) => {
    for (const file of [files].flat())
      playwright.arrived.push(
        typeof file === "string"
          ? { name: file, type: null, text: readFileSync(file, "utf8") }
          : { name: file.name, type: file.mimeType, text: String(file.buffer) },
      );
  };
  const page = {
    waitForEvent: async () => ({ setFiles }),
    getByRole: (role: string, { name }: { name: string }) => ({
      click: async () => void playwright.pressed.push(`${role} ${name}`),
      setInputFiles: setFiles,
    }),
  };
  const context = { route: vi.fn(), exposeBinding: vi.fn(), addInitScript: vi.fn(), newPage: async () => page };
  return { chromium: { launch: async () => ({ newContext: async () => context }) } };
});

const MARKER = "what the marker file on the disk holds";
const folder = mkdtempSync(join(tmpdir(), "shots-made-up-"));
const path = join(folder, "marker.csv");
const link = join(folder, "link.csv");
writeFileSync(path, MARKER);
symlinkSync(path, link);
afterAll(() => rmSync(folder, { recursive: true, force: true }));

const CHOOSE = "Choose File...";
const newPage = async (): Promise<ShotPage> => (await openShotBrowser(4391)).newPage({ width: 1280, height: 800 });

beforeEach(() => {
  playwright.pressed = [];
  playwright.arrived = [];
});

describe("a made-up file", () => {
  it("answers the file window its button opens, with its bytes, its name and its type", async () => {
    await (await newPage()).giveFile(CHOOSE, madeUpText("export.csv", "text/csv", "Datum;Käufer\r\n"));
    expect(playwright.pressed).toEqual([`button ${CHOOSE}`]);
    expect(playwright.arrived).toEqual([{ name: "export.csv", type: "text/csv", text: "Datum;Käufer\r\n" }]);
  });

  // What the type refuses too, below: here as a scene that got round it would send them.
  it.each<[string, unknown]>([
    ["a path", path],
    ["a link to a file", link],
    ["a list of paths", [path, link]],
    ["a file whose bytes are a path", { name: "export.csv", type: "text/csv", bytes: path }],
    ["a file whose bytes are a link's path", { name: "export.csv", type: "text/csv", bytes: link }],
    ["a file with a path beside no bytes", { name: "export.csv", type: "text/csv", path }],
    ["nothing", undefined],
  ])("is refused as %s, and no file is opened", async (_what, given) => {
    const page = await newPage();
    await expect(page.giveFile(CHOOSE, given as MadeUpFile)).rejects.toThrow("made-up file's bytes");
    expect([playwright.pressed, playwright.arrived]).toEqual([[], []]);
  });

  it.each([
    ["a path", path],
    ["a link's path", link],
  ])("named after %s, and holding it as text, brings only that text", async (_what, at) => {
    await (await newPage()).giveFile(CHOOSE, madeUpText(at, "text/csv", at));
    expect(playwright.arrived).toEqual([{ name: at, type: "text/csv", text: at }]);
  });

  it("is read once and copied: a path it answers with later, a later change and the memory beside it don't arrive", async () => {
    const page = await newPage();
    const bytes = new TextEncoder().encode("beside,given,beside").subarray(7, 12);
    let reads = 0;
    const file = {
      name: "export.csv",
      type: "text/csv",
      get bytes() {
        return (reads++ === 0 ? bytes : path) as Uint8Array;
      },
    };
    const giving = page.giveFile(CHOOSE, file);
    bytes.fill(0);
    await giving;
    expect(playwright.arrived).toEqual([{ name: "export.csv", type: "text/csv", text: "given" }]);
  });
});

// Checked by npm run typecheck.
describe("the type of a scene's file", () => {
  it("is a name, a type and bytes: a string can't be the file, nor its bytes", () => {
    expectTypeOf<Parameters<ShotPage["giveFile"]>>().toEqualTypeOf<[button: string, file: MadeUpFile]>();
    expectTypeOf<MadeUpFile>().toEqualTypeOf<{ name: string; type: string; bytes: Uint8Array }>();
    expectTypeOf<string>().not.toExtend<MadeUpFile>();
    expectTypeOf<string>().not.toExtend<MadeUpFile["bytes"]>();
  });

  it("is made by the step from the demo data, and the step has no field for a path", () => {
    type Step = Extract<SceneStep, { do: "giveFile" }>;
    expectTypeOf<keyof Step>().toEqualTypeOf<"do" | "button" | "what" | "file">();
    expectTypeOf<ReturnType<Step["file"]>>().toEqualTypeOf<MadeUpFile>();
  });
});

describe("the shots folder", () => {
  const ROOT = resolve(import.meta.dirname, "..");
  const SHOTS = join(ROOT, "src/sandbox/shots");
  const sources = readdirSync(SHOTS, { recursive: true, encoding: "utf8" })
    .filter((f) => f.endsWith(".ts"))
    .map((file) => ({ file, source: readFileSync(join(SHOTS, file), "utf8") }));
  const filesNaming = (words: RegExp) => sources.filter(({ source }) => words.test(source)).map(({ file }) => file);

  it("gives the browser a file in one place, and only through the check", () => {
    // Every way Playwright has: the file window, a file field, and a drop.
    const ways = /setInputFiles|setFiles|filechooser|\bdrop\(/gi;
    expect(filesNaming(new RegExp(ways.source, "i"))).toEqual(["browser.ts"]);
    const { source } = sources.find(({ file }) => file === "browser.ts")!;
    expect(source.match(ways)).toEqual(["filechooser", "setFiles"]);
    expect(source).toContain("chooser.setFiles(payload)");
    expect(source).toContain("const payload = payloadOf(file);");
  });

  it("opens files on the disk only where it did before: the ticket's scene files, and the folder for the screens", () => {
    // This reads the folder's own files only: the next test follows what the scenes import.
    const reads =
      /["'](node:)?(fs|fs\/promises|child_process|process|worker_threads|vm)["']|getBuiltinModule|\brequire\b/;
    expect(filesNaming(reads).sort()).toEqual(["index.ts", "run.ts"]);
  });

  it("makes a scene's file with code that can't read the disk, however far its imports go", () => {
    // The import guard's own walk, noting each module it reads. None may name a package or a built-in, such as node:fs.
    const reached = new Map<string, string>();
    const read = (at: string): string => {
      const source = DISK_FS.read(at);
      reached.set(relative(ROOT, at), source);
      return source;
    };
    const makers = sources.filter(({ file }) => /^(scenes\b|made-up-file\.ts$)/.test(file));
    const entries = makers.map(({ file }) => join(SHOTS, file));
    expect(findImportViolations(entries, ROOT, { ...DISK_FS, read })).toEqual([]);
    expect([...reached.keys()]).toEqual(
      expect.arrayContaining(["src/sandbox/shots/scenes/bank-import.ts", "src/sandbox/demo-data/bank-csv.ts"]),
    );
    // A relative import counts as code only when it leads to a TypeScript file: the walk doesn't read a JSON file or a
    // plain script, and importing one would bring the disk's content in.
    const leadsToCode = (file: string, specifier: string): boolean => {
      const at = join(ROOT, dirname(file), specifier.replace(/\.js$/, ""));
      return [`${at}.ts`, `${at}.tsx`, join(at, "index.ts")].some((path) => existsSync(path));
    };
    const scene = "src/sandbox/shots/scenes/bank-import.ts";
    expect(leadsToCode(scene, "../made-up-file")).toBe(true);
    expect(leadsToCode(scene, "../../../../package.json")).toBe(false);
    const able = [...reached].flatMap(([file, source]) => [
      ...ts
        .preProcessFile(source, true, true)
        .importedFiles.filter(({ fileName }) => !fileName.startsWith(".") || !leadsToCode(file, fileName))
        .map(({ fileName }) => `${file} imports ${fileName}`),
      ...(/getBuiltinModule|\bprocess\.\w/.test(source) ? [`${file} names Node's process`] : []),
    ]);
    // The version's own file is the one exception: fixed by name, and it holds nothing of the Mac's.
    expect(able).toEqual(["src/shared/version.ts imports ../../package.json"]);
  });
});

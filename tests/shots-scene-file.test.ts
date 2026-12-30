// A ticket's acceptance scenes (docs/sandbox.md, Stage 2, Acceptance scenes): data in
// tests/acceptance/<issue>-<slug>.scenes.json, which sandbox:shots reads after its own scenes. They are read as JSON
// and checked strictly, never imported, so no code from one runs beside the browser.

import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  ACCEPTANCE_DIR,
  isSceneFileName,
  parseSceneFile,
  scenesFromFolder,
  withAcceptance,
} from "../src/sandbox/shots/scene-file";
import { type Scene, SCENES, sceneProblems } from "../src/sandbox/shots/scenes";

const scene = (over: Record<string, unknown> = {}) => ({
  name: "123-tag-filter",
  setup: "finished-demo",
  viewport: "mac",
  steps: [
    { do: "open" },
    { do: "expectText", text: "Each month's bank lines on the test copy" },
    { do: "click", role: "button", name: "October 2026" },
    { do: "fill", role: "textbox", name: "Tag", text: "Travel" },
    { do: "expectText", text: "Rows tagged Travel" },
    { do: "shot", name: "123-tag-filter" },
  ],
  ...over,
});

const file = (scenes: unknown[], extra: Record<string, unknown> = {}) =>
  JSON.stringify({ schema: 1, scenes, ...extra });

const parse = (text: string, name = "123-tag-filter.scenes.json") => parseSceneFile(name, text);

describe("an acceptance scene file", () => {
  it("is read into scenes, with the viewport by name and a fill step", () => {
    const read = parse(file([scene()]));
    expect(read).toEqual({
      ok: true,
      scenes: [
        {
          name: "123-tag-filter",
          setup: "finished-demo",
          viewport: { width: 1280, height: 800 },
          steps: [
            { do: "open" },
            { do: "expectText", text: "Each month's bank lines on the test copy" },
            { do: "click", role: "button", name: "October 2026" },
            { do: "fill", role: "textbox", name: "Tag", text: "Travel" },
            { do: "expectText", text: "Rows tagged Travel" },
            { do: "shot", name: "123-tag-filter" },
          ],
        },
      ],
    });
  });

  it.each([
    ["123-tag-filter.scenes.json", true],
    ["7-a.scenes.json", true],
    ["tag-filter.scenes.json", false],
    ["123-Tag.scenes.json", false],
    ["123-tag.scenes.ts", false],
    ["123-tag.test.ts", false],
    ["123-tag.scenes.json.bak", false],
    ["../123-tag.scenes.json", false],
    ["sub/123-tag.scenes.json", false],
  ])("takes %s as a scene file's name: %s", (name, ok) => {
    expect(isSceneFileName(name)).toBe(ok);
  });

  // pr-review of 73d2a19: the window sizes were looked up on a plain object, so its built-in methods passed.
  it.each(["constructor", "toString", "hasOwnProperty", "valueOf", "__proto__"])(
    "refuses a viewport named after a built-in, %s",
    (viewport) => {
      expect(parse(file([scene({ viewport })])).ok).toBe(false);
    },
  );

  it("refuses a file that isn't JSON, or isn't schema 1, or has keys it doesn't know", () => {
    expect(parse("{").ok).toBe(false);
    expect(parse(file([scene()], { schema: 2 })).ok).toBe(false);
    expect(parse(file([scene()], { run: "x" })).ok).toBe(false);
    expect(parse(file([])).ok).toBe(false);
  });

  it("refuses a scene whose name doesn't start with the file's issue", () => {
    const read = parse(file([scene({ name: "124-tag-filter" })]));
    expect(read.ok).toBe(false);
    expect(!read.ok && read.problems.join("\n")).toMatch(/123-/);
  });

  it.each([
    ["an unknown setup", { setup: "production" }],
    ["an unknown viewport", { viewport: "ipad" }],
    ["a viewport given as numbers", { viewport: { width: 1, height: 1 } }],
    ["a key it doesn't know", { script: "x" }],
    ["no steps", { steps: [] }],
    ["a step it doesn't know", { steps: [{ do: "open" }, { do: "eval", text: "x" }] }],
    ["a step with a key it doesn't know", { steps: [{ do: "open", url: "http://example.com" }] }],
    ["a click on a role it doesn't take", { steps: [{ do: "open" }, { do: "click", role: "iframe", name: "x" }] }],
    ["a fill on a button", { steps: [{ do: "open" }, { do: "fill", role: "button", name: "x", text: "y" }] }],
    ["an empty text", { steps: [{ do: "open" }, { do: "expectText", text: " " }] }],
    ["a hold of step 0", { steps: [{ do: "open" }, { do: "hold", step: 0 }, { do: "release" }] }],
    [
      "a shot name with a folder",
      { steps: [{ do: "open" }, { do: "expectText", text: "x" }, { do: "shot", name: "../x" }] },
    ],
  ])("refuses a scene with %s", (_what, over) => {
    expect(parse(file([scene(over)])).ok).toBe(false);
  });

  // Only a listed scene's own code makes a file up. In JSON a file could only be a string (door 12).
  it("refuses a scene that gives the page a file, whatever it says the file is", () => {
    const [first, ...rest] = scene().steps;
    const giveFile = { do: "giveFile", button: "Choose File...", what: "a file" };
    for (const given of [
      { file: "/tmp/a.csv" },
      { file: { name: "a.csv", type: "text/csv", bytes: "/tmp/a.csv" } },
      {},
    ])
      expect(parse(file([scene({ steps: [first, { ...giveFile, ...given }, ...rest] })]))).toEqual({
        ok: false,
        problems: ["123-tag-filter.scenes.json scenes[0].steps[1] isn't a step sandbox:shots takes."],
      });
  });

  it("refuses a scene that breaks the rules every scene keeps: open first, text before each shot, end in a shot", () => {
    const steps = scene().steps;
    expect(parse(file([scene({ steps: steps.slice(1) })])).ok).toBe(false);
    expect(parse(file([scene({ steps: [steps[0], steps[5]] })])).ok).toBe(false);
    expect(parse(file([scene({ steps: steps.slice(0, 5) })])).ok).toBe(false);
  });

  it("refuses two scenes of the same name, or two shots of the same name", () => {
    expect(parse(file([scene(), scene()])).ok).toBe(false);
    const twin = scene({ name: "123-other" });
    expect(parse(file([scene(), twin])).ok).toBe(false);
  });

  it("refuses more than 10 scenes, or a scene of more than 40 steps", () => {
    const many = Array.from({ length: 11 }, (_, i) =>
      scene({
        name: `123-s${"abcdefghijk"[i]}`,
        steps: [...scene().steps.slice(0, 5), { do: "shot", name: `123-s${"abcdefghijk"[i]}` }],
      }),
    );
    expect(parse(file(many)).ok).toBe(false);
    const long = [
      { do: "open" },
      ...Array.from({ length: 40 }, () => ({ do: "expectText", text: "x" })),
      { do: "shot", name: "123-x" },
    ];
    expect(parse(file([scene({ steps: long })])).ok).toBe(false);
  });
});

describe("the scenes sandbox:shots runs", () => {
  const read = (scenes: unknown[], name = "123-tag-filter.scenes.json") => {
    const r = parseSceneFile(name, file(scenes));
    if (!r.ok) throw new Error(r.problems.join("\n"));
    return r.scenes;
  };

  it("are the listed scenes, then each acceptance file's in name order", () => {
    const a = read([scene()]);
    const b = read(
      [scene({ name: "45-x", steps: [...scene().steps.slice(0, 5), { do: "shot", name: "45-x" }] })],
      "45-x.scenes.json",
    );
    const all = withAcceptance(SCENES, [
      { file: "45-x.scenes.json", scenes: b },
      { file: "123-tag-filter.scenes.json", scenes: a },
    ]);
    expect(all.map((s) => s.name)).toEqual([...SCENES.map((s) => s.name), "123-tag-filter", "45-x"]);
  });

  it("refuse an acceptance scene or shot that takes a listed one's name", () => {
    const clash: Scene = { ...read([scene()])[0]!, name: SCENES[0]!.name };
    expect(() => withAcceptance(SCENES, [{ file: "123-a.scenes.json", scenes: [clash] }])).toThrow(SCENES[0]!.name);
  });

  it("come from the acceptance folder's scene files, and its other files are left alone", () => {
    const all = scenesFromFolder(SCENES, [
      { name: "123-tag-filter.scenes.json", plain: true, text: file([scene()]) },
      { name: "123-tag-filter.test.ts", plain: true, text: "not a scene" },
      { name: ".DS_Store", plain: true, text: "" },
    ]);
    expect(all.at(-1)?.name).toBe("123-tag-filter");
    expect(all.length).toBe(SCENES.length + 1);
  });

  it("refuse a scene file that is a link, is misnamed or doesn't parse, naming it, rather than skip it", () => {
    const text = file([scene()]);
    expect(() => scenesFromFolder(SCENES, [{ name: "123-tag-filter.scenes.json", plain: false, text }])).toThrow(
      /123-tag-filter\.scenes\.json.*link/,
    );
    expect(() => scenesFromFolder(SCENES, [{ name: "Tag.scenes.json", plain: true, text }])).toThrow(
      /Tag\.scenes\.json/,
    );
    expect(() => scenesFromFolder(SCENES, [{ name: "123-tag-filter.scenes.json", plain: true, text: "{" }])).toThrow(
      /isn't JSON/,
    );
  });

  it("keep every listed scene to the same rules", () => {
    for (const s of SCENES) expect([s.name, sceneProblems(s)]).toEqual([s.name, []]);
  });
});

describe(`the files in ${ACCEPTANCE_DIR}/`, () => {
  const dir = join(import.meta.dirname, "..", ACCEPTANCE_DIR);
  const names = existsSync(dir) ? readdirSync(dir).filter((n) => n.endsWith(".scenes.json")) : [];

  // A scene file that sandbox:shots would refuse fails here too, in npm run test, not only in the shots job.
  it.each(names.length > 0 ? names : ["(none yet)"])("%s is a scene file sandbox:shots takes", (name) => {
    if (name === "(none yet)") return;
    expect(isSceneFileName(name)).toBe(true);
    const r = parseSceneFile(name, readFileSync(join(dir, name), "utf8"));
    expect(r.ok ? [] : r.problems).toEqual([]);
  });
});

// A ticket's acceptance scenes (docs/sandbox.md, Stage 2, Acceptance scenes). They are in
// tests/acceptance/<issue>-<slug>.scenes.json, each step's expected text quoting the ticket's criterion, and
// sandbox:shots runs them after the listed scenes, so CI keeps running them on every later change. They are data,
// read as JSON and checked strictly here, never imported: no code from one runs beside the browser, and the import
// guard (door 12) has nothing new to walk. Pure: index.ts reads the files.

import type { Role, Viewport } from "./browser";
import { type Scene, type SceneStep, sceneProblems } from "./scenes";
import { MAC, NARROW, STACKED } from "./scenes/steps";
import { type Setup, SETUPS } from "./stage";

/** Where the scene files are, from the repo root. */
export const ACCEPTANCE_DIR = "tests/acceptance";

const FILE_NAME = /^(\d+)-[a-z0-9]+(?:-[a-z0-9]+)*\.scenes\.json$/;

/** `<issue>-<slug>.scenes.json`: a plain name, no folder. */
export const isSceneFileName = (name: string): boolean => FILE_NAME.test(name);

/** The window sizes a scene names, as the listed scenes use them. */
const VIEWPORTS: Record<string, Viewport> = { mac: MAC, narrow: NARROW, stacked: STACKED };

/** What a scene may click: controls the admin presses or picks. */
export const CLICK_ROLES = [
  "button",
  "link",
  "checkbox",
  "radio",
  "switch",
  "tab",
  "menuitem",
  "option",
  "combobox",
] as const satisfies readonly Role[];

/** What a scene may type into. */
export const FILL_ROLES = ["textbox", "searchbox", "combobox", "spinbutton"] as const satisfies readonly Role[];

const MAX_SCENES = 10;
const MAX_STEPS = 40;
const MAX_TEXT = 500;
const SHOT_NAME = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const MAX_NAME = 60;

export type SceneFileRead = { ok: true; scenes: Scene[] } | { ok: false; problems: string[] };

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const isText = (v: unknown): v is string => typeof v === "string" && v.trim() !== "" && v.length <= MAX_TEXT;
const isName = (v: unknown): v is string => typeof v === "string" && v.length <= MAX_NAME && SHOT_NAME.test(v);
const isOneOf = <T extends string>(v: unknown, list: readonly T[]): v is T => (list as readonly unknown[]).includes(v);
const onlyKeys = (o: Record<string, unknown>, keys: readonly string[]) => Object.keys(o).every((k) => keys.includes(k));

/** One step, or why it can't be one. */
function readStep(raw: unknown, at: string): SceneStep | string {
  if (!isObject(raw)) return `${at} isn't an object.`;
  const bad = `${at} isn't a step sandbox:shots takes.`;
  switch (raw.do) {
    case "open":
      return onlyKeys(raw, ["do"]) ? { do: "open" } : bad;
    case "release":
      return onlyKeys(raw, ["do"]) ? { do: "release" } : bad;
    case "click":
      return onlyKeys(raw, ["do", "role", "name"]) && isOneOf(raw.role, CLICK_ROLES) && isText(raw.name)
        ? { do: "click", role: raw.role, name: raw.name }
        : `${at} must click one of ${CLICK_ROLES.join(", ")} by its name.`;
    case "fill":
      return onlyKeys(raw, ["do", "role", "name", "text"]) &&
        isOneOf(raw.role, FILL_ROLES) &&
        isText(raw.name) &&
        typeof raw.text === "string" &&
        raw.text.length <= MAX_TEXT
        ? { do: "fill", role: raw.role, name: raw.name, text: raw.text }
        : `${at} must fill one of ${FILL_ROLES.join(", ")} by its name, with text.`;
    case "expectText":
      return onlyKeys(raw, ["do", "text"]) && isText(raw.text) ? { do: "expectText", text: raw.text } : bad;
    case "hold":
      return onlyKeys(raw, ["do", "step"]) && Number.isInteger(raw.step) && (raw.step as number) >= 1
        ? { do: "hold", step: raw.step as number }
        : bad;
    case "shot":
      return onlyKeys(raw, ["do", "name"]) && isName(raw.name) ? { do: "shot", name: raw.name } : bad;
    default:
      return bad;
  }
}

/** One scene, or what's wrong with it. */
function readScene(raw: unknown, at: string, issue: string): Scene | string[] {
  if (!isObject(raw)) return [`${at} isn't an object.`];
  const problems: string[] = [];
  if (!onlyKeys(raw, ["name", "setup", "viewport", "steps"])) problems.push(`${at} has keys it shouldn't.`);
  const name = raw.name;
  if (!isName(name) || !name.startsWith(`${issue}-`))
    problems.push(`${at}.name must be a short lower-case name starting with ${issue}-.`);
  if (!isOneOf(raw.setup, SETUPS as readonly Setup[]))
    problems.push(`${at}.setup must be one of ${SETUPS.join(", ")}.`);
  // Own keys only: a plain object's lookup would take "constructor" or "toString" too (pr-review of 73d2a19).
  const viewport =
    typeof raw.viewport === "string" && Object.hasOwn(VIEWPORTS, raw.viewport) ? VIEWPORTS[raw.viewport] : undefined;
  if (viewport === undefined) problems.push(`${at}.viewport must be one of ${Object.keys(VIEWPORTS).join(", ")}.`);
  const steps: SceneStep[] = [];
  if (!Array.isArray(raw.steps) || raw.steps.length === 0 || raw.steps.length > MAX_STEPS)
    problems.push(`${at}.steps must list 1 to ${MAX_STEPS} steps.`);
  else
    raw.steps.forEach((s, i) => {
      const step = readStep(s, `${at}.steps[${i}]`);
      if (typeof step === "string") problems.push(step);
      else steps.push(step);
    });
  if (problems.length > 0) return problems;
  const scene: Scene = { name: name as string, setup: raw.setup as Setup, viewport: viewport!, steps };
  const broken = sceneProblems(scene);
  return broken.length > 0 ? broken : scene;
}

/** A scene file's scenes, checked: its name, its shape, every scene's steps and the rules every scene keeps. */
export function parseSceneFile(fileName: string, text: string): SceneFileRead {
  const issue = FILE_NAME.exec(fileName)?.[1];
  if (issue === undefined) return { ok: false, problems: [`${fileName} isn't named <issue>-<slug>.scenes.json.`] };
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return { ok: false, problems: [`${fileName} isn't JSON.`] };
  }
  if (!isObject(raw) || raw.schema !== 1 || !onlyKeys(raw, ["schema", "scenes"]))
    return { ok: false, problems: [`${fileName} must be { "schema": 1, "scenes": [...] } and nothing else.`] };
  if (!Array.isArray(raw.scenes) || raw.scenes.length === 0 || raw.scenes.length > MAX_SCENES)
    return { ok: false, problems: [`${fileName} must list 1 to ${MAX_SCENES} scenes.`] };
  const problems: string[] = [];
  const scenes: Scene[] = [];
  raw.scenes.forEach((s, i) => {
    const read = readScene(s, `${fileName} scenes[${i}]`, issue);
    if (Array.isArray(read)) problems.push(...read);
    else scenes.push(read);
  });
  problems.push(...clashes(scenes));
  return problems.length > 0 ? { ok: false, problems } : { ok: true, scenes };
}

/** Scene or shot names that repeat across these scenes. */
function clashes(scenes: readonly Scene[]): string[] {
  const seen = new Set<string>();
  const repeated: string[] = [];
  const shots = scenes.flatMap((s) => s.steps.flatMap((step) => (step.do === "shot" ? [step.name] : [])));
  for (const name of [...scenes.map((s) => `scene ${s.name}`), ...shots.map((n) => `shot ${n}`)]) {
    if (seen.has(name)) repeated.push(`The ${name} is named twice.`);
    seen.add(name);
  }
  return repeated;
}

/** A file in the acceptance folder, as index.ts lists it: `plain` is false for a link or anything but a file. */
export interface FolderEntry {
  name: string;
  plain: boolean;
  text: string;
}

/**
 * The scenes sandbox:shots runs, from the listed ones and the acceptance folder's entries. Every name ending
 * `.scenes.json` is a scene file and must be a plain, well-named file that parses: anything else throws, naming it,
 * so a scene never goes quietly unrun. The folder's tests and other files are left alone.
 */
export function scenesFromFolder(listed: readonly Scene[], entries: readonly FolderEntry[]): Scene[] {
  const problems: string[] = [];
  const files: { file: string; scenes: Scene[] }[] = [];
  for (const entry of entries.filter((e) => e.name.endsWith(".scenes.json"))) {
    if (!entry.plain) {
      problems.push(`${entry.name} is a link or not a file; a scene file must be a plain file.`);
      continue;
    }
    const read = parseSceneFile(entry.name, entry.text);
    if (read.ok) files.push({ file: entry.name, scenes: read.scenes });
    else problems.push(...read.problems);
  }
  if (problems.length > 0) throw new Error(`The acceptance scenes can't be run. ${problems.join(" ")}`);
  return withAcceptance(listed, files);
}

/**
 * The scenes sandbox:shots runs: the listed ones, then each acceptance file's in file-name order. Throws when an
 * acceptance scene or shot takes a name already used, so no shot file is overwritten.
 */
export function withAcceptance(listed: readonly Scene[], files: readonly { file: string; scenes: Scene[] }[]): Scene[] {
  const ordered = [...files].sort((a, b) => (a.file < b.file ? -1 : a.file > b.file ? 1 : 0));
  const all = [...listed, ...ordered.flatMap((f) => f.scenes)];
  const problems = clashes(all);
  if (problems.length > 0) throw new Error(`The acceptance scenes clash with others. ${problems.join(" ")}`);
  return all;
}

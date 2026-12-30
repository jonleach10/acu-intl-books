// sandbox:shots (docs/sandbox.md, Stage 2): the app's screens on demo data, in the fenced browser. The forbidden-file
// guard first, then the screens built fresh with Vite into a temporary folder (never dist/app, so a shot is never of a
// stale build), then each scene on its own: a fresh sandbox run with the scene's setup (stage.ts), a free port and a
// launch token, the app's server on 127.0.0.1 at that port, a fenced browser for that port, the scene's steps in a
// page, and the server and browser closed. Several scenes run at a time. Returns the PNGs and shots.md; index.ts writes
// them.

import { mkdtemp, rm } from "node:fs/promises";
import { availableParallelism, tmpdir } from "node:os";
import { join } from "node:path";
import { build } from "vite";
import { diskAssets } from "../../app/server/assets";
import { makeLaunchToken } from "../../app/server/serve";
import { guardRepoRoot } from "../forbidden-files";
import { openShotBrowser, type ShotBrowser, type ShotPage } from "./browser";
import { type SceneResult, shotsReport } from "./report";
import { type Scene, type SceneStep, shotFiles } from "./scenes";
import { freePort, onLoopback } from "./serve-scene";
import { sideBySide } from "./side-by-side";
import { type Stage, stageScene } from "./stage";

/** Scenes at a time: one for each core, and at most four, so the Mac stays usable. */
const SIDE_BY_SIDE = Math.min(4, availableParallelism());

export interface ShotsOptions {
  seed: number;
  /** The repo root: the guard checks it, and Vite builds the screens from it. */
  root: string;
  scenes: readonly Scene[];
  /** The commit the shots show (stamp.ts). */
  stamp: string;
  /** Called as each scene starts. */
  onScene?: (name: string) => void;
}

export interface ShotsOutput {
  /** shots.md, and whether the run passed. */
  report: { text: string; ok: boolean };
  pngs: { file: string; bytes: Uint8Array }[];
}

/** Throws SandboxRefusedError, before anything else, when the root holds a forbidden file. */
export async function runShots(opts: ShotsOptions): Promise<ShotsOutput> {
  guardRepoRoot(opts.root);
  const screens = await mkdtemp(join(tmpdir(), "books-shots-screens-"));
  try {
    await build({
      configFile: join(opts.root, "vite.config.ts"),
      logLevel: "warn",
      build: { outDir: screens, emptyOutDir: true },
    });
    const files = shotFiles(opts.scenes);
    let first = 0;
    const scenes = opts.scenes.map((scene) => {
      const own = files.slice(first, first + scene.steps.filter((s) => s.do === "shot").length);
      first += own.length;
      return { scene, own };
    });
    const shown = await sideBySide(scenes, SIDE_BY_SIDE, async ({ scene, own }) => {
      opts.onScene?.(scene.name);
      const pngs: ShotsOutput["pngs"] = [];
      // Each scene has its own port and browser, so nothing one scene opened or asked for reaches another.
      const port = await freePort();
      const browser = await openShotBrowser(port);
      try {
        const chromium = browser.version();
        const result = await runScene(scene, own, pngs, { ...opts, port, browser, screens });
        return { result, pngs, chromium, blocked: browser.blockedHosts() };
      } finally {
        await browser.close();
      }
    });
    const report = shotsReport({
      seed: opts.seed,
      stamp: opts.stamp,
      chromium: shown[0]?.chromium ?? "",
      scenes: shown.map((s) => s.result),
      blocked: shown.flatMap((s) => s.blocked),
    });
    return { report, pngs: shown.flatMap((s) => s.pngs) };
  } finally {
    await rm(screens, { recursive: true, force: true });
  }
}

async function runScene(
  scene: Scene,
  files: string[],
  pngs: ShotsOutput["pngs"],
  opts: ShotsOptions & { port: number; browser: ShotBrowser; screens: string },
): Promise<SceneResult> {
  const token = makeLaunchToken();
  const stage = await stageScene(scene.setup, {
    seed: opts.seed,
    root: opts.root,
    port: opts.port,
    token,
    screens: diskAssets(opts.screens),
  });
  const result: SceneResult = {
    name: scene.name,
    setup: scene.setup,
    viewport: scene.viewport,
    steps: [],
    shots: [],
    error: null,
    log: stage.log,
  };
  return onLoopback(stage.app, opts.port, async () => {
    const page = await opts.browser.newPage(scene.viewport);
    let shot = 0;
    try {
      for (const [i, step] of scene.steps.entries()) {
        const said = describe(step, files[shot]);
        result.steps.push(said);
        try {
          await follow(step, page, stage, token);
          if (step.do === "shot") {
            pngs.push({ file: files[shot]!, bytes: await page.screenshot() });
            result.shots.push(files[shot]!);
            shot++;
          }
        } catch (err) {
          result.error = `Step ${i + 1}, ${said}: ${firstLine(err)}`;
          await shootFailure(page, scene.name, pngs, result);
          break;
        }
      }
    } finally {
      // A held run goes on, so nothing is left waiting when the server closes.
      stage.gate.release();
      await page.close();
    }
    return result;
  });
}

/**
 * The screen as it was when a step failed, as `failed-<scene>.png`, outside the numbering so the passing shots keep
 * their names. A ticket's acceptance scene fails on the base by design, so this is what the base showed. Best effort:
 * a page that can't be shot leaves the failure as it is.
 */
async function shootFailure(page: ShotPage, scene: string, pngs: ShotsOutput["pngs"], result: SceneResult) {
  const file = `failed-${scene}.png`;
  try {
    pngs.push({ file, bytes: await page.screenshot() });
    result.failedShot = file;
  } catch {
    // The failure already says what broke.
  }
}

async function follow(
  step: SceneStep,
  page: ShotPage,
  { gate, demo }: Pick<Stage, "gate" | "demo">,
  token: string,
): Promise<void> {
  switch (step.do) {
    case "open":
      return page.goto(`/?token=${token}`);
    case "click":
      return page.click(step.role, step.name);
    case "fill":
      return page.fill(step.role, step.name, step.text);
    case "giveFile":
      return page.giveFile(step.button, step.file(demo));
    case "expectText":
      return page.expectText(step.text, step.withinMs);
    case "hold":
      return gate.hold(step.step, step.receipt);
    case "release":
      return gate.release();
    case "shot":
      return;
  }
}

/** A step in words, for shots.md. */
function describe(step: SceneStep, file: string | undefined): string {
  switch (step.do) {
    case "open":
      return "open the launch link";
    case "click":
      return `click the ${step.role} "${step.name}"`;
    case "fill":
      return `type "${step.text}" into the ${step.role} "${step.name}"`;
    case "giveFile":
      return `click the button "${step.button}" and choose ${step.what}, made up in memory`;
    case "expectText":
      return `see "${step.text}"`;
    case "hold":
      return `hold the next run in step ${step.step}${step.receipt === undefined ? "" : `, at receipt ${step.receipt}`}`;
    case "release":
      return "release the run";
    case "shot":
      return `shot ${file}`;
  }
}

/** The first line of an error: Playwright's add a call log the report doesn't need. */
function firstLine(err: unknown): string {
  return (err instanceof Error ? err.message : String(err)).split("\n")[0]!.trim();
}

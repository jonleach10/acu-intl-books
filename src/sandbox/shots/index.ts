// npm run sandbox:shots [-- --seed <n>] [--out <dir>] [--scene <name>]
//
// The app's screens on demo data, in a fenced headless Chromium (docs/sandbox.md, Stage 2). The forbidden-file guard
// runs first and refuses in a checkout that holds or links real data. Writes one PNG per shot and shots.md to
// sandbox-output/shots/<commit>/ (git-ignored) or under --out, and prints shots.md. Exit code 1 when the guard
// refuses, a scene fails or a request was blocked that fails the run. Its only shell-outs are the two git calls for
// the folder's name. The run itself is runShots in run.ts. After the listed scenes come the tickets' acceptance
// scenes, read as data from tests/acceptance/*.scenes.json (scene-file.ts).

import { execFileSync } from "node:child_process";
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { parseShotsArgs, pickScenes } from "./args";
import { runShots } from "./run";
import { ACCEPTANCE_DIR, type FolderEntry, scenesFromFolder } from "./scene-file";
import { SCENES } from "./scenes";
import { shotStamp } from "./stamp";

const ROOT = resolve(import.meta.dirname, "../../..");

const git = (args: string[]): string => execFileSync("git", args, { cwd: ROOT, encoding: "utf8" });

/** The acceptance folder's scene files, read only when each is a plain file (scene-file.ts checks the rest). */
function acceptanceEntries(): FolderEntry[] {
  const dir = join(ROOT, ACCEPTANCE_DIR);
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((name) => name.endsWith(".scenes.json"))
    .map((name) => {
      const plain = lstatSync(join(dir, name)).isFile();
      return { name, plain, text: plain ? readFileSync(join(dir, name), "utf8") : "" };
    });
}

try {
  const args = parseShotsArgs(process.argv.slice(2), ROOT, process.env.INIT_CWD ?? process.cwd());
  const scenes = pickScenes(scenesFromFolder(SCENES, acceptanceEntries()), args.scene);
  const stamp = shotStamp(git(["rev-parse", "--short", "HEAD"]), git(["status", "--porcelain"]));
  const shots = await runShots({
    seed: args.seed,
    root: ROOT,
    scenes,
    stamp,
    onScene: (name) => console.error(`Scene: ${name}`),
  });
  // A folder holds one run: an earlier run's shots of the same commit would mix with these.
  const dir = join(args.out, "shots", stamp);
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  for (const png of shots.pngs) writeFileSync(join(dir, png.file), png.bytes);
  writeFileSync(join(dir, "shots.md"), shots.report.text);
  console.log(`\n${shots.report.text}`);
  console.log(`Output: ${dir}`);
  if (!shots.report.ok) process.exitCode = 1;
} catch (err) {
  console.error(err instanceof Error ? err.message : err);
  process.exitCode = 1;
}

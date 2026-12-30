// The guard's real ports and paths, shared by `npm run guard`, the git hooks and the release. The lists are read from the
// three folders that folder-setting.ts finds. The allow list is the guard's own checkout's, whatever folder a hook runs in.

import { execFile } from "node:child_process";
import { readFileSync, statSync } from "node:fs";
import { readdir, readFile, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { type FolderPorts, type Folders, FOLDERS_FILE, foldersFrom } from "./folder-setting";
import type { GuardPaths, GuardPorts } from "./cli";
import type { Git } from "./remote";

const exec = promisify(execFile);

/**
 * git reads each commit as it is, as a push sends it: never this repo's own stand-in for one (git replace, a graft).
 * Naming a graft file makes git advise on grafts ahead of its reason when a command fails, so its advice is off.
 */
const AS_PUSHED = { GIT_NO_REPLACE_OBJECTS: "1", GIT_GRAFT_FILE: "/dev/null", GIT_ADVICE: "0" };

/** git in a folder, the one the guard runs in unless a test names another. */
export const gitIn =
  (cwd?: string, env: NodeJS.ProcessEnv = process.env): Git =>
  async (args, { limitMs } = {}) =>
    (
      await exec("git", [...args], {
        cwd,
        env: { ...env, ...AS_PUSHED },
        maxBuffer: 256 * 1024 * 1024,
        timeout: limitMs,
      })
    ).stdout;

export const realPorts: GuardPorts = {
  git: gitIn(),
  readText: async (path) => {
    try {
      return await readFile(path, "utf8");
    } catch {
      return null;
    }
  },
  readDir: async (path) => {
    try {
      return await readdir(path);
    } catch {
      return null;
    }
  },
  writeText: (path, text) => writeFile(path, text),
};

const folderPorts: FolderPorts = {
  readFile: () => {
    try {
      return readFileSync(join(homedir(), FOLDERS_FILE), "utf8");
    } catch (err) {
      if ((err as { code?: unknown }).code === "ENOENT") return null;
      throw err;
    }
  },
  isFolder: (path) => statSync(path, { throwIfNoEntry: false })?.isDirectory() === true,
};

/**
 * The guard's paths. A folder is looked for when it's first asked for, since a check of shapes alone needs none. What asks
 * for one that can't be found gets folder-setting.ts's refusal as an error, and every entry point stops on it (hook.ts,
 * gh-hook.ts, index.ts, the release's cli.ts), so it blocks.
 */
export function realPaths(env: NodeJS.ProcessEnv = process.env): GuardPaths {
  let found: Folders | null = null;
  const folders = (): Folders => (found ??= foldersFrom(env, folderPorts));
  return {
    get realData() {
      return folders().realData;
    },
    get bankExports() {
      return folders().bankExports;
    },
    get control() {
      return folders().control;
    },
    allow: fileURLToPath(new URL("../../docs/guards/real-data-allow.json", import.meta.url)),
  };
}

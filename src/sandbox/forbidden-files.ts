import { lstatSync, readdirSync } from "node:fs";
import { join } from "node:path";

/** What `lstat` says an entry is. A link is never followed, so a broken link is still a "symlink". */
export type EntryKind = "file" | "directory" | "symlink" | "other";

export interface RootEntry {
  /** Relative to the repo root, with forward slashes, e.g. "config/vendor-aliases.json". */
  path: string;
  kind: EntryKind;
}

/**
 * Paths that hold real data or credentials. Each is refused in any form: file, folder, link or
 * broken link. Weakening this list is a one-way door (CLAUDE.md, door 12).
 */
export const FORBIDDEN_PATHS = [
  "config.json",
  "config/vendor-aliases.json",
  ".secrets",
  ".profiles",
  "downloads",
  "fixtures-private",
  "problem-reports",
] as const;

/** Any name at the repo root that starts with this is refused too (`.env`, `.env.local`, `.envrc`). */
export const FORBIDDEN_ROOT_PREFIX = ".env";

/**
 * The forbidden paths found among the entries, sorted. Names are compared ignoring case, because
 * macOS treats `Config.json` and `config.json` as one file. A `config` folder that is a link is
 * refused too: the alias file behind it would be real.
 */
export function findForbidden(entries: readonly RootEntry[]): string[] {
  return entries
    .map((e) => ({ path: normalise(e.path), kind: e.kind }))
    .filter(isForbidden)
    .map((e) => e.path)
    .sort();
}

function isForbidden({ path, kind }: RootEntry): boolean {
  const lower = path.toLowerCase();
  if ((FORBIDDEN_PATHS as readonly string[]).includes(lower)) return true;
  if (lower === "config" && kind === "symlink") return true;
  return !lower.includes("/") && lower.startsWith(FORBIDDEN_ROOT_PREFIX);
}

/** The two calls the wrapper makes. Neither follows a link or reads a file's contents. */
export interface GuardFs {
  readdir(path: string): string[];
  lstat(path: string): { isSymbolicLink(): boolean; isDirectory(): boolean; isFile(): boolean };
}

const NODE_FS: GuardFs = { readdir: (p) => readdirSync(p), lstat: (p) => lstatSync(p) };

export class SandboxRefusedError extends Error {
  constructor(readonly paths: readonly string[]) {
    super(
      `The sandbox won't run here: found ${paths.join(", ")}. ` +
        "These hold real data or credentials. Run the sandbox in its own worktree or in CI.",
    );
    this.name = "SandboxRefusedError";
  }
}

/**
 * Lists the repo root's entries, and the `config` folder's when it's a real folder, with `lstat`.
 * It never follows a link and never opens a file.
 */
export function listRootEntries(root: string, fs: GuardFs = NODE_FS): RootEntry[] {
  const entries: RootEntry[] = [];
  for (const name of fs.readdir(root)) {
    const kind = kindOf(fs.lstat(join(root, name)));
    entries.push({ path: name, kind });
    if (name.toLowerCase() === "config" && kind === "directory") {
      for (const inner of fs.readdir(join(root, name))) {
        entries.push({ path: `${name}/${inner}`, kind: kindOf(fs.lstat(join(root, name, inner))) });
      }
    }
  }
  return entries;
}

/** Throws `SandboxRefusedError`, naming the paths only, when a forbidden path exists at the root. */
export function guardRepoRoot(root: string, fs: GuardFs = NODE_FS): void {
  const found = findForbidden(listRootEntries(root, fs));
  if (found.length > 0) throw new SandboxRefusedError(found);
}

function kindOf(stats: ReturnType<GuardFs["lstat"]>): EntryKind {
  if (stats.isSymbolicLink()) return "symlink";
  if (stats.isDirectory()) return "directory";
  if (stats.isFile()) return "file";
  return "other";
}

function normalise(path: string): string {
  return path.replace(/^(\.\/)+/, "").replace(/\/+$/, "");
}

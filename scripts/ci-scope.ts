// Whether a PR needs CI's app checks (needsAppChecks): the sandbox run, the shots and the release dry run. They are
// skipped only when every path the PR changes is docs that they never read or pack: anything under docs/, and a .md
// file at the top or under .github/. A .md file anywhere else runs them: Vite copies src/app/web/public/ into the
// screens, the release packs launcher/ whole and scans both, and the release dry run parses CHANGES.md. The tests, the
// secret scan and the real-data shapes always run. Pure: the CI step, scripts/ci-scope-step.ts, lists the paths with
// DIFF_ARGS and writes the answer.

/** The folder whose files the app checks never read or pack. */
const DOCS = "docs/";

/** Top-level .md files the app checks read: the release dry run parses CHANGES.md. */
const READ_BY_APP_CHECKS = new Set(["CHANGES.md"]);

/** A name at the top the sandbox's guard refuses (src/sandbox/forbidden-files.ts, FORBIDDEN_ROOT_PREFIX), in any case. */
const GUARDED_ROOT_PREFIX = ".env";

/** A .md file the app checks never read or pack: at the top (not CHANGES.md, not a guarded name), or under .github/. */
const isDocsOnlyMd = (path: string): boolean => {
  if (!path.endsWith(".md")) return false;
  if (path.startsWith(".github/")) return true;
  return !path.includes("/") && !READ_BY_APP_CHECKS.has(path) && !path.toLowerCase().startsWith(GUARDED_ROOT_PREFIX);
};

const isNotApp = (path: string): boolean => path.startsWith(DOCS) || isDocsOnlyMd(path);

/**
 * True when the app checks must run: some changed path isn't docs they never read. An empty list means nothing changed,
 * so they're skipped.
 */
export const needsAppChecks = (paths: readonly string[]): boolean => paths.some((path) => !isNotApp(path));

/**
 * The git arguments that list a change's paths, before the two commits. `--no-renames` names both sides of a move, so
 * moving app code into docs/ still names its old path. `-z` keeps names unquoted, so an odd name can't hide a prefix.
 */
export const DIFF_ARGS = ["diff", "--name-only", "-z", "--no-renames"] as const;

/** The paths in `git diff --name-only -z` output. */
export const pathsFromDiff = (nameOnlyZ: string): string[] => nameOnlyZ.split("\0").filter((p) => p !== "");

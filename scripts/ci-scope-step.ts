// npm run ci:scope [-- --commit <merge commit>]
//
// CI's scope step, in the Checks job on a PR. On a PR, CI checks out the PR's merge commit, so HEAD^1 is its base: this
// lists the paths between them and appends app=true or app=false to $GITHUB_OUTPUT. The app checks run unless it wrote
// app=false, so a failure here runs them. --commit names another merge commit in place of HEAD, to see what the rule
// says of a PR already merged. A thin entry point: needsAppChecks (ci-scope.ts) is the rule.

import { execFileSync } from "node:child_process";
import { appendFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { DIFF_ARGS, needsAppChecks, pathsFromDiff } from "./ci-scope";

const git = (...args: string[]) => execFileSync("git", args, { encoding: "utf8", maxBuffer: 1 << 26 });

try {
  const { values: args } = parseArgs({ options: { commit: { type: "string", default: "HEAD" } } });
  const commit = args.commit!;
  const output = process.env.GITHUB_OUTPUT;
  if (!output) throw new Error("GITHUB_OUTPUT isn't set: this runs as a step in CI.");
  const paths = pathsFromDiff(git(...DIFF_ARGS, `${commit}^1`, commit));
  const app = needsAppChecks(paths);
  appendFileSync(output, `app=${app}\n`);
  console.log(
    app
      ? `app=true: ${paths.length} changed paths, some outside docs. The app checks run.`
      : `app=false: ${paths.length} changed paths, all docs. The app checks are skipped.`,
  );
} catch (err) {
  console.error(err instanceof Error ? err.message : err);
  process.exitCode = 1;
}

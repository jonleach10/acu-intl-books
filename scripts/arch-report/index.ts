// `npm run arch:report`: prints the architecture page's numbers as one JSON object. Run it in a checkout that is
// on `main`. Paths and counts only; it reads source and runs nothing but `git rev-parse`.

import { execFileSync } from "node:child_process";
import { REPO_ROOT } from "../../tests/helpers/source-imports";
import { ALLOWED_EDGES, FROZEN } from "../../tests/import-boundaries-list";
import { archReport } from "./report";

const commit = execFileSync("git", ["rev-parse", "--short", "HEAD"], { cwd: REPO_ROOT, encoding: "utf8" }).trim();
console.log(
  JSON.stringify(archReport({ root: REPO_ROOT, commit, allowedEdges: ALLOWED_EDGES, frozenReason: FROZEN }), null, 2),
);

// Only the admin changes a filled cell (#52 §5.1, stories 19 and 20). The write path takes that choice as an
// AdminOverwrite, and only the app's request handlers may build one: no module outside src/app/ imports
// `adminOverwrite` as a value, and nothing under src/tools/ or src/shared/ imports the app, so no tool can reach
// one that does. Type-only imports can't build one, so they stay allowed. Reads source; runs nothing.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { namesGoogleapis, REPO_ROOT as ROOT, sourceFiles, valueImports } from "./helpers/source-imports";

const OUTSIDE_THE_APP = [
  ...sourceFiles("src/tools"),
  ...sourceFiles("src/shared"),
  ...sourceFiles("src/sandbox"),
].filter((f) => f !== "src/shared/write-path/admin-overwrite.ts");

/** A JS or TS file extension, which moduleResolution "bundler" lets an import name. */
const EXTENSION = String.raw`(\.[cm]?[jt]sx?)?`;

/** True for a specifier naming the admin-overwrite module, with or without an extension. */
function namesOverwrite(specifier: string): boolean {
  return new RegExp(`(^|/)admin-overwrite${EXTENSION}$`).test(specifier);
}

/** True for a specifier into the app's folder, or naming a module called app. */
function namesApp(specifier: string): boolean {
  return new RegExp(`(^|/)app(/|${EXTENSION}$)`).test(specifier);
}

describe("the admin's overwrite", () => {
  it("is built only in the app", () => {
    const offenders = OUTSIDE_THE_APP.filter((f) =>
      valueImports(readFileSync(join(ROOT, f), "utf8")).some(namesOverwrite),
    );
    expect(offenders).toEqual([]);
  });

  it("can't be reached through the app from a tool or a shared module", () => {
    const offenders = [...sourceFiles("src/tools"), ...sourceFiles("src/shared")].filter((f) =>
      valueImports(readFileSync(join(ROOT, f), "utf8")).some(namesApp),
    );
    expect(offenders).toEqual([]);
  });

  it("is named by an import with or without an extension", () => {
    for (const s of [
      "../shared/write-path/admin-overwrite",
      "../shared/write-path/admin-overwrite.js",
      "./admin-overwrite.ts",
      "./admin-overwrite.mjs",
    ]) {
      expect(namesOverwrite(s)).toBe(true);
    }
    expect(namesOverwrite("./not-admin-overwrite-notes")).toBe(false);
    expect(namesApp("../../app/server/app.js")).toBe(true);
    expect(namesApp("../app.js")).toBe(true);
    expect(namesApp("../amazon/session")).toBe(false);
  });

  it("is caught when a tool imports it, or re-exports it", () => {
    expect(valueImports('import { adminOverwrite } from "../../shared/write-path/admin-overwrite";')).toEqual([
      "../../shared/write-path/admin-overwrite",
    ]);
    expect(valueImports('export { adminOverwrite } from "./admin-overwrite";')).toEqual(["./admin-overwrite"]);
    expect(valueImports('const m = await import("../write-path/admin-overwrite");')).toEqual([
      "../write-path/admin-overwrite",
    ]);
    expect(valueImports('import type { AdminOverwrite } from "./admin-overwrite";')).toEqual([]);
  });
});

// Support's repair (#52c Q-C1) is the second way past never-overwrite. The write path takes one, and nothing here builds it.
describe("support's repair", () => {
  it("is built nowhere", () => {
    const offenders = [...sourceFiles("src"), ...sourceFiles("scripts")]
      .filter((f) => f !== "src/shared/write-path/support-repair.ts")
      .filter((f) => valueImports(readFileSync(join(ROOT, f), "utf8")).some(namesRepair));
    expect(offenders).toEqual([]);
  });

  it("is named by an import with or without an extension", () => {
    expect(namesRepair("../../shared/write-path/support-repair")).toBe(true);
    expect(namesRepair("./support-repair.js")).toBe(true);
    expect(namesRepair("./support-repair-notes")).toBe(false);
  });
});

/** True for a specifier naming the support-repair module, with or without an extension. */
function namesRepair(specifier: string): boolean {
  return new RegExp(`(^|/)support-repair${EXTENSION}$`).test(specifier);
}

// Every tool that writes goes through the one write path and is logged first (#52c, architecture.md invariant 11).
// A tool's entry point is one of two things: a run that only reads (its lock says `readOnly: true`), or a run on the
// path: it opens its ports with `realPorts` and wraps them with `logRun`. And nowhere in a tool is a Google class built,
// or googleapis loaded, past the path, except in a reading entry point. Reads source; runs nothing.

/** A Google class built for a run, or the sign-in that comes before one. */
const BUILDS_GOOGLE = /\bnew\s+(Sheets|Gmail)\s*\(|\bSharedDrive\s*\.\s*open\s*\(|\bgetAuthClient\s*\(/;

/** The run lock's options: the object `cliRunLocked` takes second, a template's `${…}` allowed inside it. */
const LOCK_OPTIONS = /\bcliRunLocked\s*\(\s*[\w.]+\s*,\s*\{((?:[^{}]|\$\{[^{}]*\})*)\}/;

/** True when the run lock's options say the run only reads: `readOnly: true` in that object, nowhere else. */
function readsOnly(source: string): boolean {
  const options = LOCK_OPTIONS.exec(source)?.[1];
  return options !== undefined && /\breadOnly\s*:\s*true\b/.test(options);
}

/** Why an entry point that may write isn't on the path, or null when it is. */
function offThePath(source: string): string | null {
  const imports = valueImports(source);
  if (!/\bcliRunLocked\s*\(/.test(source)) return "it takes no run lock";
  if (!imports.some((s) => /(^|\/)write-path\/cli(\.[cm]?[jt]s)?$/.test(s)) || !/\blogRun\s*\(/.test(source))
    return "it doesn't call logRun";
  if (!imports.some((s) => /(^|\/)real-ports(\.[cm]?[jt]s)?$/.test(s)) || !/\brealPorts\s*\(/.test(source))
    return "it doesn't open its ports with realPorts";
  if (BUILDS_GOOGLE.test(source)) return "it builds a Google class itself";
  if (imports.some(namesGoogleapis)) return "it loads googleapis";
  return null;
}

const ENTRY_POINTS = sourceFiles("src/tools").filter((f) => /^src\/tools\/[^/]+\/index\.ts$/.test(f));

describe("every tool that writes", () => {
  it("is tool-setup alone: the app is how everything else here writes to a program's data", () => {
    expect(ENTRY_POINTS).toEqual(["src/tools/tool-setup/index.ts"]);
  });

  it("is on the write path, or only reads", () => {
    const offenders = ENTRY_POINTS.map((f) => ({ f, source: readFileSync(join(ROOT, f), "utf8") }))
      .filter(({ source }) => !readsOnly(source))
      .map(({ f, source }) => [f, offThePath(source)])
      .filter(([, why]) => why !== null);
    expect(offenders).toEqual([]);
  });

  it("builds no Google class outside a reading entry point", () => {
    const offenders = sourceFiles("src/tools").filter((f) => {
      const source = readFileSync(join(ROOT, f), "utf8");
      if (ENTRY_POINTS.includes(f) && readsOnly(source)) return false;
      return BUILDS_GOOGLE.test(source) || valueImports(source).some(namesGoogleapis);
    });
    expect(offenders).toEqual([]);
  });

  it("is told apart by the matchers", () => {
    const path = [
      'import { realPorts } from "../../shared/real-ports";',
      'import { logRun, runLogged } from "../../shared/write-path/cli";',
      "await cliRunLocked(config, { tool: 't', what, readOnly: dryRun, production }, async (run) => {",
      "  const logging = logRun(realPorts(config), run, opts);",
    ].join("\n");
    expect(readsOnly(path)).toBe(false);
    expect(offThePath(path)).toBeNull();

    const reads =
      "await cliRunLocked(config, { tool: 't', what: 'Check', readOnly: true, production }, async () => {});";
    expect(readsOnly(reads)).toBe(true);
    expect(readsOnly("await cliRunLocked(config, { tool: 't', readOnly: !writes }, body);")).toBe(false);
    // Only the lock's own options count: a `readOnly: true` elsewhere in the file doesn't make a writing run read only.
    expect(readsOnly(`${path}\nconst probe = { readOnly: true };`)).toBe(false);
    expect(readsOnly("await cliRunLocked(config, { tool: 't', what }, async () => run({ readOnly: true }));")).toBe(
      false,
    );
    expect(readsOnly("await cliRunLocked(config, { tool: `t ${command}`, what, readOnly: true }, body);")).toBe(true);
    expect(
      readsOnly("await cliRunLocked(\n  program,\n  { tool: 't', readOnly: true, production: args.production! },\n);"),
    ).toBe(true);

    expect(offThePath(path.replace("logRun(realPorts(config), run, opts)", "realPorts(config)"))).toBe(
      "it doesn't call logRun",
    );
    expect(offThePath(path.replace("logRun(realPorts(config), run, opts)", "logRun(ports, run, opts)"))).toBe(
      "it doesn't open its ports with realPorts",
    );
    expect(offThePath(`${path}\nconst sheets = new Sheets(auth, id);`)).toBe("it builds a Google class itself");
    expect(offThePath(`${path}\nconst drive = await SharedDrive.open(auth, name);`)).toBe(
      "it builds a Google class itself",
    );
    expect(offThePath(`${path}\nconst auth = await getAuthClient();`)).toBe("it builds a Google class itself");
    for (const load of [
      'import { google } from "googleapis";',
      'import { sheets } from "googleapis/build/src/apis/sheets/index.js";',
      'import { sheets_v4 } from "googleapis/build/src/apis/sheets/v4";',
      'import { drive, type drive_v3 } from "googleapis/build/src/apis/drive";',
      'const { drive } = await import("googleapis/build/src/apis/drive/index.js");',
      'export { gmail } from "googleapis/build/src/apis/gmail/index.js";',
      'import { getAPI } from "googleapis-common";',
      'import { sheets } from "@googleapis/sheets";',
      'import { google } from "GoogleAPIs";',
      'import { google } from "../../../node_modules/googleapis/build/src/index.js";',
    ])
      expect(offThePath(`${load}\n${path}`), load).toBe("it loads googleapis");
    // Types alone build nothing, whole package or one API.
    for (const types of [
      'import type { sheets_v4 } from "googleapis";',
      'import type { sheets_v4 } from "googleapis/build/src/apis/sheets/v4";',
    ])
      expect(offThePath(`${types}\n${path}`), types).toBeNull();
    expect(namesGoogleapis("../../shared/googleapis-notes")).toBe(false);
    expect(offThePath("const x = 1;")).toBe("it takes no run lock");
    expect(BUILDS_GOOGLE.test('import type { sheets_v4 } from "googleapis";')).toBe(false);
  });
});

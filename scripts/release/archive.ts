// Builds a release archive (#78, plan 78 §4.1): the bundled server, the built screens and production node_modules,
// with release.json and changes.json, in acu-intl-books-<version>.tar.gz under one top folder. It builds from git, so
// nothing outside git (config.json, downloads/, .secrets/) can get in, and checks every file before it packs
// (check.ts). A dry run builds from HEAD and carries no OAuth client. A published release (publish.ts) builds from
// production's commit before it's tagged, carries the app's client, is checked against the real-data lists too, and
// gives its install.sh. A rehearsal (rehearse.ts) builds from HEAD, and carries the test account's client,
// rehearsal.json and a launcher of its own.

import { isUtf8 } from "node:buffer";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, relative, sep } from "node:path";
import { gunzipSync } from "node:zlib";
import { REHEARSAL_FILE, rehearsalText } from "../../src/app/server/rehearsal";
import { APP_ID } from "../../src/shared/app-name";
import type { TermIndex } from "../guard/lists";
import { type ArchiveFile, checkArchive, checkPacked } from "./check";
import { changesJson, entryFor, parseChanges, releaseJson } from "./notes";
import { archiveName, type RehearsalBuild, rehearsalLauncher, withMadeUpEntry, withVersion } from "./rehearsal";

export interface BuildOptions {
  /** The repo to build from, through git archive. */
  root: string;
  /** What to build: HEAD for a dry run, the checked commit to publish. git is asked once which commit that is. */
  commit: string;
  /** Where the archive and the published release.json go. A rehearsal's go in a folder there named for its version. */
  out: string;
  log: (line: string) => void;
  /**
   * For a release to publish: the app's OAuth client, as its file's text, and the real-data lists our own files are
   * checked against. Without it the build is a dry run's.
   */
  publish?: { oauthClient: string; lists: TermIndex };
  /** For a rehearsal, which is never published: never given with `publish`. */
  rehearsal?: RehearsalBuild;
}

/** The commands a build runs. `run` shows their output; `read` returns it. */
export interface BuildShell {
  run(command: string, args: string[], cwd: string, env?: Record<string, string>): void;
  read(command: string, args: string[], cwd: string): string;
}

export interface BuiltRelease {
  version: string;
  /** The commit it was built from. */
  commit: string;
  node: string;
  notes: string[];
  archive: string;
  releaseJson: string;
  /** The commit's own install.sh, beside the archive, a rehearsal's under its own names; null in a dry run. */
  installScript: string | null;
  files: number;
  bytes: number;
  sha256: string;
}

/** Thrown when the archive's check finds something; it names each path and why, never a value. */
export class ReleaseRefusedError extends Error {
  constructor(readonly findings: readonly { path: string; why: string }[]) {
    super(
      `The release check refused ${findings.length} file(s):\n${findings.map((f) => `  ${f.path}: ${f.why}`).join("\n")}`,
    );
    this.name = "ReleaseRefusedError";
  }
}

const STEPS = 6;

/** Builds, checks and packs a release from one commit. The staging folder is removed afterwards, whatever happens. */
export function buildRelease(opts: BuildOptions, shell: BuildShell = realShell): BuiltRelease {
  if (opts.commit.startsWith("-")) throw new Error("That isn't a commit or a tag to build from.");
  const { publish, rehearsal } = opts;
  if (publish && rehearsal) throw new Error("A rehearsal is never published.");
  const { run } = shell;
  const staging = mkdtempSync(join(tmpdir(), `${APP_ID}-release-`));
  try {
    const step = (n: number, what: string): void => opts.log(`${n}/${STEPS} ${what}`);

    step(1, `Exporting ${opts.commit} with git archive`);
    // The commit, not the ref, goes to git archive: a ref that moves meanwhile changes nothing.
    const commit = shell.read("git", ["rev-parse", "--verify", `${opts.commit}^{commit}`], opts.root).trim();
    const src = join(staging, "src");
    mkdirSync(src);
    run("git", ["archive", "--format=tar", "-o", join(staging, "src.tar"), commit], opts.root);
    run("tar", ["-xf", join(staging, "src.tar"), "-C", src], staging);

    const own = (JSON.parse(readFileSync(join(src, "package.json"), "utf8")) as { version: string }).version;
    const version = rehearsal?.as ?? own;
    let entries = parseChanges(readFileSync(join(src, "CHANGES.md"), "utf8"));
    if (version !== own) {
      // Before the builds: the server takes the version it shows from package.json.
      for (const file of ["package.json", "package-lock.json"])
        writeFileSync(join(src, file), withVersion(readFileSync(join(src, file), "utf8"), version));
      entries = withMadeUpEntry(entries, version);
    }
    const notes = entryFor(entries, version).notes;
    const node = readFileSync(join(src, "release/node-version"), "utf8").trim();
    const major = readFileSync(join(src, ".nvmrc"), "utf8").trim();
    if (node.split(".")[0] !== major)
      throw new Error(`release/node-version (${node}) isn't .nvmrc's major (${major}).`);
    const installSource = join(src, "launcher/install.sh");
    if (publish) {
      if (!existsSync(installSource)) throw new Error("There is no launcher/install.sh to publish.");
      // A checkout's own settings (info/attributes, line endings) can change what git archive writes, and git status
      // doesn't show it. The one script a Mac runs before any check of its own is compared with the commit's.
      const committed = shell.read("git", ["cat-file", "blob", `${commit}:launcher/install.sh`], opts.root);
      if (readFileSync(installSource, "utf8") !== committed)
        throw new Error(
          "git exported another launcher/install.sh than the commit's. Look at this checkout's git settings.",
        );
    }
    // Read before the long steps: a launcher that can't be kept apart from the real app's stops the build here.
    const launcher = rehearsal ? rehearsalLauncher(launcherTexts(join(src, "launcher"))) : null;

    step(2, "Building the screens and the server");
    // The builds need the dev dependencies whatever the shell's NODE_ENV, and always build for production (childEnv).
    run("npm", ["ci", "--include=dev", "--ignore-scripts", "--no-audit", "--no-fund"], src);
    const production = { NODE_ENV: "production" };
    run("npx", ["vite", "build", "--config", "scripts/release/vite.screens.config.ts"], src, production);
    run("npm", ["run", "app:build-server"], src, production);

    step(3, "Installing production node_modules");
    const top = `${APP_ID}-${version}`;
    const pkg = join(staging, "pkg", top);
    mkdirSync(pkg, { recursive: true });
    cpSync(join(src, "dist/server"), join(pkg, "server"), { recursive: true });
    cpSync(join(src, "dist/app"), join(pkg, "screens"), { recursive: true });
    if (existsSync(join(src, "launcher"))) cpSync(join(src, "launcher"), join(pkg, "launcher"), { recursive: true });
    for (const [name, text] of Object.entries(launcher ?? {})) writeFileSync(join(pkg, "launcher", name), text);
    for (const file of ["package.json", "package-lock.json"]) cpSync(join(src, file), join(pkg, file));
    run("npm", ["ci", "--omit=dev", "--ignore-scripts", "--no-audit", "--no-fund"], pkg);
    writeFileSync(join(pkg, "release.json"), releaseJson({ version, node, notes }));
    writeFileSync(join(pkg, "changes.json"), changesJson(entries));
    // Only now, after the last command whose output is shown: npm and vite never run beside the client.
    const carried = publish ?? rehearsal;
    if (carried) writeFileSync(join(pkg, "oauth-client.json"), carried.oauthClient);
    if (rehearsal) writeFileSync(join(pkg, REHEARSAL_FILE), rehearsalText(rehearsal.myDriveFolderName));

    step(4, "Checking every file");
    const files = listFiles(pkg);
    const findings = checkArchive(
      files,
      publish
        ? { publish: true, lists: publish.lists }
        : rehearsal
          ? { publish: false, rehearsal: true, lists: rehearsal.lists }
          : { publish: false },
    );
    if (findings.length > 0) throw new ReleaseRefusedError(findings);

    step(5, "Packing");
    const out = rehearsal ? join(opts.out, version) : opts.out;
    mkdirSync(out, { recursive: true });
    const archive = join(out, archiveName(version, rehearsal !== undefined));
    // No macOS metadata or extended attributes in the archive (as the #16 kit): nothing to quarantine or ._ files.
    const noMetadata = process.platform === "darwin" ? ["--no-mac-metadata", "--no-xattrs"] : ["--no-xattrs"];
    // No owner either: ids 0 and no names, on bsdtar and GNU tar alike, so a public archive names nobody.
    const noOwner = ["--owner=0", "--group=0", "--numeric-owner"];
    run("tar", [...noMetadata, ...noOwner, "-czf", archive, "-C", join(staging, "pkg"), top], staging, {
      COPYFILE_DISABLE: "1",
    });
    const owners = checkPacked(gunzipSync(readFileSync(archive)));
    if (owners.length > 0) throw new ReleaseRefusedError(owners);

    step(6, "Writing release.json with the archive's checksum");
    const sha256 = createHash("sha256").update(readFileSync(archive)).digest("hex");
    const published = join(out, "release.json");
    writeFileSync(published, releaseJson({ version, node, notes, sha256 }));
    // The same file the archive holds in launcher/, so the check above has read it.
    const installScript = carried ? join(out, "install.sh") : null;
    if (installScript !== null) cpSync(join(pkg, "launcher/install.sh"), installScript);

    return {
      version,
      commit,
      node,
      notes,
      archive,
      releaseJson: published,
      installScript,
      files: files.length,
      bytes: statSync(archive).size,
      sha256,
    };
  } finally {
    rmSync(staging, { recursive: true, force: true });
  }
}

/** The texts of launcher/'s files, by name; none when there is no folder. Throws at anything but a text file. */
function launcherTexts(dir: string): Record<string, string> {
  if (!existsSync(dir)) return {};
  return Object.fromEntries(
    readdirSync(dir, { withFileTypes: true }).map((entry) => {
      const bytes = entry.isFile() ? readFileSync(join(dir, entry.name)) : null;
      if (bytes === null || !isUtf8(bytes))
        throw new Error(`launcher/${entry.name} isn't a text file, so a rehearsal can't change the names in it.`);
      return [entry.name, bytes.toString("utf8")];
    }),
  );
}

/** Every file and link under the folder, relative to it with forward slashes. A link is listed, never followed. */
function listFiles(dir: string): ArchiveFile[] {
  const files: ArchiveFile[] = [];
  const walk = (at: string): void => {
    for (const name of readdirSync(at)) {
      const full = join(at, name);
      const path = relative(dir, full).split(sep).join("/");
      const stats = lstatSync(full);
      if (stats.isSymbolicLink()) files.push({ path, link: readlinkSync(full), read: () => new Uint8Array() });
      else if (stats.isDirectory()) walk(full);
      else files.push({ path, read: () => readFileSync(full) });
    }
  };
  walk(dir);
  return files;
}

/**
 * The environment a build command runs in: the caller's, without its NODE_ENV, plus the step's own values. Vite takes
 * NODE_ENV from its environment, so a shell's NODE_ENV=development would pack React's development build, and npm's
 * omit follows NODE_ENV=production; each step sets what it needs instead. The release never downloads a browser: the
 * launcher fetches Chromium on the Mac (78c). git exports the commit's own files, never this checkout's stand-in for one
 * (git replace), which a push wouldn't send.
 */
export function childEnv(parent: NodeJS.ProcessEnv, own: Record<string, string> = {}): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...parent, PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD: "1", GIT_NO_REPLACE_OBJECTS: "1" };
  delete env.NODE_ENV;
  return { ...env, ...own };
}

/** Arguments go as a list, never through a shell. */
const realShell: BuildShell = {
  run(command, args, cwd, env = {}) {
    execFileSync(command, args, { cwd, stdio: ["ignore", "inherit", "inherit"], env: childEnv(process.env, env) });
  },
  read(command, args, cwd) {
    return execFileSync(command, args, {
      cwd,
      stdio: ["ignore", "pipe", "inherit"],
      env: childEnv(process.env),
      encoding: "utf8",
    });
  },
};

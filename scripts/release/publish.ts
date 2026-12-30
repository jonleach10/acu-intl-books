// npm run release -- --publish: publishes a release from the app's one public repo, which holds the code, the production
// branch, the version's tag and the release. What is published can't be taken back, so everything that can be checked is
// checked first, and every failure says what is public now and what to do about it.
//
// The order, and what a try that stops at each step leaves. The commit itself is public before any of this: support
// pushed production.
//
//   | Step                                  | Public once done  | Stopped here, it leaves | The next try       |
//   | ------------------------------------- | ----------------- | ----------------------- | ------------------ |
//   | 1. The checks                         | nothing new       | nothing                 | starts over        |
//   | 2. Build that commit, check the files | nothing new       | nothing                 | starts over        |
//   | 3. Support types the version          | nothing new       | nothing                 | starts over        |
//   | 4. Push the tag v<version> to origin  | the tag alone     | nothing, or the tag     | goes on with it    |
//   | 5. gh uploads three files to a draft  | the tag alone     | the tag, maybe a draft  | wants no draft     |
//   | 6. gh makes the draft public          | the whole release | the whole release       | refuses: published |
//   | 7. Read release.json back             | the whole release | the whole release       | refuses: published |
//
// Step 3 is the last stop (#693): it says what goes where, and only the version, typed out, goes on. No flag skips it.
//
// Only support can see a draft. A tag with no release means a try that stopped, never a version that was published. A
// tag that was public is never used for other code: with one on another commit, the app needs a new version. Another run
// can change all of this meanwhile, so each failure asks what is there (publicNow).
//
// The checks refuse in this order: no repo named; no terminal to ask in; an origin that isn't that repo; a dirty tree;
// a branch other than production; a head that isn't origin's production; a gh account that can't publish; a version with
// a release, a draft or a tag on another commit; no OAuth client, the command line's, or one that can't be compared with
// it. Then: a version that isn't CHANGES.md's newest; an install.sh for another repo; real-data lists that can't be read.
//
// It never removes a tag or a release: it gives the commands. git, gh, the build, the disk, the network and support's
// answer are ports.

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { APP_ID, APP_NAME } from "../../src/shared/app-name";
import type { TermIndex } from "../guard/lists";
import type { BuildOptions, BuiltRelease } from "./archive";
import { entryFor, parseChanges, VERSION } from "./notes";
import { type AppClient, appClient } from "./oauth-client";

export interface PublishLists {
  /** Null when a list can't be read. */
  index: TermIndex | null;
  problems: string[];
  warnings: string[];
}

export interface PublishPorts {
  /** The checkout to publish from. */
  root: string;
  /** git in that checkout, returning stdout; it throws when git fails. Arguments never go through a shell. */
  git(args: readonly string[]): Promise<string>;
  /** The GitHub command line, likewise. */
  gh(args: readonly string[]): Promise<string>;
  /** The text of the app's OAuth client file, or null when it can't be read. */
  readClient(): Promise<string | null>;
  /** The text of the command line's own client file, or null. Compared with, and never shown. */
  commandLineClient(): Promise<string | null>;
  lists(): Promise<PublishLists>;
  build(opts: BuildOptions): BuiltRelease;
  /** A public address's text, asked with no sign-in; it throws on any answer but 200. */
  fetchPublic(url: string): Promise<string>;
  wait(ms: number): Promise<void>;
  /** Whether a person can be asked: both ends of this command are a terminal. */
  canAsk(): boolean;
  /** What support types once they see the question, or null when nobody can or does. */
  ask(question: string): Promise<string | null>;
  log(line: string): void;
}

const REPO = /^[A-Za-z0-9][A-Za-z0-9-]*\/[A-Za-z0-9_][A-Za-z0-9._-]*$/;
const COMMIT = /^[0-9a-f]{40,64}$/;
const PRODUCTION = "refs/heads/production";
/** Of this run alone: another one may have. */
const NOTHING_DONE = "This run tagged and published nothing.";
const READ_BACK_TRIES = 6;
const READ_BACK_WAIT_MS = 5000;

/** Publishes the checked-out production commit to its own public repo. Throws with what is public when it can't. */
export async function publishRelease(repo: string | null, ports: PublishPorts): Promise<void> {
  if (repo === null) throw new Error("No releases repo is set yet, so nothing can be published.");
  if (!REPO.test(repo)) throw new Error("The releases repo's name isn't a repo's name (owner/name).");
  // Now, and not after a build of some minutes.
  if (!ports.canAsk())
    throw new Error(
      `Publishing asks a last question, so it has to run in a terminal, with nothing piped in or out.\n${NOTHING_DONE}`,
    );

  const source = await before(() => checkSource(repo, ports));
  const client = await before(() => readClient(ports));
  // From here on the client is in hand, so everything shown goes through its hide.
  const quiet: PublishPorts = {
    ...ports,
    ask: (question) => ports.ask(client.hide(question)),
    log: (line) => ports.log(client.hide(line)),
  };
  try {
    const lists = await before(() => checkTheRest(repo, source, quiet));
    const out = await before(async () => mkdtempSync(join(tmpdir(), `${APP_ID}-publish-`)));
    try {
      await release(repo, source, client, lists, out, quiet);
    } finally {
      rmSync(out, { recursive: true, force: true });
    }
  } catch (err) {
    // No cause: the error as it came could still show the client.
    // eslint-disable-next-line preserve-caught-error
    throw new Error(client.hide(messageOf(err)));
  }
}

interface Source {
  head: string;
  version: string;
  tag: string;
  tagRef: string;
  /** Whether origin has the tag already, on this head, from a try that stopped. */
  tagged: boolean;
  /** Whether the repo has an earlier release, to go back to. */
  earlier: boolean;
}

/** The checks that make this a real release, in the order they refuse. */
async function checkSource(repo: string, ports: PublishPorts): Promise<Source> {
  await checkOrigin(repo, ports);

  const status = await ports.git(["--no-optional-locks", "status", "--porcelain", "--untracked-files=all"]);
  const changed = status.split("\n").filter(Boolean).length;
  // Counted, not named: a file's name can hold a person's.
  if (changed > 0)
    throw new Error(`${changed === 1 ? "1 file isn't" : `${changed} files aren't`} committed. See git status.`);

  const branch = await ports.git(["symbolic-ref", "HEAD"]).catch(() => "");
  if (branch.trim() !== PRODUCTION) throw new Error("A release is published with this checkout on production.");

  const head = (await ports.git(["rev-parse", "--verify", "HEAD^{commit}"])).trim();
  if (!COMMIT.test(head)) throw new Error("git named no commit for HEAD.");
  if ((await onOrigin(PRODUCTION, ports)) !== head)
    throw new Error("This checkout's production isn't origin's. Pull or push it first, as a release does.");

  const version = versionIn(await fileAt(head, "package.json", ports));
  const tag = `v${version}`;
  const tagRef = `refs/tags/${tag}`;
  const named = { head, version, tag, tagRef };
  // Before the drafts: GitHub lists them only to an account that may write. This is the account's right. A token with
  // narrower rights may pass here and still be refused at the upload.
  const push = await ports.gh([
    ...["api", "--hostname", "github.com", `repos/${repo}`],
    ...["--jq", ".permissions.push"],
  ]);
  if (push.trim() !== "true")
    throw new Error(
      `gh is signed in as an account that can't publish to github.com/${repo}. Sign in with one that can.`,
    );
  const found = await releases(repo, tag, ports);
  switch (found.release) {
    case "draft":
      throw new Error(`${aDraft(repo, tag)}\nThen run this command again.`);
    case "published":
      throw new Error(`${version} is already published. Give package.json and CHANGES.md a new version.`);
  }
  const there = await onOrigin(tagRef, ports);
  if (there !== null && there !== head) throw new Error(tagElsewhere(named));
  const here = await tagHere(tagRef, ports);
  if (here !== null && here !== head)
    throw new Error(
      `${tag} is a tag in this checkout, and isn't the plain tag of ${head.slice(0, 12)} that this would make. ` +
        `No release of it is public.\nRemove it here, then run this command again:\n  git tag -d ${tag}`,
    );
  return { ...named, tagged: there !== null, earlier: found.others };
}

/**
 * Refuses unless origin is that repo on GitHub, both where git reads it from and everywhere it pushes to. An https
 * address with an account in it is refused too: the account can be a token, and git's own errors show it.
 */
async function checkOrigin(repo: string, ports: PublishPorts): Promise<void> {
  const urls: (URL | null)[] = [];
  for (const which of [[], ["--push"]]) {
    const printed = await ports.git(["remote", "get-url", ...which, "--all", "origin"]).catch(() => "");
    // No address counts as another repo's.
    urls.push(...printed.trim().split("\n").map(addressOf));
  }
  if (urls.some((url) => url?.protocol === "https:" && (url.username !== "" || url.password !== "")))
    throw new Error("origin's address has an account or a token in it. Take it out: git asks for a sign-in by itself.");
  if (!urls.every((url) => url !== null && githubRepo(url) === repo.toLowerCase()))
    throw new Error(`This checkout's origin isn't github.com/${repo}, the one repo the app is published from.`);
}

/** An address git takes, as a URL: ssh's short form, host:path, too. Null for any other, such as a folder. */
function addressOf(address: string): URL | null {
  try {
    return new URL(address.includes("://") ? address : address.replace(/^([^/:]+):/, "ssh://$1/"));
  } catch {
    return null;
  }
}

/** The owner/name, in lower case, of the GitHub repo at an address by https or ssh. Null for any other place. */
function githubRepo(url: URL): string | null {
  if (!["https:", "ssh:"].includes(url.protocol) || url.hostname.toLowerCase() !== "github.com") return null;
  return url.pathname
    .replace(/^\//, "")
    .replace(/(\.git)?\/?$/, "")
    .toLowerCase();
}

/** The app's own client. A release makes it public, so it is never the command line's, whatever its file is called. */
async function readClient(ports: PublishPorts): Promise<AppClient> {
  const text = await ports.readClient();
  if (text === null) throw new Error("The app's OAuth client can't be read from support's secrets folder.");
  const client = appClient(text);
  if (client === null) throw new Error("The app's OAuth client file isn't a Desktop client's, as Google gives it.");
  const commandLines = appClient((await ports.commandLineClient()) ?? "");
  if (commandLines === null)
    throw new Error(
      "The command line's OAuth client can't be read, so the app's can't be told from it. A release makes its client public.",
    );
  if (commandLines.id === client.id)
    throw new Error(
      "The app's OAuth client file holds the command line's client, and a release makes its client public. Put the app's own there.",
    );
  return client;
}

/** What else would only show once the release is public, or not at all. Returns the real-data lists. */
async function checkTheRest(repo: string, { head, version }: Source, ports: PublishPorts): Promise<TermIndex> {
  const entries = parseChanges(await fileAt(head, "CHANGES.md", ports));
  entryFor(entries, version);
  if (entries[0]!.version !== version)
    throw new Error(`CHANGES.md's newest version is ${entries[0]!.version}, and package.json's is ${version}.`);

  const install = await fileAt(head, "launcher/install.sh", ports);
  if (!install.includes(`:-https://github.com/${repo}/releases}`))
    throw new Error(`launcher/install.sh doesn't download from github.com/${repo}, so no Mac could install this.`);

  return usableLists(ports);
}

/** The real-data lists, or why a build can't be checked against them. A rehearsal's check asks for them here too. */
export async function usableLists(ports: Pick<PublishPorts, "lists" | "log">): Promise<TermIndex> {
  const { index, problems, warnings } = await ports.lists();
  if (index === null) throw new Error(`The real-data lists can't be read: ${problems.join(" ")}`);
  if (index.size === 0) throw new Error("The real-data lists hold nothing, so they were read from the wrong place.");
  for (const warning of warnings) ports.log(warning);
  return index;
}

/**
 * The build, then the last question, then the writes, in order. Each failure says what is public now, but for a stop at
 * the question: that one says only that this run did nothing.
 */
async function release(
  repo: string,
  source: Source,
  client: AppClient,
  lists: TermIndex,
  out: string,
  ports: PublishPorts,
): Promise<void> {
  const { head, version, tag, tagRef } = source;

  const notReady = async (): Promise<string> =>
    `The release isn't ready. ${NOTHING_DONE}\n${await publicNow(repo, source, false, ports)}`;
  const checkProduction = async (): Promise<void> => {
    if ((await onOrigin(PRODUCTION, ports)) !== head)
      throw new Error("origin's production isn't at the commit that was built any more.");
  };

  if (source.tagged) ports.log(`${tag} is on origin already, on this commit, with no release. This goes on with it.`);
  const built = await orElse(async () => {
    // The commit, never a ref: nothing can move under it, and a first try has no tag yet.
    const result = ports.build({
      root: ports.root,
      commit: head,
      out,
      log: ports.log,
      publish: { oauthClient: client.text, lists },
    });
    if (result.commit !== head) throw new Error("The build isn't from the commit that was checked.");
    if (result.version !== version) throw new Error(`The build's version isn't ${version}.`);
    if (result.installScript === null) throw new Error("The build gave no install.sh.");
    await checkProduction();
    return { ...result, installScript: result.installScript };
  }, notReady);

  await before(() => askSupport(repo, source, built, ports));
  // Again: support may have taken an hour over the question. origin first, since the tag goes wherever it points now.
  await before(() => checkOrigin(repo, ports));
  await orElse(checkProduction, notReady);

  ports.log(`Tagging ${head.slice(0, 12)} as ${tag} on origin`);
  await orElse(
    // Straight to origin, with no tag here to clean up. It changes nothing when origin has this tag on this commit, and
    // git refuses it when origin has it on another. A plain tag, whatever this Mac's git signs by default.
    () => ports.git(["push", "--no-follow-tags", "origin", `${head}:${tagRef}`]),
    async () =>
      `Pushing the tag ${tag} failed. This run made no release.\n${await publicNow(repo, source, false, ports)}`,
  );

  ports.log(`Uploading ${tag} to ${repo}`);
  await orElse(
    () =>
      ports.gh([
        ...["release", "create", tag, built.archive, built.releaseJson, built.installScript],
        // gh looks for the tag once, before its draft. If the tag goes after that, GitHub makes one when the release
        // becomes public, on the target: without it, that is whatever main is at.
        ...["--repo", `github.com/${repo}`, "--verify-tag", "--target", head, "--title", tag],
        ...[`--notes=${built.notes.map((note) => `- ${note}`).join("\n")}`, "--latest"],
      ]),
    async () => `gh reported a failure.\n${await publicNow(repo, source, true, ports)}`,
  );

  ports.log("Reading release.json back with no sign-in");
  const problem = (await tagProblem(source, ports)) ?? (await readBack(repo, built, ports));
  if (problem !== null)
    throw new Error(
      `The release ${tag} was made, but ${problem}\n` +
        `Keep the tag, and don't publish ${version} again. Look at https://github.com/${repo}/releases.\n` +
        ifWrong(repo, source, source.earlier),
    );
  ports.log(`${built.files} files, sha256 ${built.sha256}`);
  ports.log(`${version} is published: https://github.com/${repo}/releases/tag/${tag}`);
}

/** The last stop before anything leaves the Mac: what goes where. Throws unless support types the version. */
async function askSupport(
  repo: string,
  { head, version, tag, tagged }: Source,
  built: BuiltRelease & { installScript: string },
  ports: PublishPorts,
): Promise<void> {
  const [archive, ...others] = [built.archive, built.releaseJson, built.installScript].map((path) => basename(path));
  const answer = await ports.ask(
    [
      "",
      `This makes ${APP_NAME} ${version} public, and it can't be taken back.`,
      `  Where:   https://github.com/${repo}`,
      `  Version: ${version}, with the tag ${tag}${tagged ? ", which is public already" : ""}`,
      `  Commit:  ${head.slice(0, 12)}`,
      `  Files:   ${archive} (${(built.bytes / 1024 / 1024).toFixed(1)} MB), ${others.join(", ")}`,
      "  Notes:",
      ...built.notes.map((note) => `    - ${note}`),
      `Type ${version} to publish it. Anything else stops here: `,
    ].join("\n"),
  );
  if (answer === null) throw new Error("No version was typed, so this stops here.");
  if (answer.trim() !== version) throw new Error(`That isn't ${version}, so this stops here.`);
}

/**
 * What is public of this version now, and what to do: the one answer for every failure once the checks have passed. It
 * asks origin for the tag and then GitHub for the release, since another run may have changed either meanwhile. When it
 * can't ask, it says so and gives no command.
 *
 * No answer removes a public tag: GitHub can take a release down with its tag, and a tag that was public may have had a
 * release for a moment. `uploaded` says that this run had gh make one: when gh's last request fails, gh deletes the
 * release, though GitHub may have made it public first. A Mac that took it then would never see other code under the
 * same version, since launch.sh compares versions only.
 */
async function publicNow(repo: string, source: Named, uploaded: boolean, ports: PublishPorts): Promise<string> {
  const { head, version, tag, tagRef } = source;
  let there: string | null;
  let found: Releases;
  try {
    there = await onOrigin(tagRef, ports);
    found = await releases(repo, tag, ports);
  } catch {
    return (
      `This can't tell what is public of ${version} now. Look at https://github.com/${repo}/releases, and remove ` +
      "nothing.\nOnce origin and GitHub answer, run this command again: it says what is there, or goes on."
    );
  }
  switch (found.release) {
    case "published":
      return (
        `The release ${tag} is public. Keep the tag, and don't publish ${version} again.\n` +
        (there === head ? "" : `Its tag on origin isn't on ${head.slice(0, 12)}, the commit this run checked.\n`) +
        "Check that it has its three files, the archive, release.json and install.sh:\n" +
        `  gh release view ${tag} --repo github.com/${repo}\n${ifWrong(repo, source, found.others)}`
      );
    case "draft":
      return `${aDraft(repo, tag)}\n${noRelease(source, there, false)}`;
    case "none":
      return noRelease(source, there, uploaded);
  }
}

/** Null when origin still has the tag on the commit the release was built from; otherwise what is wrong. */
async function tagProblem({ head, tag, tagRef }: Source, ports: PublishPorts): Promise<string | null> {
  const built = `${head.slice(0, 12)}, the commit it was built from`;
  let there: string | null;
  try {
    there = await onOrigin(tagRef, ports);
  } catch {
    return `origin couldn't be asked whether the tag ${tag} is still on ${built}. Look at the tag there.`;
  }
  if (there === head) return null;
  return `origin's tag ${tag} ${there === null ? "is gone. It was" : "isn't"} on ${built}.`;
}

/** Null when the public release.json names the built version and checksum; otherwise what was seen instead. */
async function readBack(repo: string, built: BuiltRelease, ports: PublishPorts): Promise<string | null> {
  const url = `https://github.com/${repo}/releases/latest/download/release.json`;
  let problem = "";
  // GitHub can go on giving the release before for a moment.
  for (let tried = 1; tried <= READ_BACK_TRIES; tried++) {
    if (tried > 1) await ports.wait(READ_BACK_WAIT_MS);
    let text: string;
    try {
      text = await ports.fetchPublic(url);
    } catch {
      problem =
        "its release.json couldn't be read without a sign-in. The repo may be private, or GitHub may be slow: " +
        `check that the repo is public, and that ${url} opens with no sign-in.`;
      continue;
    }
    try {
      const { version, sha256 } = JSON.parse(text) as { version?: unknown; sha256?: unknown };
      if (version !== built.version) problem = "the latest release.json names another version.";
      else if (sha256 !== built.sha256) problem = "its release.json has another checksum.";
      else return null;
    } catch {
      problem = "what it gives for release.json isn't a release.json.";
    }
  }
  return problem;
}

interface Releases {
  /** The release for the tag. gh lists drafts to an account that can publish. */
  release: "none" | "draft" | "published";
  /** Whether another version's release is out. */
  others: boolean;
}

/** What releases the repo has. Throws when it can't be asked. */
async function releases(repo: string, tag: string, ports: PublishPorts): Promise<Releases> {
  const listed = JSON.parse(
    await ports.gh([
      ...["release", "list", "--repo", `github.com/${repo}`],
      ...["--limit", "1000", "--json", "tagName,isDraft"],
    ]),
  ) as { tagName: string; isDraft: boolean }[];
  const found = listed.filter((r) => r.tagName === tag);
  return {
    release: found.length === 0 ? "none" : found.every((r) => r.isDraft) ? "draft" : "published",
    others: listed.some((r) => r.tagName !== tag && !r.isDraft),
  };
}

/** What origin has for a ref now, or null. What was last fetched can be old. */
async function onOrigin(ref: string, ports: PublishPorts): Promise<string | null> {
  for (const line of (await ports.git(["ls-remote", "origin", ref])).split("\n")) {
    const [sha, name] = line.split("\t");
    if (name === ref) return sha!;
  }
  return null;
}

/** What this checkout has for a tag, or null. */
async function tagHere(ref: string, ports: PublishPorts): Promise<string | null> {
  const listed = await ports.git(["for-each-ref", "--format=%(objectname) %(refname)", ref]);
  for (const line of listed.split("\n")) {
    const [sha, name] = line.split(" ");
    if (name === ref) return sha!;
  }
  return null;
}

/** A file as the commit holds it. */
const fileAt = (commit: string, path: string, ports: PublishPorts): Promise<string> =>
  ports.git(["cat-file", "blob", `${commit}:${path}`]);

function versionIn(packageJson: string): string {
  const { version } = JSON.parse(packageJson) as { version?: unknown };
  if (typeof version !== "string" || !VERSION.test(version))
    throw new Error("package.json's version isn't three numbers, such as 0.3.0.");
  return version;
}

type Named = Pick<Source, "head" | "version" | "tag" | "tagRef">;

/** What the tag on origin means while no release is public. `there` is what origin has now. */
function noRelease(source: Named, there: string | null, uploaded: boolean): string {
  const { head, version, tag } = source;
  if (there !== null && there !== head) return tagElsewhere(source);
  if (there === null && !uploaded)
    return `There is no tag ${tag} and no public release of ${version}. Fix the cause, then run this command again.`;
  return [
    there === null
      ? `There is no tag ${tag} and no public release of ${version} now.`
      : `What is public of ${version} now: the tag ${tag}, with no release, so no Mac gets it.`,
    `To publish the same commit, run this command again${there === null ? "." : ": it goes on with the tag."}`,
    uploaded
      ? "The release may have been public for a moment. If the code has to change, or GitHub says that the tag can't be " +
        `used again, ${newVersion(source)}`
      : `If the code has to change first, leave the tag, and ${newVersion(source)}`,
  ].join("\n");
}

/** A tag on origin that isn't the one this would push. An annotated tag is one of these, even on the same commit. */
const tagElsewhere = (source: Named): string =>
  `${source.tag} is already a tag on origin, and isn't the plain tag of ${source.head.slice(0, 12)} that this would ` +
  `make. No release of it is public.\nLeave it, and ${newVersion(source)}`;

/** A draft is either a try's that stopped, or another run's at work: from here the two look the same. */
const aDraft = (repo: string, tag: string): string =>
  [
    `${tag} is a draft release, which only support can see. Another run may be uploading it now: make sure that none is.`,
    "Then ask whether it is still a draft. Delete it only when this says true, since a public release goes the same way:",
    `  gh release view ${tag} --repo github.com/${repo} --json isDraft`,
    `  gh release delete ${tag} --repo github.com/${repo}`,
  ].join("\n");

/** For a release that is public: how to stop more Macs from getting it. */
const ifWrong = (repo: string, source: Named, earlier: boolean): string =>
  earlier
    ? "If the release is wrong, make the last good one the latest, so no more Macs get this one:\n" +
      `  gh release edit <its tag> --repo github.com/${repo} --latest`
    : `If the release is wrong, there is no earlier release to go back to: ${newVersion(source)}`;

function newVersion({ version }: Named): string {
  const [major, minor, patch] = version.split(".");
  return `give package.json and CHANGES.md a new version, such as ${major}.${minor}.${Number(patch) + 1}, and publish that.`;
}

/** A step that comes before any write: its failure says that nothing was done. */
async function before<T>(step: () => Promise<T>): Promise<T> {
  return orElse(step, () => NOTHING_DONE);
}

/** The step's result; when it fails, its own message, then what that leaves. */
async function orElse<T>(step: () => Promise<T>, left: () => string | Promise<string>): Promise<T> {
  try {
    return await step();
  } catch (err) {
    throw new Error(`${messageOf(err)}\n${await left()}`, { cause: err });
  }
}

function messageOf(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

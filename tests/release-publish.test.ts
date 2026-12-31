// publishRelease on a fake git and a fake gh that keep what they hold, so each test can say what a failure leaves
// behind. Nothing here starts git or gh, or reaches a network. Every name, repo and client is made up, but the repo the
// code itself names.

import { existsSync, readFileSync } from "node:fs";
import { basename, join } from "node:path";
import { inspect } from "node:util";
import { beforeEach, describe, expect, it } from "vitest";
import { TermIndex } from "../scripts/guard/lists";
import type { BuildOptions, BuiltRelease } from "../scripts/release/archive";
import { type PublishPorts, publishRelease } from "../scripts/release/publish";
import { RELEASES_REPO } from "../scripts/release/releases-repo";

const REPO = "made-up-owner/made-up-app";
const HEAD = "a1".repeat(20);
const OTHER = "b2".repeat(20);
const SHA256 = "c3".repeat(32);
const TAG = "v0.3.0";
const TAG_REF = `refs/tags/${TAG}`;
const ID = "made-up-id";
const SECRET = "made-up-secret";
const CLIENT = JSON.stringify({
  installed: {
    client_id: `${ID}.apps.googleusercontent.com`,
    project_id: "made-up-project",
    auth_uri: "https://accounts.google.com/o/oauth2/auth",
    client_secret: SECRET,
    redirect_uris: ["http://localhost"],
  },
});
/** A Desktop client's file, as the command line keeps its own. */
const clientFile = (id: string, secret: string): string =>
  JSON.stringify({ installed: { client_id: `${id}.apps.googleusercontent.com`, client_secret: secret } });
const INSTALL = `RELEASES="\${BOOKS_RELEASES:-https://github.com/${REPO}/releases}"\n`;
const CHANGES = "# What was fixed\n\n## 0.3.0\n\n- A made-up fix.\n- Another one.\n\n## 0.2.0\n\n- The one before.\n";
const LISTS = new TermIndex([["canary person", "payee"]]);

/** What the fakes hold, and what they were asked, in order. `origin` is the one repo: gh's releases are on it too. */
interface World {
  /** Where origin is read from, and where it pushes to. */
  urls: { fetch: string[]; push: string[] };
  dirty: string;
  branch: string | null;
  head: string;
  files: Record<string, string>;
  tagsHere: Map<string, string>;
  origin: Map<string, string>;
  releases: { tagName: string; isDraft: boolean }[];
  /** What GitHub says of the right to push, to gh's account. */
  mayPush: string;
  /** Runs while gh uploads: after it has looked for the tag, before it makes the release public. */
  uploading: () => void;
  client: string | null;
  commandLineClient: string | null;
  lists: Awaited<ReturnType<PublishPorts["lists"]>>;
  served: string | (() => string);
  built: Partial<BuiltRelease>;
  /** What support types at the last question; null when nobody can. */
  answer: string | null;
  /** Whether both ends are a terminal. */
  terminal: boolean;
  /** Runs before the call whose text holds the key; it may throw. */
  before: Record<string, () => void>;
}

let world: World;
let calls: string[];
let lines: string[];
let builds: BuildOptions[];
let uploaded: string[];
let questions: string[];

beforeEach(() => {
  calls = [];
  lines = [];
  builds = [];
  uploaded = [];
  questions = [];
  world = {
    urls: { fetch: [`https://github.com/${REPO}.git`], push: [`https://github.com/${REPO}.git`] },
    dirty: "",
    branch: "refs/heads/production",
    head: HEAD,
    files: { "package.json": '{"version":"0.3.0"}', "CHANGES.md": CHANGES, "launcher/install.sh": INSTALL },
    tagsHere: new Map([["refs/tags/v0.2.0", OTHER]]),
    origin: new Map([
      ["refs/heads/production", HEAD],
      ["refs/tags/v0.2.0", OTHER],
    ]),
    releases: [{ tagName: "v0.2.0", isDraft: false }],
    mayPush: "true\n",
    uploading: () => {},
    client: CLIENT,
    commandLineClient: clientFile("command-line-id", "command-line-secret"),
    lists: { index: LISTS, problems: [], warnings: [] },
    served: JSON.stringify({ v: 1, version: "0.3.0", sha256: SHA256 }),
    built: {},
    answer: "0.3.0",
    terminal: true,
    before: {},
  };
});

/** The word after a flag. */
const after = (args: readonly string[], flag: string): string => args[args.indexOf(flag) + 1]!;

/** What `gh release list` prints: only the fields asked for, and thirty releases unless told otherwise. */
function listedBy(args: readonly string[], releases: readonly { tagName: string; isDraft: boolean }[]): string {
  const fields = after(args, "--json").split(",");
  const limit = args.includes("--limit") ? Number(after(args, "--limit")) : 30;
  const picked = releases.slice(0, limit).map((r) => Object.entries(r).filter(([name]) => fields.includes(name)));
  return JSON.stringify(picked.map((entries) => Object.fromEntries(entries)));
}

/** Notes a call, then lets the test fail it or change the world first. */
function asked(call: string): void {
  calls.push(call);
  for (const [key, act] of Object.entries(world.before)) if (call.includes(key)) act();
}

const ports: PublishPorts = {
  root: "/made-up/checkout",
  async git(args) {
    asked(`git ${args.join(" ")}`);
    const rest = args.filter((a) => a !== "--no-optional-locks");
    switch (rest[0]) {
      case "remote": {
        // git prints the first address only, unless asked for all.
        const urls = world.urls[rest.includes("--push") ? "push" : "fetch"];
        return urls
          .slice(0, rest.includes("--all") ? undefined : 1)
          .map((url) => `${url}\n`)
          .join("");
      }
      case "status":
        return world.dirty;
      case "symbolic-ref":
        if (world.branch === null) throw new Error("fatal: ref HEAD is not a symbolic ref");
        return `${world.branch}\n`;
      case "rev-parse":
        return `${world.head}\n`;
      case "ls-remote": {
        const sha = world.origin.get(rest[2]!);
        // git also lists any ref that only ends with the one asked for.
        return `${OTHER}\trefs/elsewhere/${rest[2]}\n${sha === undefined ? "" : `${sha}\t${rest[2]}\n`}`;
      }
      case "cat-file": {
        const [commit, path] = rest[2]!.split(/:(.*)/s) as [string, string];
        expect(commit).toBe(HEAD);
        const text = world.files[path];
        if (text === undefined) throw new Error(`fatal: path '${path}' does not exist`);
        return text;
      }
      case "for-each-ref":
        return [...world.tagsHere].flatMap(([ref, sha]) => (ref === rest.at(-1) ? [`${sha} ${ref}\n`] : [])).join("");
      case "push": {
        const [from, to] = rest.at(-1)!.split(":") as [string, string];
        // As git does for a tag, without --force.
        if ((world.origin.get(to) ?? from) !== from) throw new Error("! [rejected] (already exists)");
        world.origin.set(to, from);
        return "";
      }
      default:
        throw new Error(`The fake git doesn't know: ${args.join(" ")}`);
    }
  },
  async gh(args) {
    asked(`gh ${args.join(" ")}`);
    if (args[0] === "api") return world.mayPush;
    if (args[0] === "release" && args[1] === "list") return listedBy(args, world.releases);
    if (args[0] === "release" && args[1] === "create") {
      const ref = `refs/tags/${args[2]}`;
      if (!world.origin.has(ref) && args.includes("--verify-tag"))
        throw new Error(`tag ${args[2]} doesn't exist in the repo`);
      world.uploading();
      // GitHub makes a tag that isn't there when the release becomes public: on the target, or on main's head.
      if (!world.origin.has(ref)) world.origin.set(ref, args.includes("--target") ? after(args, "--target") : OTHER);
      uploaded = args.filter((a) => a.startsWith("/")).map((path) => basename(path));
      world.releases.push({ tagName: args[2]!, isDraft: false });
      return "";
    }
    throw new Error(`The fake gh doesn't know: ${args.join(" ")}`);
  },
  async readClient() {
    asked("read the client");
    return world.client;
  },
  async commandLineClient() {
    asked("read the command line's client");
    return world.commandLineClient;
  },
  async lists() {
    asked("read the lists");
    return world.lists;
  },
  build(opts) {
    asked(`build ${opts.commit}`);
    builds.push(opts);
    expect(existsSync(opts.out)).toBe(true);
    return {
      version: "0.3.0",
      commit: opts.commit,
      node: "26.1.0",
      notes: ["A made-up fix.", "Another one."],
      archive: `${opts.out}/acu-intl-books-0.3.0.tar.gz`,
      releaseJson: `${opts.out}/release.json`,
      installScript: `${opts.out}/install.sh`,
      files: 3,
      bytes: 1024,
      sha256: SHA256,
      ...world.built,
    };
  },
  async fetchPublic(url) {
    asked(`fetch ${url}`);
    return typeof world.served === "string" ? world.served : world.served();
  },
  async wait() {
    asked("wait");
  },
  canAsk: () => world.terminal,
  async ask(question) {
    asked("ask support");
    questions.push(question);
    return world.answer;
  },
  log: (line) => void lines.push(line),
};

const fail = (message: string) => () => {
  throw new Error(message);
};

/** The refusal's message; the test fails if it published, or if the error holds the client anywhere, its cause included. */
async function refusal(repo: string | null = REPO): Promise<string> {
  try {
    await publishRelease(repo, ports);
  } catch (err) {
    expect(inspect(err, { depth: 10 })).not.toMatch(new RegExp(`${ID}|${SECRET}`));
    return (err as Error).message;
  }
  throw new Error("It didn't refuse.");
}

/** The build, then all that changes a repo. */
const WRITES = [/^build /, /^git (tag|push) /, /^gh release (?!list )/];
const writes = (): string[] => calls.filter((call) => WRITES.some((w) => w.test(call)));
const REMOVE_THERE = `git push origin --delete ${TAG_REF}`;
const REMOVE_HERE = `git tag -d ${TAG}`;
const DELETE_DRAFT = `gh release delete ${TAG} --repo github.com/${REPO}`;
const LOOK_AT_DRAFT = `gh release view ${TAG} --repo github.com/${REPO} --json isDraft`;
/** What a tag with no release is: public, and gone on with by the next try. */
const TAG_ALONE = `What is public of 0.3.0 now: the tag ${TAG}, with no release`;

describe("the releases repo the code names", () => {
  it("is the app's public repo, and the real install.sh downloads from it", async () => {
    expect(RELEASES_REPO).toBe("jonleach10/acu-intl-books");
    const url = `https://github.com/${RELEASES_REPO}.git`;
    world.urls = { fetch: [url], push: [url] };
    world.files["launcher/install.sh"] = readFileSync(join(import.meta.dirname, "../launcher/install.sh"), "utf8");

    await publishRelease(RELEASES_REPO, ports);

    expect(world.releases.at(-1)).toEqual({ tagName: TAG, isDraft: false });
  });

  it("with none named, publishing is refused before anything is asked or read", async () => {
    expect(await refusal(null)).toMatch(/^No releases repo is set yet/);
    expect(calls).toEqual([]);
  });

  it.each(["", "no-slash", "a/b/c", "--repo/x", "owner/name;ls", "owner/ name"])(
    "refuses %j as a repo's name, before any call",
    async (repo) => {
      expect(await refusal(repo)).toMatch(/isn't a repo's name/);
      expect(calls).toEqual([]);
    },
  );
});

describe("one repo: origin is the repo the release goes to", () => {
  const same = (url: string) => () => (world.urls = { fetch: [url], push: [url] });

  it.each([
    ["https", same(`https://github.com/${REPO}`)],
    ["https with .git and a slash", same(`https://github.com/${REPO}.git/`)],
    ["ssh", same(`github.com:${REPO}.git`)],
    ["ssh as a URL", same(`ssh://github.com/${REPO}.git`)],
    ["other capitals, which GitHub reads as the same", same(`https://GitHub.com/${REPO.toUpperCase()}`)],
  ])("publishes when origin is it by %s", async (_what, set) => {
    set();
    await publishRelease(REPO, ports);

    expect(world.releases.at(-1)).toEqual({ tagName: TAG, isDraft: false });
  });

  const OWN = `https://github.com/${REPO}.git`;
  it.each([
    ["another repo", same("https://github.com/made-up-owner/made-up-private.git")],
    ["a repo whose name goes on", same(`https://github.com/${REPO}-2.git`)],
    ["the same name elsewhere", same(`https://github.com.example.org/${REPO}.git`)],
    ["the same name elsewhere by ssh, with GitHub's as the account", same(`ssh://github.com@example.org/${REPO}.git`)],
    ["a folder", same(`/made-up/github.com/${REPO}.git`)],
    ["a push address of another repo", () => (world.urls.push = ["github.com:made-up-owner/other.git"])],
    ["a second push address", () => (world.urls.push = [OWN, "github.com:made-up-owner/other.git"])],
    ["another repo to read from", () => (world.urls.fetch = ["github.com:made-up-owner/other.git"])],
    ["nothing", () => (world.before["git remote"] = fail("error: No such remote 'origin'"))],
  ])("refuses when origin is %s, in one sentence, before it asks origin or GitHub anything", async (_what, set) => {
    set();
    const message = await refusal();

    expect(message).toBe(
      `This checkout's origin isn't github.com/${REPO}, the one repo the app is published from.\n` +
        "This run tagged and published nothing.",
    );
    expect(calls.every((call) => call.startsWith("git remote get-url "))).toBe(true);
  });

  // At example.org, since the repo's own guard takes an account at GitHub for an email address. The account is looked for
  // before the place.
  it.each([
    ["to read from", () => (world.urls.fetch = ["https://made-up-token@example.org/made-up-owner/other.git"])],
    ["to push to", () => (world.urls.push = [OWN, "https://x:made-up-token@example.org/made-up-owner/other.git"])],
  ])(
    "refuses an https address %s with an account in it, which git's errors would show, and never shows it",
    async (_what, set) => {
      set();
      const message = await refusal();

      expect(message).toMatch(/^origin's address has an account or a token in it\. Take it out/);
      expect(message).not.toMatch(/made-up-token|other/);
      expect(calls.every((call) => call.startsWith("git remote get-url "))).toBe(true);
    },
  );
});

describe("what it refuses, before any write", () => {
  /** The ticket's five, in its order: each breaks one thing. */
  const FIVE: [string, () => void, RegExp][] = [
    ["a dirty tree", () => (world.dirty = "?? Canary Person.pdf\n M src/x.ts\n"), /2 files .*committed/],
    ["another branch", () => (world.branch = "refs/heads/main"), /on production/],
    ["a head that isn't origin's production", () => world.origin.set("refs/heads/production", OTHER), /isn't origin's/],
    ["a version already published", () => world.releases.push({ tagName: TAG, isDraft: false }), /already published/],
    ["a missing OAuth client", () => (world.client = null), /OAuth client/],
  ];

  it.each(FIVE)("refuses %s", async (_what, break_, message) => {
    break_();
    expect(await refusal()).toMatch(message);
    expect(await refusal()).toContain("This run tagged and published nothing.");
    expect(writes()).toEqual([]);
  });

  it("checks those five in the ticket's order: with all broken, each is named once the ones before it are mended", async () => {
    const mend = [
      () => (world.dirty = ""),
      () => (world.branch = "refs/heads/production"),
      () => world.origin.set("refs/heads/production", HEAD),
      () => world.releases.pop(),
      () => (world.client = CLIENT),
    ];
    for (const [, break_] of FIVE) break_();
    // What this command checks besides comes after the five.
    world.lists = { index: null, problems: ["config.json can't be read."], warnings: [] };
    world.files["CHANGES.md"] = "## 0.2.0\n\n- The one before.\n";
    for (const [i, [, , message]] of FIVE.entries()) {
      expect(await refusal()).toMatch(message);
      mend[i]!();
    }
    expect(await refusal()).toMatch(/CHANGES\.md/);
    expect(writes()).toEqual([]);
  });

  it("counts a dirty tree's files and never names one: a file's name can hold a person's", async () => {
    world.dirty = "?? Canary Person.pdf\n";
    expect(await refusal()).not.toMatch(/canary/i);
    expect(calls.find((call) => call.includes(" status "))).toContain("--untracked-files=all");
  });

  it("refuses a head on no branch", async () => {
    world.branch = null;
    expect(await refusal()).toMatch(/on production/);
  });

  it("asks origin itself for production, not what was last fetched, and refuses when it has none", async () => {
    world.origin.delete("refs/heads/production");
    expect(await refusal()).toMatch(/isn't origin's/);
    expect(calls).toContain("git ls-remote origin refs/heads/production");
  });

  it.each(["1.0", "1.0.0-beta", "0.3.0 --draft", "", 3, null])("refuses %j as a version", async (version) => {
    world.files["package.json"] = JSON.stringify({ version });
    expect(await refusal()).toMatch(/version/);
    expect(calls.some((c) => c.startsWith("gh "))).toBe(false);
  });

  it("refuses a version that a draft holds: another run may be uploading it, so support looks before deleting", async () => {
    world.releases.push({ tagName: TAG, isDraft: true });
    const message = await refusal();

    expect(message).toContain("Another run may be uploading it now");
    expect(message.indexOf(LOOK_AT_DRAFT)).toBeGreaterThan(-1);
    expect(message.indexOf(DELETE_DRAFT)).toBeGreaterThan(message.indexOf(LOOK_AT_DRAFT));
    expect(message).not.toMatch(/already published|didn't finish/);
    expect(writes()).toEqual([]);
  });

  it("asks for the releases by the fields it reads, drafts among them, and for more than gh's thirty", async () => {
    world.releases.push(...Array.from({ length: 40 }, (_, i) => ({ tagName: `v0.1.${i}`, isDraft: false })));
    world.releases.push({ tagName: TAG, isDraft: false });

    expect(await refusal()).toMatch(/already published/);
    expect(calls).toContain(`gh release list --repo github.com/${REPO} --limit 1000 --json tagName,isDraft`);
  });

  it.each(["false\n", "null\n", ""])(
    "refuses a gh account whose right to push is %j, before anything else is asked of gh",
    async (may) => {
      world.mayPush = may;

      expect(await refusal()).toContain(`gh is signed in as an account that can't publish to github.com/${REPO}`);
      expect(calls.filter((c) => c.startsWith("gh "))).toEqual([
        `gh api --hostname github.com repos/${REPO} --jq .permissions.push`,
      ]);
      expect(writes()).toEqual([]);
    },
  );

  it("doesn't take a longer version's tag or release for this one's", async () => {
    world.origin.set(`${TAG_REF}1`, OTHER);
    world.tagsHere.set(`${TAG_REF}1`, OTHER);
    world.releases.push({ tagName: `${TAG}1`, isDraft: false });
    await publishRelease(REPO, ports);
  });

  it.each([
    ["gh can't say who may push", () => (world.before["gh api"] = fail("not signed in"))],
    ["gh fails", () => (world.before["gh release list"] = fail("not signed in"))],
    ["origin can't be asked for production", () => (world.before["ls-remote origin refs/heads"] = fail("no network"))],
    ["origin can't be asked for the tag", () => (world.before["ls-remote origin refs/tags"] = fail("no network"))],
  ])("refuses when %s: not knowing is never a yes", async (_what, break_) => {
    break_();
    expect(await refusal()).toContain("This run tagged and published nothing.");
    expect(writes()).toEqual([]);
  });

  it.each([
    ["not JSON", `not json ${SECRET}`],
    ["a Google token", JSON.stringify({ refresh_token: SECRET, access_token: ID })],
    ["a web client", JSON.stringify({ web: { client_id: ID, client_secret: SECRET } })],
    ["no secret", JSON.stringify({ installed: { client_id: `${ID}.apps.googleusercontent.com` } })],
    ["an id that isn't Google's", JSON.stringify({ installed: { client_id: ID, client_secret: SECRET } })],
  ])("refuses a client file that is %s, and shows nothing of it", async (_what, text) => {
    world.client = text;
    const message = await refusal();
    expect(message).toMatch(/isn't a Desktop client/);
    expect(message).not.toContain(SECRET);
    expect(message).not.toContain(ID);
    expect(writes()).toEqual([]);
  });

  it.each([
    ["with the same secret", SECRET],
    ["with another of its secrets", "made-up-secret-before-this-one"],
  ])("refuses the command line's own client %s: a release makes its client public (#712)", async (_what, secret) => {
    world.commandLineClient = clientFile(ID, secret);
    const message = await refusal();

    expect(message).toMatch(/^The app's OAuth client file holds the command line's client/);
    expect(message).toContain("This run tagged and published nothing.");
    expect(message).not.toContain(secret);
    expect(writes()).toEqual([]);
  });

  it.each([
    ["isn't there", null],
    ["isn't JSON", "not json command-line-secret"],
    ["is another kind of client's", JSON.stringify({ web: { client_id: "command-line-id" } })],
  ])("refuses when the command line's client file %s: the two can't be told apart then", async (_what, text) => {
    world.commandLineClient = text;
    const message = await refusal();

    expect(message).toMatch(/^The command line's OAuth client can't be read/);
    expect(message).toContain("This run tagged and published nothing.");
    expect(message).not.toMatch(/command-line-(id|secret)/);
    expect(writes()).toEqual([]);
  });

  it.each([
    ["has no entry for the version", "## 0.2.0\n\n- The one before.\n"],
    ["has a newer version at the top", `## 0.4.0\n\n- Not yet.\n\n${CHANGES}`],
    ["can't be read as notes", "## next\n\n- x\n"],
  ])("refuses when CHANGES.md %s", async (_what, text) => {
    world.files["CHANGES.md"] = text;
    expect(await refusal()).toMatch(/CHANGES\.md/);
    expect(writes()).toEqual([]);
  });

  it.each([
    ["still has the placeholder", INSTALL.replace(REPO, "OWNER/REPO")],
    ["names another repo", INSTALL.replace(REPO, `${REPO}-2`)],
  ])("refuses when install.sh %s", async (_what, text) => {
    world.files["launcher/install.sh"] = text;
    expect(await refusal()).toMatch(/install\.sh/);
    expect(writes()).toEqual([]);
  });

  it("refuses a tag of the version on another commit on origin: a new version, and never that it was published", async () => {
    world.origin.set(TAG_REF, OTHER);
    const message = await refusal();

    expect(message).toContain(`${TAG} is already a tag on origin`);
    expect(message).toContain("such as 0.3.1");
    expect(message).not.toContain(REMOVE_THERE);
    expect(message).not.toContain(REMOVE_HERE);
    expect(message).not.toMatch(/already published|was published/);
    expect(writes()).toEqual([]);
  });

  it("refuses one that is only in this checkout, and gives the command that removes it here", async () => {
    world.tagsHere.set(TAG_REF, OTHER);
    const message = await refusal();

    expect(message).toContain(`${TAG} is a tag in this checkout`);
    expect(message).toContain(REMOVE_HERE);
    expect(message).not.toContain(REMOVE_THERE);
    expect(writes()).toEqual([]);
  });

  it("refuses a published release of the version though its tag is on another commit", async () => {
    world.origin.set(TAG_REF, OTHER);
    world.releases.push({ tagName: TAG, isDraft: false });

    expect(await refusal()).toMatch(/already published/);
    expect(writes()).toEqual([]);
  });

  it("refuses when the real-data lists can't be read, naming the source and no value", async () => {
    world.lists = { index: null, problems: ["config.json can't be read."], warnings: [] };
    expect(await refusal()).toMatch(/real-data lists can't be read.*config\.json/s);
    expect(writes()).toEqual([]);
  });

  it("refuses lists that hold nothing: they were read from the wrong place", async () => {
    world.lists = { index: new TermIndex([]), problems: [], warnings: [] };
    expect(await refusal()).toMatch(/hold nothing/);
  });
});

describe("a release", () => {
  it("builds the checked head, only then pushes its tag, uploads three files, then reads release.json back", async () => {
    await publishRelease(REPO, ports);

    const first = calls.indexOf(writes()[0]!);
    const out = builds[0]!.out;
    expect(calls.slice(first)).toEqual([
      `build ${HEAD}`,
      "git ls-remote origin refs/heads/production",
      "ask support",
      "git remote get-url --all origin",
      "git remote get-url --push --all origin",
      "git ls-remote origin refs/heads/production",
      `git push --no-follow-tags origin ${HEAD}:${TAG_REF}`,
      `gh release create ${TAG} ${out}/acu-intl-books-0.3.0.tar.gz ${out}/release.json ${out}/install.sh ` +
        `--repo github.com/${REPO} --verify-tag --target ${HEAD} --title ${TAG} ` +
        "--notes=- A made-up fix.\n- Another one. --latest",
      `git ls-remote origin ${TAG_REF}`,
      `fetch https://github.com/${REPO}/releases/latest/download/release.json`,
    ]);
    expect(uploaded).toEqual(["acu-intl-books-0.3.0.tar.gz", "release.json", "install.sh"]);
    expect(lines.at(-1)).toMatch(/0\.3\.0 is published/);
  });

  it("asks everything it checks before the first write", async () => {
    await publishRelease(REPO, ports);

    const before = calls.slice(0, calls.indexOf(writes()[0]!));
    for (const check of [
      "git remote get-url",
      "git --no-optional-locks status",
      "gh api",
      "gh release list",
      `git ls-remote origin ${TAG_REF}`,
      "read the client",
      "read the command line's client",
      "read the lists",
    ])
      expect(before.some((c) => c.startsWith(check))).toBe(true);
  });

  it("gives the build the lists, and of the client only its id and secret", async () => {
    await publishRelease(REPO, ports);

    expect(builds[0]!.publish!.lists).toBe(LISTS);
    expect(JSON.parse(builds[0]!.publish!.oauthClient)).toEqual({
      installed: { client_id: `${ID}.apps.googleusercontent.com`, client_secret: SECRET },
    });
  });

  it("removes the folder that held the built archive, whether it published or not", async () => {
    await publishRelease(REPO, ports);
    world.releases = [];
    world.before["gh release create"] = fail("no");
    await refusal();
    world.answer = null;
    await refusal();

    expect(builds).toHaveLength(3);
    for (const { out } of builds) expect(existsSync(out)).toBe(false);
  });

  it("tags the head it checked, though HEAD moves right after", async () => {
    world.before["ls-remote origin refs/heads/production"] = () => (world.head = OTHER);
    await publishRelease(REPO, ports);

    expect(world.origin.get(TAG_REF)).toBe(HEAD);
  });

  it("goes on with a tag that a try left on this commit, and says so", async () => {
    world.origin.set(TAG_REF, HEAD);
    world.tagsHere.set(TAG_REF, HEAD);
    await publishRelease(REPO, ports);

    expect(world.origin.get(TAG_REF)).toBe(HEAD);
    expect(world.releases.at(-1)).toEqual({ tagName: TAG, isDraft: false });
    expect(lines).toContain(`${TAG} is on origin already, on this commit, with no release. This goes on with it.`);
  });

  it("passes on what the lists warn of", async () => {
    world.lists.warnings.push("There is no names file.");
    await publishRelease(REPO, ports);

    expect(lines.join("\n")).toContain("There is no names file.");
  });
});

// The last stop (#693): nothing leaves the Mac, the tag included, until support has typed the version.
describe("the last question", () => {
  it("says what goes where, after the build and before the tag", async () => {
    world.built = { bytes: 37 * 1024 * 1024 };
    await publishRelease(REPO, ports);

    expect(questions).toHaveLength(1);
    expect(questions[0]!.split("\n").slice(1)).toEqual([
      "This makes ACU Int'l Books 0.3.0 public, and it can't be taken back.",
      `  Where:   https://github.com/${REPO}`,
      `  Version: 0.3.0, with the tag ${TAG}`,
      `  Commit:  ${HEAD.slice(0, 12)}`,
      "  Files:   acu-intl-books-0.3.0.tar.gz (37.0 MB), release.json, install.sh",
      "  Notes:",
      "    - A made-up fix.",
      "    - Another one.",
      "Type 0.3.0 to publish it. Anything else stops here: ",
    ]);
    expect(calls.indexOf("ask support")).toBeGreaterThan(calls.indexOf(`build ${HEAD}`));
    expect(calls.indexOf("ask support")).toBeLessThan(calls.findIndex((call) => call.startsWith("git push")));
  });

  it("goes on with a space around the version", async () => {
    world.answer = " 0.3.0 ";
    await publishRelease(REPO, ports);

    expect(world.releases.at(-1)).toEqual({ tagName: TAG, isDraft: false });
  });

  it.each([
    ["nothing", "", "That isn't 0.3.0"],
    ["yes", "yes", "That isn't 0.3.0"],
    ["the tag", TAG, "That isn't 0.3.0"],
    ["another version", "0.3.1", "That isn't 0.3.0"],
    ["the version and more", "0.3.0 no", "That isn't 0.3.0"],
    ["a question closed with no answer", null, "No version was typed"],
  ])("stops at %s, and nothing has left the Mac", async (_what, answer, why) => {
    world.answer = answer;
    const message = await refusal();

    expect(message).toContain(why);
    expect(message).toContain("This run tagged and published nothing.");
    expect(world.origin.has(TAG_REF)).toBe(false);
    expect(writes()).toEqual([`build ${HEAD}`]);
  });

  it("is asked again when a try goes on with a tag that is there", async () => {
    world.origin.set(TAG_REF, HEAD);
    world.answer = null;
    await refusal();

    expect(questions).toHaveLength(1);
    expect(questions[0]).toContain(`with the tag ${TAG}, which is public already\n`);
    expect(writes()).toEqual([`build ${HEAD}`]);
  });

  it("refuses with no terminal to ask in, before it asks or builds anything", async () => {
    world.terminal = false;
    const message = await refusal();

    expect(message).toContain("it has to run in a terminal");
    expect(message).toContain("This run tagged and published nothing.");
    expect(calls).toEqual([]);
  });

  it("stops when origin's address is another repo's by the time support answers", async () => {
    world.before["ask support"] = () => (world.urls.push = ["https://github.com/made-up-owner/another.git"]);
    const message = await refusal();

    expect(message).toContain(`This checkout's origin isn't github.com/${REPO}`);
    expect(message).toContain("This run tagged and published nothing.");
    expect(writes()).toEqual([`build ${HEAD}`]);
  });

  it("isn't asked when a check or the build refuses", async () => {
    world.before["build "] = fail("no");
    await refusal();
    world.before = {};
    world.dirty = "?? note.txt\n";
    await refusal();

    expect(questions).toEqual([]);
  });

  it("stops when production moves on origin while support thinks it over", async () => {
    world.before["ask support"] = () => world.origin.set("refs/heads/production", OTHER);
    const message = await refusal();

    expect(message).toContain("isn't at the commit that was built any more");
    expect(message).toContain("This run tagged and published nothing.");
    expect(writes()).toEqual([`build ${HEAD}`]);
  });

  it("never shows the client", async () => {
    world.built = { notes: [`A note with ${SECRET}.`] };
    await publishRelease(REPO, ports);

    expect(questions[0]).not.toContain(SECRET);
  });
});

describe("what each failure leaves behind, and what it tells support", () => {
  const FAILED_BUILDS: [string, () => void][] = [
    [
      "the build fails, or its check refuses",
      () => (world.before["build "] = fail("The release check refused 1 file")),
    ],
    ["the build came from another commit", () => (world.built = { commit: OTHER })],
    ["the build has another version", () => (world.built = { version: "0.4.0" })],
    ["the build gives no install.sh", () => (world.built = { installScript: null })],
    [
      "production moved on origin meanwhile",
      () => (world.before["build "] = () => world.origin.set("refs/heads/production", OTHER)),
    ],
  ];

  it.each(FAILED_BUILDS)("%s: nothing is public, not even the tag", async (_what, break_) => {
    break_();
    const message = await refusal();

    expect(message).toContain("This run tagged and published nothing.");
    expect(message).not.toContain("What is public");
    expect(world.origin.has(TAG_REF)).toBe(false);
    expect(writes()).toEqual([`build ${HEAD}`]);
  });

  it.each(FAILED_BUILDS)("%s, with the tag of an earlier try: it says that one is still public", async (_w, break_) => {
    world.origin.set(TAG_REF, HEAD);
    break_();
    const message = await refusal();

    expect(message).toContain("This run tagged and published nothing.");
    expect(message).toContain(TAG_ALONE);
    expect(message).not.toContain(REMOVE_THERE);
    expect(writes()).toEqual([`build ${HEAD}`]);
  });

  it("the push fails: there is no tag, and nothing was published", async () => {
    world.before["git push"] = fail("hook refused");
    const message = await refusal();

    expect(message).toContain("hook refused");
    expect(message).toContain(`There is no tag ${TAG} and no public release of 0.3.0.`);
    expect(message).not.toContain(REMOVE_THERE);
    expect(message).not.toContain(REMOVE_HERE);
    expect(world.releases).toHaveLength(1);
  });

  it("the push fails after the tag got there: the tag is public, alone", async () => {
    world.before["git push"] = () => {
      world.origin.set(TAG_REF, HEAD);
      throw new Error("connection lost");
    };
    const message = await refusal();

    expect(message).toContain(TAG_ALONE);
    expect(message).not.toContain(REMOVE_THERE);
  });

  it("the push fails since the tag came to be on another commit meanwhile: it says so, and uploads nothing", async () => {
    world.before["build "] = () => world.origin.set(TAG_REF, OTHER);
    const message = await refusal();

    expect(message).toContain(`${TAG} is already a tag on origin`);
    expect(world.origin.get(TAG_REF)).toBe(OTHER);
    expect(world.releases).toHaveLength(1);
  });

  /** Every step that can fail once the checks have passed. */
  const STEPS = ["build ", "git push", "gh release create"];

  it.each(STEPS)(
    "%j fails while another run publishes the version: it says the release is public, and to keep the tag",
    async (step) => {
      // The tag was there at the start, with no release: what was seen then is no answer now.
      world.origin.set(TAG_REF, HEAD);
      world.before[step] = () => {
        world.releases.push({ tagName: TAG, isDraft: false });
        throw new Error("connection lost");
      };
      const message = await refusal();

      expect(message).toContain(`The release ${TAG} is public. Keep the tag`);
      expect(message).not.toMatch(/with no release|No release of it is public/);
      expect(message).not.toContain(REMOVE_THERE);
    },
  );

  it.each(STEPS)("%j fails while another run uploads: its draft isn't taken for one that was left", async (step) => {
    world.origin.set(TAG_REF, HEAD);
    world.before[step] = () => {
      world.releases.push({ tagName: TAG, isDraft: true });
      throw new Error("connection lost");
    };
    const message = await refusal();

    expect(message).toContain("Another run may be uploading it now");
    expect(message).toContain(LOOK_AT_DRAFT);
  });

  it.each(
    STEPS.flatMap((step) => [
      [step, "origin", "ls-remote"],
      [step, "GitHub", "gh release list"],
    ]),
  )("%j fails and %s can't be asked: it says it doesn't know, and gives no command", async (step, _who, call) => {
    world.before[step!] = () => {
      world.before[call!] = fail("no network");
      throw new Error("no network");
    };
    const message = await refusal();

    expect(message).toContain("This can't tell what is public of 0.3.0 now.");
    expect(message).toContain(`https://github.com/${REPO}/releases, and remove nothing`);
    expect(message).toMatch(/run this command again/);
    expect(message).not.toMatch(/^ {2}(git|gh) /m);
  });

  it("the tag goes from origin before the upload: gh makes no draft, and no tag comes back", async () => {
    world.before["gh release create"] = () => world.origin.delete(TAG_REF);
    const message = await refusal();

    expect(world.origin.has(TAG_REF)).toBe(false);
    expect(message).toContain(`There is no tag ${TAG} and no public release of 0.3.0 now.`);
  });

  it("the tag goes while gh uploads: GitHub makes it again on the commit that was built, not on main's head", async () => {
    world.uploading = () => world.origin.delete(TAG_REF);
    await publishRelease(REPO, ports);

    expect(world.origin.get(TAG_REF)).toBe(HEAD);
  });

  it.each([
    ["is moved to another commit", () => void world.origin.set(TAG_REF, OTHER), /origin's tag v0\.3\.0 isn't on a1a1/],
    ["is gone after the release", () => void world.origin.delete(TAG_REF), /origin's tag v0\.3\.0 is gone/],
    ["can't be asked for", () => void (world.before["ls-remote"] = fail("no network")), /couldn't be asked/],
  ])(
    "the tag %s once the release is public: it stops, and never says it is published",
    async (_what, change, expected) => {
      const { gh } = ports;
      const changing: PublishPorts = {
        ...ports,
        gh: async (args) => {
          const answer = await gh(args);
          if (args[1] === "create") change();
          return answer;
        },
      };
      const message = await publishRelease(REPO, changing).then(
        () => "",
        (err: Error) => err.message,
      );

      expect(message).toMatch(expected);
      expect(message).toContain(`The release ${TAG} was made, but`);
      expect(message).not.toContain(REMOVE_THERE);
      expect(lines.join("\n")).not.toMatch(/is published/);
    },
  );

  it("the upload fails and leaves no release: it may have been public for a moment, so other code gets a new version", async () => {
    world.before["gh release create"] = fail("HTTP 500");
    const message = await refusal();

    expect(message).toContain("HTTP 500");
    expect(message).toContain("The release may have been public for a moment. If the code has to change");
    expect(message).toContain("such as 0.3.1");
    expect(message).toContain(TAG_ALONE);
    expect(message).toContain("run this command again: it goes on with the tag");
    expect(message).not.toContain(REMOVE_THERE);
    expect(message).not.toContain("gh release delete");
    expect(message).not.toMatch(/nothing was published|already published/i);
  });

  it("the upload fails half way: the draft goes first, which only support sees, and the tag is public", async () => {
    world.before["gh release create"] = () => {
      world.releases.push({ tagName: TAG, isDraft: true });
      throw new Error("upload stopped");
    };
    const message = await refusal();

    expect(message).toContain(`${TAG} is a draft release, which only support can see.`);
    expect(message).toContain(DELETE_DRAFT);
    expect(message.indexOf(TAG_ALONE)).toBeGreaterThan(message.indexOf(DELETE_DRAFT));
    expect(message).not.toContain(REMOVE_THERE);
  });

  it("gh fails but the release is public: it says so, how to check it, and never to remove the tag", async () => {
    world.before["gh release create"] = () => {
      world.releases.push({ tagName: TAG, isDraft: false });
      throw new Error("connection lost");
    };
    const message = await refusal();

    expect(message).toContain(`The release ${TAG} is public`);
    expect(message).toMatch(/Keep the tag/);
    expect(message).toContain(`gh release view ${TAG} --repo github.com/${REPO}`);
    expect(message).toContain("gh release edit <its tag>");
    expect(message).not.toMatch(/nothing was published/i);
    expect(message).not.toContain(REMOVE_THERE);
    expect(message).not.toContain(REMOVE_HERE);
  });

  it.each([
    ["the push", "git push"],
    ["the upload", "gh release create"],
  ])("after %s failed with the tag there, the same command publishes the same version", async (_what, call) => {
    world.before[call] = () => {
      world.origin.set(TAG_REF, HEAD);
      throw new Error("connection lost");
    };
    expect(await refusal()).toContain(TAG_ALONE);
    world.before = {};
    await publishRelease(REPO, ports);

    expect(world.releases.at(-1)).toEqual({ tagName: TAG, isDraft: false });
  });

  it("the new version it names can be published, with the old tag where it is", async () => {
    world.origin.set(TAG_REF, OTHER);
    const next = /such as (\d+\.\d+\.\d+)/.exec(await refusal())![1]!;
    world.files["package.json"] = JSON.stringify({ version: next });
    world.files["CHANGES.md"] = CHANGES.replace("## 0.3.0", `## ${next}\n\n- Again.\n\n## 0.3.0`);
    world.built = { version: next };
    world.answer = next;
    world.served = JSON.stringify({ version: next, sha256: SHA256 });
    await publishRelease(REPO, ports);

    expect(world.origin.get(TAG_REF)).toBe(OTHER);
    expect(world.origin.get(`refs/tags/v${next}`)).toBe(HEAD);
  });
});

describe("the read-back", () => {
  it("waits and asks again when the old release still answers", async () => {
    let asks = 0;
    world.served = () =>
      JSON.stringify(++asks < 3 ? { version: "0.2.0", sha256: "d4".repeat(32) } : { version: "0.3.0", sha256: SHA256 });
    await publishRelease(REPO, ports);

    expect(calls.filter((c) => c === "wait")).toHaveLength(2);
  });

  it.each([
    ["another version", JSON.stringify({ version: "0.2.0", sha256: SHA256 }), /another version/],
    ["another checksum", JSON.stringify({ version: "0.3.0", sha256: "d4".repeat(32) }), /another checksum/],
    ["something that isn't JSON", "<html>", /isn't a release\.json/],
    ["null", "null", /isn't a release\.json/],
    ["nothing, without a sign-in", fail("HTTP 404"), /couldn't be read without a sign-in/],
  ])("%s: it fails, and says the release was made and the tag stays", async (_what, served, expected) => {
    world.served = served;
    const message = await refusal();

    expect(message).toMatch(expected);
    expect(message).toContain(`The release ${TAG} was made`);
    expect(message).toMatch(/Keep the tag/);
    expect(message).not.toContain(REMOVE_THERE);
    expect(lines.join("\n")).not.toMatch(/is published/);
  });

  it("nothing, without a sign-in: it doesn't say the release is public, but that the repo may be private or GitHub slow", async () => {
    world.served = fail("HTTP 404");
    const message = await refusal();

    expect(message).not.toMatch(/is public, but/);
    expect(message).toMatch(/may be private, or GitHub may be slow/);
  });

  it("something wrong was read: it doesn't blame a private repo or a slow GitHub", async () => {
    world.served = JSON.stringify({ version: "0.3.0", sha256: "d4".repeat(32) });

    expect(await refusal()).not.toMatch(/may be private/);
  });

  const ROLL_BACK = "gh release edit <its tag>";

  it("says how to go back when an earlier release is out", async () => {
    world.served = "{}";

    expect(await refusal()).toContain(ROLL_BACK);
  });

  it.each([
    ["no other release", () => (world.releases = [])],
    ["only a draft besides", () => (world.releases = [{ tagName: "v0.2.0", isDraft: true }])],
  ])("with %s, it says there is none to go back to, and to use a new version", async (_what, set) => {
    set();
    world.served = "{}";
    const message = await refusal();

    expect(message).not.toContain(ROLL_BACK);
    expect(message).toContain("no earlier release");
    expect(message).toContain("such as 0.3.1");
  });
});

describe("the OAuth client in what is shown", () => {
  /** Everything the ports are asked, with the client in its error: the worst a tool could print. */
  const leak = `the tool printed ${ID}.apps.googleusercontent.com, ${ID} and ${SECRET}`;

  it.each([":CHANGES.md", "read the lists", "build ", "git push", "gh release create", "fetch "])(
    "is hidden when %j fails with it in its message",
    async (call) => {
      world.before[call] = fail(leak);
      const message = await refusal();

      expect([message, ...lines].join("\n")).not.toMatch(new RegExp(`${ID}|${SECRET}`));
    },
  );

  it("is hidden in the build's own lines", async () => {
    world.before["build "] = () => builds.length;
    const build = ports.build;
    await publishRelease(REPO, { ...ports, build: (opts) => (opts.log(leak), build(opts)) });

    expect(lines.join("\n")).toContain("the tool printed");
    expect(lines.join("\n")).not.toMatch(new RegExp(`${ID}|${SECRET}`));
  });

  it("is never an argument of git or gh", async () => {
    await publishRelease(REPO, ports);

    expect(calls.join("\n")).not.toMatch(new RegExp(`${ID}|${SECRET}`));
  });
});

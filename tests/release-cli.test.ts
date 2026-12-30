// npm run release's flags, and the ports it publishes through. The command runs here on made-up ports, never as a
// process: once a releases repo is named, a test that started the real one would publish. git is real only inside each
// test's own temp folder, with a bare repo there as its origin; gh is never started.

import { execFileSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { PassThrough } from "node:stream";
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { guardLists, type GuardPaths, type GuardPorts } from "../scripts/guard/cli";
import { TermIndex } from "../scripts/guard/lists";
import type * as RealPorts from "../scripts/guard/real-ports";
import type { BuildOptions, BuiltRelease } from "../scripts/release/archive";
import { main } from "../scripts/release/cli";
import type { RehearsalRequest } from "../scripts/release/rehearse";
import type { ServeRequest } from "../scripts/release/serve";
import { type PublishPorts, publishRelease } from "../scripts/release/publish";
import {
  APP_CLIENT_FILE,
  askInTerminal,
  commandIn,
  publicText,
  publishLists,
  realPublishPorts,
} from "../scripts/release/publish-ports";
import { PATHS } from "../src/shared/config";
import { COMMERZBANK_HEADER } from "../src/tools/import-bank-statement/formats/commerzbank";

/** What stands in for the guard's real ports and paths: empty until a test fills it, so no test reaches a real file. */
const guard = vi.hoisted(() => ({
  ports: {} as GuardPorts,
  paths: (): GuardPaths => {
    throw new Error("This test names no folders.");
  },
}));
vi.mock("../scripts/guard/real-ports", () => ({ realPorts: guard.ports, realPaths: () => guard.paths() }));

let tmp: string;
beforeEach(() => void (tmp = mkdtempSync(join(tmpdir(), "release-cli-"))));
afterEach(() => rmSync(tmp, { recursive: true, force: true }));

const BUILT: BuiltRelease = {
  version: "0.3.0",
  commit: "a1".repeat(20),
  node: "26.1.0",
  notes: ["A made-up fix."],
  archive: "/out/acu-intl-books-0.3.0.tar.gz",
  releaseJson: "/out/release.json",
  installScript: null,
  files: 3,
  bytes: 3 * 1024 * 1024,
  sha256: "c3".repeat(32),
};

/** Runs the command on made-up ports; what it printed, built and published. */
async function cli(argv: string[], publish: (repo: string | null) => Promise<void> = async () => {}) {
  const shown = {
    ...{ out: [] as string[], err: [] as string[], builds: [] as BuildOptions[], published: 0 },
    ...{ rehearsed: [] as RehearsalRequest[], served: [] as Omit<ServeRequest, "log">[] },
  };
  const code = await main(argv, {
    root: "/checkout",
    repo: null,
    build: (opts) => {
      shown.builds.push(opts);
      return BUILT;
    },
    publish: async (repo) => {
      shown.published++;
      await publish(repo);
    },
    rehearse: async (request) => void shown.rehearsed.push(request),
    serve: async (request) => void shown.served.push(request),
    log: (line) => void shown.out.push(line),
    error: (line) => void shown.err.push(line),
  });
  return { code, ...shown };
}

describe("npm run release", () => {
  it("--dry-run builds HEAD into release-output, publishes nothing and says so, as before", async () => {
    const run = await cli(["--dry-run"]);

    expect(run.code).toBe(0);
    expect(run.builds).toHaveLength(1);
    expect(run.builds[0]).toMatchObject({ root: "/checkout", commit: "HEAD", out: resolve("release-output") });
    expect(run.builds[0]!.publish).toBeUndefined();
    expect(run.published).toBe(0);
    expect(run.out).toEqual([
      "",
      "Release 0.3.0 (dry run), Node 26.1.0",
      "  /out/acu-intl-books-0.3.0.tar.gz",
      `  3 files, 3.0 MB, sha256 ${BUILT.sha256}`,
      "  /out/release.json",
      "Checks passed. Nothing was published.",
    ]);
  });

  it("--dry-run --out builds into that folder, as CI asks", async () => {
    expect((await cli(["--dry-run", "--out", tmp])).builds[0]!.out).toBe(tmp);
  });

  it.each([[[]], [["--out", "x"]], [["--dry-run", "--publish"]], [["--publish", "--out", "x"]], [["--publsh"]]])(
    "%j does nothing and exits 1",
    async (argv) => {
      const run = await cli(argv);

      expect(run).toMatchObject({ code: 1, builds: [], published: 0 });
      expect(run.err).toHaveLength(1);
    },
  );

  it("--publish with no releases repo named exits 1 with the reason, and touches no port", async () => {
    const untouched = new Proxy({} as PublishPorts, {
      get: (_, name) => {
        throw new Error(`It touched ${String(name)}.`);
      },
    });
    const run = await cli(["--publish"], (repo) => publishRelease(repo, untouched));

    expect(run.code).toBe(1);
    expect(run.err.join("\n")).toMatch(/^No releases repo is set yet/);
    expect(run.builds).toEqual([]);
  });

  it("--publish exits 1 with the message when publishing fails", async () => {
    const run = await cli(["--publish"], async () => {
      throw new Error("Stopped half way.");
    });

    expect(run).toMatchObject({ code: 1, err: ["Stopped half way."] });
  });
});

describe("npm run release's rehearsal modes", () => {
  const NONE = { builds: [], published: 0, rehearsed: [], served: [] };
  const BUILD = ["--rehearsal", "--client", "client.json", "--my-drive", "Demo folder"];

  it("--rehearsal takes the client, the folder, a version, the lists and where to put it", async () => {
    const plain = await cli(BUILD);
    const full = await cli([...BUILD, "--as", "0.3.1", "--lists", "--out", tmp]);

    const request = { client: resolve("client.json"), myDriveFolderName: "Demo folder" };
    expect(plain).toMatchObject({ code: 0, published: 0, builds: [], served: [] });
    expect(plain.rehearsed).toEqual([
      { ...request, as: null, lists: false, out: resolve("release-output/rehearsals") },
    ]);
    expect(full.rehearsed).toEqual([{ ...request, as: "0.3.1", lists: true, out: tmp }]);
  });

  it("--serve takes which is latest, the port and where they were built, and offers where --rehearsal builds", async () => {
    const out = resolve("release-output/rehearsals");
    expect((await cli(["--serve"])).served).toEqual([{ from: out, latest: null, port: 4320 }]);
    expect((await cli(["--serve", "--latest", "0.3.0", "--port", "5000", "--from", tmp])).served).toEqual([
      { from: tmp, latest: "0.3.0", port: 5000 },
    ]);
  });

  it.each([
    [["--rehearsal", "--publish"]],
    [[...BUILD, "--publish"]],
    [["--publish", ...BUILD]],
    [["--serve", "--publish"]],
  ])("%j is refused: a rehearsal is never published", async (argv) => {
    const run = await cli(argv);

    expect(run).toMatchObject({ code: 1, ...NONE });
    expect(run.err).toEqual(["A rehearsal is never published."]);
  });

  it.each([
    [["--rehearsal"]],
    [["--rehearsal", "--client", "client.json"]],
    [["--rehearsal", "--my-drive", "Demo folder"]],
    [["--rehearsal", "--dry-run"]],
    [[...BUILD, "--serve"]],
    [[...BUILD, "--latest", "0.3.0"]],
    [["--dry-run", "--client", "client.json"]],
    [["--dry-run", "--as", "0.3.1"]],
    [["--publish", "--as", "0.3.1"]],
    [["--publish", "--client", "client.json"]],
    [["--publish", "--lists"]],
    [["--serve", "--as", "0.3.1"]],
    [["--serve", "--port", "80"]],
    [["--serve", "--port", "0x1100"]],
    [["--serve", "--port", "70000"]],
    [["--client", "client.json", "--my-drive", "Demo folder"]],
  ])("%j does nothing and exits 1", async (argv) => {
    const run = await cli(argv);

    expect(run).toMatchObject({ code: 1, ...NONE });
    expect(run.err).toHaveLength(1);
  });
});

describe("the app's OAuth client file", () => {
  it("is in support's secrets folder, and isn't the command line's own client", () => {
    expect(dirname(APP_CLIENT_FILE)).toBe(dirname(PATHS.oauthClient));
    expect(APP_CLIENT_FILE).not.toBe(PATHS.oauthClient);
  });
});

describe("the real-data lists a release is checked against", () => {
  const PATHS_: GuardPaths = { realData: "/real", bankExports: "/exports", control: "/control", allow: "/allow.json" };
  const REAL: Record<string, string> = {
    "/allow.json": JSON.stringify({ termHashes: [], files: [], shapeFiles: [] }),
    "/real/config.json": JSON.stringify({ personalCards: ["4321"] }),
    "/real/config/vendor-aliases.json": JSON.stringify({ vendors: [], credits: [], creditDefault: "PAYMENT" }),
    "/real/downloads/302-5550001-0000001/invoice.pdf": "",
    "/real/downloads/receipts-inbox/manifest.json": JSON.stringify({ entries: [{ fileId: "canaryfile0001" }] }),
    // A file straight in downloads/ isn't a folder, and holds no manifest.
    "/real/downloads/note.txt": "",
    "/exports/2026.csv": COMMERZBANK_HEADER,
    "/control/real-data-terms.txt": "Canary Person\n",
  };
  const portsOn = (files: Record<string, string>, unreadable: string[] = []): GuardPorts => ({
    git: async () => {
      throw new Error("The lists need no git.");
    },
    readText: async (path) => (unreadable.includes(path) ? null : (files[path] ?? null)),
    readDir: async (path) => {
      if (unreadable.includes(path)) return null;
      const names = Object.keys(files)
        .filter((f) => f.startsWith(`${path}/`))
        .map((f) => f.slice(path.length + 1).split("/")[0]!);
      return names.length > 0 ? [...new Set(names)] : null;
    },
    writeText: async () => {
      throw new Error("The lists write nothing.");
    },
  });

  it("are the guard's own: the config's, the downloads', the names file's", async () => {
    const lists = await publishLists(portsOn(REAL), PATHS_);

    expect(lists).toMatchObject({ problems: [], warnings: [] });
    expect(
      lists.index!.kindsIn("Canary Person, card 4321, order 302-5550001-0000001, file canaryfile0001").sort(),
    ).toEqual(["card", "file-id", "named", "order-number"]);
  });

  it.each([
    ["/allow.json", /allow list/],
    ["/real/config.json", /config\.json/],
    ["/real/config/vendor-aliases.json", /bank exports/],
    ["/exports", /bank exports/],
    ["/exports/2026.csv", /bank exports/],
    ["/real/downloads", /downloads\//],
    ["/real/downloads/receipts-inbox/manifest.json", /manifest/],
  ])("can't be used without %s", async (missing, kind) => {
    const lists = await publishLists(portsOn(REAL, [missing]), PATHS_);

    expect(lists.index).toBeNull();
    expect(lists.problems.join(" ")).toMatch(kind);
  });

  it.each([
    ["the names file", "/control/real-data-terms.txt", /names file/],
    ["the names file's folder", "/control", /names file's folder/],
    ["a manifest's folder", "/real/downloads/receipts-inbox", /folder in downloads\//],
    ["an order's folder", "/real/downloads/302-5550001-0000001", /folder in downloads\//],
  ])("can't be used when %s is there and can't be read, which the guard alone passes over", async (_w, path, kind) => {
    const ports = portsOn(REAL, [path]);
    const lists = await publishLists(ports, PATHS_);

    expect((await guardLists(ports, PATHS_)).index).not.toBeNull();
    expect(lists.index).toBeNull();
    expect(lists.problems.join(" ")).toMatch(kind);
    expect(lists.problems.join(" ")).not.toMatch(/302|inbox|canary/i);
  });

  // The superuser can read any folder.
  it.skipIf(process.getuid?.() === 0)("can't be used when a folder on a real disk can't be read", async () => {
    const files = Object.entries(REAL).map(([path, text]) => [join(tmp, path), text] as const);
    for (const [path, text] of files) {
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, text);
    }
    const { realPorts: disk } = await vi.importActual<typeof RealPorts>("../scripts/guard/real-ports");
    const at = Object.fromEntries(
      Object.entries(PATHS_).map(([k, path]) => [k, join(tmp, path)]),
    ) as unknown as GuardPaths;
    expect(await publishLists(disk, at)).toMatchObject({ problems: [], warnings: [], index: expect.any(TermIndex) });

    const folder = join(tmp, "/real/downloads/receipts-inbox");
    chmodSync(folder, 0o000);
    try {
      expect((await publishLists(disk, at)).index).toBeNull();
    } finally {
      chmodSync(folder, 0o755);
    }
  });

  /** The files but the names file, with another in its folder when `folder` says the folder is there. */
  const noNamesFile = (folder: boolean): Record<string, string> => {
    const files: Record<string, string> = { ...REAL, ...(folder ? { "/control/other.json": "{}" } : {}) };
    delete files["/control/real-data-terms.txt"];
    return files;
  };

  it("warn when there is no names file, since it is optional", async () => {
    const lists = await publishLists(portsOn(noNamesFile(true)), PATHS_);

    expect(lists.index).not.toBeNull();
    expect(lists.warnings.join(" ")).toMatch(/names file/);
  });

  it("can't be used when the names file's folder can't be read: whether there is one isn't known", async () => {
    const lists = await publishLists(portsOn(noNamesFile(false)), PATHS_);

    expect(lists.index).toBeNull();
    expect(lists.problems.join(" ")).toMatch(/names file/);
  });

  // The ports exactly as index.ts makes them. The guard's own ports and paths are the made-up ones here (vi.mock, at
  // the top), so nothing reads a real file, and what is asked for shows.
  describe("through the real ports, as the command makes them", () => {
    const readings = (files: Record<string, string>, unreadable: string[] = []): string[] => {
      const read: string[] = [];
      const made = portsOn(files, unreadable);
      Object.assign(guard.ports, made, {
        readText: (path: string) => {
          read.push(path);
          return made.readText(path);
        },
      });
      guard.paths = () => PATHS_;
      return read;
    };

    it("read the app's own client, and no other file", async () => {
      const own = join(dirname(PATHS.oauthClient), "app-oauth-client.json");
      const read = readings({ [own]: "the app's client", [PATHS.oauthClient]: "the command line's client" });

      expect(await realPublishPorts(tmp, () => {}).readClient()).toBe("the app's client");
      expect(read).toEqual([own]);
    });

    it("read the command line's client from the program's own folder, not from this checkout", async () => {
      const programs = join(PATHS_.realData, ".secrets", "oauth-client.json");
      const read = readings({ [programs]: "the program's", [PATHS.oauthClient]: "this checkout's" });

      expect(await realPublishPorts(tmp, () => {}).commandLineClient()).toBe("the program's");
      expect(read).toEqual([programs]);
    });

    it("read the lists from the guard's own folders", async () => {
      readings(REAL);
      const lists = await realPublishPorts(tmp, () => {}).lists();

      expect(lists).toMatchObject({ problems: [], warnings: [] });
      expect(lists.index!.kindsIn("Canary Person")).toEqual(["named"]);
    });

    it.each(["/control/real-data-terms.txt", "/real/downloads/receipts-inbox"])(
      "refuse the lists when %s can't be read, as the guard alone doesn't",
      async (path) => {
        readings(REAL, [path]);

        expect((await realPublishPorts(tmp, () => {}).lists()).index).toBeNull();
      },
    );
  });
});

describe("the real command port", () => {
  it("hands arguments over as they are, never through a shell", async () => {
    const hostile = ["$(touch pwned)", "`touch pwned`", "; touch pwned", "a  b", "*", '"'];
    const printed = await commandIn(tmp, "printf")(["%s\\n", ...hostile]);

    expect(printed.split("\n").slice(0, -1)).toEqual(hostile);
    expect(() => readFileSync(join(tmp, "pwned"))).toThrow();
  });

  it("throws with the tool's own message when it fails, and never waits for an answer", async () => {
    await expect(commandIn(tmp, "cat")(["no-such-file"])).rejects.toThrow(/no-such-file/);
    expect(await commandIn(tmp, "cat")([])).toBe("");
  });

  it("stops one that hangs, and says so, rather than wait for ever", async () => {
    await expect(commandIn(tmp, "sleep", process.env, 100)(["30"])).rejects.toThrow(
      "sleep 30 didn't end within 0.1 seconds, so it was stopped.",
    );
  });
});

describe("the question in a terminal", () => {
  const QUESTION = "This goes public.\nType 0.3.0: ";
  /** Two ends that say whether they are a terminal, what the second was given to show, and the first's raw mode. */
  const ends = ({ input = true, output = true } = {}) => {
    const shown: string[] = [];
    const raw: boolean[] = [];
    const from = Object.assign(new PassThrough(), { isTTY: input, setRawMode: (on: boolean) => void raw.push(on) });
    const to = Object.assign(new PassThrough(), { isTTY: output });
    to.on("data", (chunk: Buffer) => shown.push(chunk.toString()));
    const seen = () => vi.waitFor(() => expect(shown.join("")).toContain("Type 0.3.0: "));
    return { from, to, shown, raw, seen };
  };

  it("shows the question, gives the line that is typed, and lets go of the terminal", async () => {
    const { from, to, shown, raw, seen } = ends();
    const answer = askInTerminal(QUESTION, from, to);
    await seen();
    from.write("0.3.0\r");

    expect(await answer).toBe("0.3.0");
    expect(shown.join("")).toContain("This goes public.\n");
    // Held on to, the command would publish and never end.
    expect(raw).toEqual([true, false, true, false]);
    expect(from.isPaused()).toBe(true);
  });

  it.each([
    ["the version and Return", "0.3.0\r", undefined],
    ["several lines", "0.3.0\r0.3.0\r\r", undefined],
    ["the version, with no Return yet", "0.3.0", undefined],
    ["the version, with the cursor moved back into it", "0.3.0\u001b[D\u001b[D", undefined],
    ["the version, in a terminal that can clear nothing", "0.3.0", "dumb"],
    ["the version and Return, in a terminal that can clear nothing", "0.3.0\r", "dumb"],
  ])("takes %s, typed before the question shows, for no answer", async (_what, early, term) => {
    vi.stubEnv("TERM", term);
    onTestFinished(() => void vi.unstubAllEnvs());
    const { from, to, seen } = ends();
    from.write(early);
    const asked = askInTerminal(QUESTION, from, to);
    await seen();
    const soon = await Promise.race([asked, new Promise((done) => setTimeout(done, 50, "still waiting"))]);
    from.write("no\r");

    expect(soon).toBe("still waiting");
    expect(await asked).toBe("no");
  });

  it.each([
    ["Ctrl-C", "0.3.0\u0003"],
    ["Ctrl-D", "\u0004"],
  ])("gives no answer after %s", async (_what, keys) => {
    const { from, to, raw, seen } = ends();
    const answer = askInTerminal(QUESTION, from, to);
    await seen();
    from.write(keys);

    expect(await answer).toBeNull();
    expect(raw.at(-1)).toBe(false);
  });

  it("gives no answer after a Ctrl-C from before the question, which then never shows", async () => {
    const { from, to, shown } = ends();
    from.write("\u0003");

    expect(await askInTerminal(QUESTION, from, to)).toBeNull();
    expect(shown.join("")).not.toContain("Type 0.3.0: ");
  });

  it("takes only the first line of a paste, and gives no answer when the input ends with no Return", async () => {
    const paste = ends();
    const first = askInTerminal(QUESTION, paste.from, paste.to);
    await paste.seen();
    paste.from.write("no\r0.3.0\r");
    expect(await first).toBe("no");

    const cut = ends();
    const none = askInTerminal(QUESTION, cut.from, cut.to);
    await cut.seen();
    cut.from.end("0.3.0");
    expect(await none).toBeNull();
  });

  it("is what the command asks through, and there it needs this process's own terminal", async () => {
    const own = ends();
    const input = vi.spyOn(process, "stdin", "get").mockReturnValue(own.from as unknown as typeof process.stdin);
    const output = vi.spyOn(process, "stdout", "get").mockReturnValue(own.to as unknown as typeof process.stdout);
    try {
      const real = realPublishPorts(tmp, () => {});
      expect(real.canAsk()).toBe(true);
      const answer = real.ask(QUESTION);
      await own.seen();
      own.from.write("no\r");
      expect(await answer).toBe("no");

      own.from.isTTY = false;
      expect(real.canAsk()).toBe(false);
      expect(await real.ask(QUESTION)).toBeNull();
    } finally {
      input.mockRestore();
      output.mockRestore();
    }
  });

  it.each([
    ["the answer comes from a pipe", { input: false }],
    ["the question goes to a file", { output: false }],
  ])("asks nothing and takes no answer when %s", async (_what, which) => {
    const { from, to, shown } = ends(which);
    from.write("0.3.0\r");

    expect(await askInTerminal(QUESTION, from, to)).toBeNull();
    expect(shown).toEqual([]);
  });
});

describe("the public read", () => {
  it("asks with no sign-in, and throws on anything but 200", async () => {
    const asked: { url: string; init: RequestInit | undefined }[] = [];
    const answer = (status: number) => async (url: string | URL | Request, init?: RequestInit) => {
      asked.push({ url: String(url), init });
      return new Response("text", { status });
    };

    expect(await publicText("https://example.org/release.json", answer(200))).toBe("text");
    expect(asked[0]!.url).toBe("https://example.org/release.json");
    expect(new Headers(asked[0]!.init?.headers).has("authorization")).toBe(false);
    expect(asked[0]!.init?.credentials).toBe("omit");
    await expect(publicText("https://example.org/release.json", answer(404))).rejects.toThrow(/404/);
  });
});

// The same command on real git, in a temp folder with a bare repo as its origin: the one repo, with the code, the tag
// and, in a made-up gh, the releases. The build is made up too. Only origin's address is read from another checkout,
// `named`, whose origin is on GitHub by name and is never asked anything.
describe("publishing on real git", () => {
  const REPO = "made-up-owner/made-up-app";
  const INSTALL = `RELEASES="\${BOOKS_RELEASES:-https://github.com/${REPO}/releases}"\n`;
  const TAG = "refs/tags/v0.3.0";
  let work: string;
  let origin: string;
  let named: string;
  let env: NodeJS.ProcessEnv;
  let releases: { tagName: string; isDraft: boolean }[];
  /** Each upload's archive, and where origin's tag was when it came. */
  let uploads: { archive: string; tagAt: string }[];
  let ghCreate: () => void;
  let build: () => void;
  /** What support types at the last question. */
  let answer: string | null;
  const git = (cwd: string, ...args: string[]): string =>
    execFileSync("git", args, { cwd, env, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
  const head = (): string => git(work, "rev-parse", "HEAD");
  /** Every tag origin has, with the commit it is on. */
  const tags = (): string => git(origin, "for-each-ref", "--format=%(refname) %(objectname)", "refs/tags");

  beforeEach(() => {
    work = join(tmp, "work");
    origin = join(tmp, "origin.git");
    named = join(tmp, "named");
    writeFileSync(
      join(tmp, "gitconfig"),
      "[user]\n\tname = Test\n\temail = test@example.org\n[tag]\n\tgpgSign = true\n",
    );
    env = {
      PATH: process.env.PATH,
      HOME: tmp,
      GIT_CONFIG_NOSYSTEM: "1",
      GIT_CONFIG_GLOBAL: join(tmp, "gitconfig"),
    };
    releases = [];
    uploads = [];
    ghCreate = () => {};
    build = () => {};
    answer = "0.3.0";
    git(tmp, "init", "-q", "--bare", "-b", "production", origin);
    git(tmp, "init", "-q", "-b", "production", work);
    git(tmp, "init", "-q", named);
    git(named, "remote", "add", "origin", `https://github.com/${REPO}.git`);
    const files = {
      "package.json": '{"version":"0.3.0"}\n',
      "CHANGES.md": "## 0.3.0\n\n- A made-up fix.\n",
      "launcher/install.sh": INSTALL,
      ".gitignore": "release-output/\n",
    };
    for (const [path, text] of Object.entries(files)) {
      mkdirSync(dirname(join(work, path)), { recursive: true });
      writeFileSync(join(work, path), text);
    }
    git(work, "add", ".");
    git(work, "commit", "-q", "-m", "Release 0.3.0");
    git(work, "remote", "add", "origin", origin);
    git(work, "push", "-q", "origin", "production");
  });

  const gh = async (args: readonly string[]): Promise<string> => {
    if (args[0] === "api") return "true\n";
    switch (args[1]) {
      case "list": {
        // Only the fields asked for, as gh does.
        const fields = args[args.indexOf("--json") + 1]!.split(",");
        const picked = releases.map((r) => Object.entries(r).filter(([name]) => fields.includes(name)));
        return JSON.stringify(picked.map((entries) => Object.fromEntries(entries)));
      }
      case "view":
        return JSON.stringify({ isDraft: releases.some((r) => r.tagName === args[2] && r.isDraft) });
      case "create":
        uploads.push({ archive: args[3]!, tagAt: git(origin, "rev-parse", "--verify", `refs/tags/${args[2]}`) });
        ghCreate();
        releases.push({ tagName: args[2]!, isDraft: false });
        return "";
      case "delete":
        releases = releases.filter((r) => r.tagName !== args[2]);
        return "";
      default:
        throw new Error(`The made-up gh doesn't know: ${args.join(" ")}`);
    }
  };
  const ports = (): PublishPorts => ({
    root: work,
    git: (args) => commandIn(args[0] === "remote" ? named : work, "git", env)(args),
    gh,
    readClient: async () =>
      JSON.stringify({
        installed: { client_id: "made-up.apps.googleusercontent.com", client_secret: "made-up-secret" },
      }),
    commandLineClient: async () =>
      JSON.stringify({
        installed: { client_id: "made-up-other.apps.googleusercontent.com", client_secret: "made-up-other-secret" },
      }),
    lists: async () => ({ index: new TermIndex([["canary person", "payee"]]), problems: [], warnings: [] }),
    build: ({ commit, out }) => {
      build();
      const built = git(work, "rev-parse", "--verify", `${commit}^{commit}`);
      return { ...BUILT, commit: built, archive: `/out/${built}.tar.gz`, installScript: `${out}/install.sh` };
    },
    fetchPublic: async () => JSON.stringify({ version: "0.3.0", sha256: BUILT.sha256 }),
    wait: async () => {},
    canAsk: () => true,
    ask: async () => answer,
    log: () => {},
  });
  const refusal = async (): Promise<string> =>
    publishRelease(REPO, ports()).then(
      () => "",
      (err: Error) => err.message,
    );
  /** Runs the git and gh commands a message gives, as support would paste them. Returns them. */
  const paste = async (message: string): Promise<string[]> => {
    const commands = message.split("\n").flatMap((line) => (/^ {2}(git|gh) /.test(line) ? [line.trim()] : []));
    for (const command of commands) {
      const [tool, ...args] = command.split(" ");
      if (tool === "git") git(work, ...args);
      else await gh(args);
    }
    return commands;
  };
  /** Support mends the code: a new commit, pushed to production, with the same version. */
  const mend = (): void => {
    git(work, "commit", "-q", "--allow-empty", "-m", "Mended");
    git(work, "push", "-q", "origin", "production");
  };
  const fails =
    (message: string, leave: () => void = () => {}) =>
    () => {
      leave();
      throw new Error(message);
    };

  it("puts one plain tag on origin, at production's head, though this git signs tags by default", async () => {
    await publishRelease(REPO, ports());

    expect(git(origin, "for-each-ref", "--format=%(refname) %(objecttype) %(objectname)")).toBe(
      `refs/heads/production commit ${head()}\n${TAG} commit ${head()}`,
    );
    expect(uploads).toEqual([{ archive: `/out/${head()}.tar.gz`, tagAt: head() }]);
    expect(git(work, "tag")).toBe("");
  });

  it("puts no tag anywhere when support doesn't type the version", async () => {
    answer = "no";

    expect(await refusal()).toContain("This run tagged and published nothing.");
    expect(tags() + git(work, "tag")).toBe("");
    expect(uploads).toEqual([]);
  });

  it("has no tag anywhere while it builds", async () => {
    let seen: string | null = null;
    build = () => void (seen = tags() + git(work, "tag"));
    await publishRelease(REPO, ports());

    expect(seen).toBe("");
  });

  it.each([
    ["an untracked file", () => writeFileSync(join(work, "note.txt"), "x"), /1 file isn't committed/],
    ["another branch", () => git(work, "switch", "-q", "-c", "main"), /on production/],
    ["a detached head", () => git(work, "switch", "-q", "--detach"), /on production/],
    ["a commit origin doesn't have", () => git(work, "commit", "-q", "--allow-empty", "-m", "Later"), /isn't origin's/],
    [
      "a production that moved on origin, which this checkout hasn't fetched",
      () => {
        const other = join(tmp, "other");
        git(tmp, "clone", "-q", origin, other);
        git(other, "commit", "-q", "--allow-empty", "-m", "Elsewhere");
        git(other, "push", "-q", "origin", "production");
      },
      /isn't origin's/,
    ],
  ])("refuses %s, and leaves no tag", async (_what, change, message) => {
    change();

    expect(await refusal()).toMatch(message);
    expect(git(work, "tag")).toBe("");
    expect(tags()).toBe("");
  });

  it("isn't stopped by an ignored folder, such as a dry run's", async () => {
    mkdirSync(join(work, "release-output"));
    writeFileSync(join(work, "release-output/release.json"), "{}");

    expect(await refusal()).toBe("");
  });

  // Origin's address as git itself gives it, for the addresses a checkout can have.
  it.each([
    ["ssh", ["remote", "set-url", "origin", `github.com:${REPO}.git`]],
    ["a short name that git's config spells out", ["remote", "set-url", "origin", `gh:${REPO}`]],
  ])("takes origin by %s", async (_what, set) => {
    git(named, "config", "url.github.com:.insteadOf", "gh:");
    git(named, ...set);

    expect(await refusal()).toBe("");
  });

  it.each([
    ["another repo", ["remote", "set-url", "origin", "https://github.com/made-up-owner/made-up-private.git"]],
    ["another repo to push to", ["remote", "set-url", "--push", "origin", "github.com:made-up-owner/other.git"]],
    ["none", ["remote", "remove", "origin"]],
  ])("refuses an origin that is %s, and leaves no tag", async (_what, set) => {
    git(named, ...set);

    expect(await refusal()).toMatch(/^This checkout's origin isn't github\.com\/made-up-owner\/made-up-app/);
    expect(tags()).toBe("");
  });

  it("refuses an origin that pushes to the repo first and to another repo too, which git lists only when asked for all", async () => {
    for (const url of [`https://github.com/${REPO}.git`, "github.com:made-up-owner/other.git"])
      git(named, "remote", "set-url", "--add", "--push", "origin", url);
    expect(git(named, "remote", "get-url", "--push", "origin")).toBe(`https://github.com/${REPO}.git`);

    expect(await refusal()).toMatch(/^This checkout's origin isn't github\.com\/made-up-owner\/made-up-app/);
    expect(tags()).toBe("");
  });

  it("reads the commit's own files, not this checkout's stand-in for one, which no push would send", async () => {
    const stand = join(tmp, "stand-in");
    writeFileSync(stand, "# Not the commit's\n");
    git(work, "replace", git(work, "rev-parse", "HEAD:launcher/install.sh"), git(work, "hash-object", "-w", stand));
    expect(git(work, "cat-file", "blob", "HEAD:launcher/install.sh")).toBe("# Not the commit's");

    expect(await refusal()).toBe("");
  });

  it("a build that fails leaves nothing on origin, and the mended commit is published", async () => {
    build = fails("The release check refused 1 file");
    expect(await refusal()).toContain("This run tagged and published nothing.");
    expect(tags()).toBe("");

    build = () => {};
    mend();
    expect(await refusal()).toBe("");
    expect(tags()).toBe(`${TAG} ${head()}`);
  });

  describe("after a failed upload", () => {
    it("with the tag alone: the next try goes on with it, on the same commit", async () => {
      ghCreate = fails("HTTP 500");
      const message = await refusal();
      expect(message).toContain("the tag v0.3.0, with no release");
      expect(tags()).toBe(`${TAG} ${head()}`);

      ghCreate = () => {};
      expect(await refusal()).toBe("");
      expect(tags()).toBe(`${TAG} ${head()}`);
      expect(releases).toEqual([{ tagName: "v0.3.0", isDraft: false }]);
    });

    it("with the tag alone, and the code mended: it gives nothing to paste, stops, and leaves the tag where it is", async () => {
      ghCreate = fails("HTTP 500");
      const old = head();
      expect(await paste(await refusal())).toEqual([]);
      ghCreate = () => {};
      mend();

      const there = await refusal();
      expect(there).toContain("v0.3.0 is already a tag on origin");
      expect(there).toContain("such as 0.3.1");
      expect(there).not.toMatch(/already published|was published/);
      expect(await paste(there)).toEqual([]);
      expect(tags()).toBe(`${TAG} ${old}`);
    });

    it("with a draft: the next try has support look at it and delete it, and then goes on with the tag", async () => {
      ghCreate = fails("upload stopped", () => releases.push({ tagName: "v0.3.0", isDraft: true }));
      const message = await refusal();
      expect(message).toContain("v0.3.0 is a draft release, which only support can see.");
      expect(message).toContain("the tag v0.3.0, with no release");
      expect(tags()).toBe(`${TAG} ${head()}`);

      ghCreate = () => {};
      expect(await paste(await refusal())).toEqual([
        `gh release view v0.3.0 --repo github.com/${REPO} --json isDraft`,
        `gh release delete v0.3.0 --repo github.com/${REPO}`,
      ]);
      expect(await refusal()).toBe("");
      expect(releases).toEqual([{ tagName: "v0.3.0", isDraft: false }]);
    });

    it("with the whole release public: it says so, keeps the tag, and the next try refuses the version", async () => {
      ghCreate = fails("connection lost", () => releases.push({ tagName: "v0.3.0", isDraft: false }));
      const message = await refusal();
      expect(message).toContain("The release v0.3.0 is public.");
      expect(message).not.toMatch(/--delete|tag -d/);
      expect(tags()).toBe(`${TAG} ${head()}`);

      expect(await refusal()).toMatch(/0\.3\.0 is already published/);
      expect(uploads).toHaveLength(1);
    });
  });

  it.each([
    ["on another commit", () => git(work, "push", "-q", "origin", `HEAD~1:${TAG}`)],
    [
      "that is annotated, on this commit",
      () => {
        git(work, "tag", "--no-sign", "-a", "-m", "Made by hand", "by-hand");
        git(work, "push", "-q", "origin", `by-hand:${TAG}`);
      },
    ],
  ])("refuses a tag of the version %s, and leaves it as it is", async (_what, put) => {
    mend();
    put();
    const before = tags();

    expect(await refusal()).toContain("v0.3.0 is already a tag on origin");
    expect(tags()).toBe(before);
    expect(uploads).toEqual([]);
  });

  it("refuses a tag of the version that is only in this checkout, and its command clears the way", async () => {
    git(work, "tag", "--no-sign", "v0.3.0", "HEAD");
    mend();

    expect(await paste(await refusal())).toEqual(["git tag -d v0.3.0"]);
    expect(await refusal()).toBe("");
    expect(tags()).toBe(`${TAG} ${head()}`);
  });

  it("never moves a tag that came to origin while it built: git refuses the push", async () => {
    mend();
    build = () => void git(work, "push", "-q", "origin", `HEAD~1:${TAG}`);

    expect(await refusal()).toContain("v0.3.0 is already a tag on origin");
    expect(tags()).toBe(`${TAG} ${git(work, "rev-parse", "HEAD~1")}`);
    expect(uploads).toEqual([]);
  });
});

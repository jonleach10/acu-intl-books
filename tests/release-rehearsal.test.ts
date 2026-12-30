// A rehearsal's own parts (#506): what --rehearsal refuses and shows, how the launcher's real scripts read under a
// rehearsal's names, and the local server, asked over real connections on 127.0.0.1. The build is a stand-in here
// (tests/release-build.test.ts has it), and every client, folder and version is made up.

import { createHash } from "node:crypto";
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { request, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TermIndex } from "../scripts/guard/lists";
import type { BuildOptions } from "../scripts/release/archive";
import { releaseJson } from "../scripts/release/notes";
import { rehearsalLauncher, RELEASES_LINE } from "../scripts/release/rehearsal";
import { buildRehearsal, type RehearsalPorts, type RehearsalRequest } from "../scripts/release/rehearse";
import { installScriptFor, serveRehearsals } from "../scripts/release/serve";
import { APP_CLIENT_FILE, commandLineClient, realPublishPorts } from "../scripts/release/publish-ports";

let tmp: string;
beforeEach(() => void (tmp = mkdtempSync(join(tmpdir(), "release-rehearsal-"))));
afterEach(() => rmSync(tmp, { recursive: true, force: true }));

const ID = "made-up-id";
const SECRET = "made-up-secret";
const CLIENT = JSON.stringify({
  installed: { client_id: `${ID}.apps.googleusercontent.com`, project_id: "made-up-project", client_secret: SECRET },
});
const LISTS = new TermIndex([["canary person", "payee"]]);
/** The settings that name the folders of the real files. */
const FOLDERS = ["GUARD_REAL_DATA_DIR", "GUARD_BANK_EXPORTS_DIR", "GUARD_CONTROL_DIR"];

describe("--rehearsal", () => {
  const REQUEST: RehearsalRequest = {
    client: "/made-up/test-account.json",
    myDriveFolderName: "Made-up demo folder",
    as: null,
    lists: false,
    out: "/out",
  };

  async function run(over: Partial<RehearsalRequest> = {}, ports: Partial<RehearsalPorts> = {}) {
    const seen = { lines: [] as string[], builds: [] as BuildOptions[], read: [] as string[], listed: 0, error: "" };
    await buildRehearsal(
      { ...REQUEST, ...over },
      {
        root: "/checkout",
        log: (line) => void seen.lines.push(line),
        lists: async () => {
          seen.listed++;
          return { index: LISTS, problems: [], warnings: ["There is no names file."] };
        },
        readText: async (path) => {
          seen.read.push(path);
          return CLIENT;
        },
        commandLineClient: async () => null,
        build: (opts) => {
          seen.builds.push(opts);
          return {
            ...{ version: opts.rehearsal?.as ?? "0.3.0", commit: "a1".repeat(20), node: "26.1.0", notes: [] },
            ...{ archive: "/out/x.tar.gz", releaseJson: "/out/release.json", installScript: "/out/install.sh" },
            ...{ files: 3, bytes: 1024, sha256: "c3".repeat(32) },
          };
        },
        ...ports,
      },
    ).catch((err: Error) => void (seen.error = err.message));
    return seen;
  }

  it("builds HEAD with the client's id and secret alone, and says nothing was published", async () => {
    const { builds, lines, listed, error } = await run({ as: "0.3.1" });

    expect(error).toBe("");
    expect(builds).toHaveLength(1);
    expect(builds[0]).toMatchObject({ root: "/checkout", commit: "HEAD", out: "/out" });
    expect(builds[0]!.publish).toBeUndefined();
    expect(builds[0]!.rehearsal).toMatchObject({ myDriveFolderName: "Made-up demo folder", as: "0.3.1", lists: null });
    expect(builds[0]!.rehearsal!.oauthClient).not.toContain("made-up-project");
    expect(lines.join("\n")).toMatch(/without the real-data lists\. Nothing was published\./);
    expect(listed).toBe(0);
  });

  it("--lists reads the lists a published release is checked against, and hands them to the build", async () => {
    const { builds, lines } = await run({ lists: true });

    expect(builds[0]!.rehearsal!.lists).toBe(LISTS);
    expect(lines).toContain("There is no names file.");
    expect(lines.join("\n")).toMatch(/with the real-data lists/);
  });

  it.each([
    ["can't be read", { index: null, problems: ["config.json can't be read."], warnings: [] }],
    ["hold nothing", { index: new TermIndex([]), problems: [], warnings: [] }],
  ])("--lists builds nothing when the lists %s", async (why, lists) => {
    const { builds, error } = await run({ lists: true }, { lists: async () => lists });

    expect(error).toContain(why);
    expect(builds).toEqual([]);
  });

  it.each([
    ["the program's own client, by its name", { client: APP_CLIENT_FILE }, /program's own client/],
    ["the same in capitals, as a Mac's disk reads it", { client: "/x/App-OAuth-Client.JSON" }, /program's own client/],
    ["a blank folder", { myDriveFolderName: "  " }, /--my-drive/],
    ["a version of two numbers", { as: "0.3" }, /--as/],
    ["a version that climbs", { as: "../0.3.1" }, /--as/],
    ["a version npm wouldn't read", { as: "0.03.1" }, /--as/],
  ])("refuses %s, with nothing read and nothing built", async (_what, over, why) => {
    const { error, read, builds } = await run(over);

    expect(error).toMatch(why);
    expect([read, builds]).toEqual([[], []]);
  });

  it.each([
    ["that can't be read", null],
    ["that isn't JSON", `{ ${SECRET}`],
    ["of a web client", JSON.stringify({ web: { client_id: ID, client_secret: SECRET } })],
    ["of a saved token", JSON.stringify({ refresh_token: SECRET })],
  ])("refuses a file %s, and never says what it held", async (_what, text) => {
    const { error, builds, lines } = await run({}, { readText: async () => text });

    expect(error).toMatch(/^The client's file/);
    expect(error + lines.join()).not.toContain(SECRET);
    expect(builds).toEqual([]);
  });

  /** A Desktop client's file, as the program's command line keeps its own. */
  const clientFile = (id: string, secret: string): string =>
    JSON.stringify({ installed: { client_id: `${id}.apps.googleusercontent.com`, client_secret: secret } });

  it("refuses the command line's own client, whatever its file is called and whichever secret it holds", async () => {
    for (const secret of [SECRET, "made-up-secret-before-this-one"]) {
      const { error, lines, builds } = await run({}, { commandLineClient: async () => clientFile(ID, secret) });

      expect(error).toBe("That is the program's own client, the command line's. A rehearsal takes the test account's.");
      expect(lines).toEqual([]);
      expect(builds).toEqual([]);
    }
  });

  it("builds with any other client, and says so when there was none of the program's to compare with", async () => {
    const compared = await run({}, { commandLineClient: async () => clientFile("another-id", "another-secret") });
    expect([compared.error, compared.builds.length]).toEqual(["", 1]);
    expect(compared.lines.join("\n")).not.toMatch(/another-|command line/);

    for (const text of [null, `{ ${SECRET}`]) {
      const { builds, lines } = await run({}, { commandLineClient: async () => text });
      expect(builds).toHaveLength(1);
      expect(lines[0]).toMatch(/^The program's command-line client can't be read/);
      expect(lines.join("\n")).not.toContain(SECRET);
    }
  });

  it("reads the command line's client from the program's own folder, not from this checkout", async () => {
    for (const setting of FOLDERS) vi.stubEnv(setting, tmp);
    try {
      expect(await commandLineClient()).toBeNull();
      mkdirSync(join(tmp, ".secrets"));
      writeFileSync(join(tmp, ".secrets/oauth-client.json"), CLIENT);
      expect(await commandLineClient()).toBe(CLIENT);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("builds nothing until it's told where the real files are, and shapes only doesn't stand in for them", async () => {
    vi.stubEnv("HOME", tmp);
    vi.stubEnv("GUARD_SHAPES_ONLY", "1");
    for (const setting of FOLDERS) vi.stubEnv(setting, undefined);
    try {
      const { error, builds } = await run({}, { commandLineClient });
      expect(error).toMatch(
        /^The guard can't find the real files, so nothing passes\. Nothing says where they are\.\n/,
      );
      expect(error).toContain("Write ~/.config/acu-intl-books/guard.json");
      expect(builds).toEqual([]);
      // What --publish compares the app's client with, and the lists it checks against, come from the same folders.
      const publish = realPublishPorts("/checkout", () => {});
      await expect(publish.commandLineClient()).rejects.toThrow(/can't find the real files/);
      await expect(publish.lists()).rejects.toThrow(/can't find the real files/);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("hides the client in whatever the build prints or throws", async () => {
    const { error, lines } = await run(
      {},
      {
        build: (opts) => {
          opts.log(`printed ${SECRET} and ${ID}.apps.googleusercontent.com`);
          throw new Error(`threw ${SECRET}`);
        },
      },
    );

    expect(lines.at(-1)).toMatch(/^printed /);
    expect(error).toMatch(/^threw /);
    expect(lines.join() + error).not.toMatch(/made-up-(secret|id)/);
  });
});

const LAUNCHER = join(import.meta.dirname, "..", "launcher");
const real = Object.fromEntries(readdirSync(LAUNCHER).map((n) => [n, readFileSync(join(LAUNCHER, n), "utf8")]));

describe("the launcher's own scripts, under a rehearsal's names", () => {
  const renamed = rehearsalLauncher(real);

  it("change in their names only", () => {
    expect(Object.keys(renamed)).toEqual(Object.keys(real));
    for (const [name, text] of Object.entries(renamed)) {
      const back = text
        .replaceAll("ACU Intl Books Rehearsal", "ACU Intl Books")
        .replaceAll("ACU Int'l Books Rehearsal", "ACU Int'l Books")
        .replaceAll("-rehearsal-", "-")
        .replaceAll("rehearsal-release", "release");
      expect(back, name).toBe(real[name]);
      expect(text, name).not.toMatch(/ACU Int'?l Books(?! Rehearsal)|acu-intl-books-(?!rehearsal-)/);
    }
  });

  it("name no place in the home folder but a rehearsal's own, and Applications itself", () => {
    // Every place a script names under $HOME, so a new one must be a rehearsal's too.
    const places = Object.values(renamed).flatMap((text) => text.match(/\$HOME[^"\n]*/g) ?? []);

    expect(places.length).toBeGreaterThan(2);
    for (const place of places)
      expect(place).toMatch(
        /^\$HOME\/(Library\/Application Support\/ACU Intl Books Rehearsal|Applications(\/ACU Intl Books Rehearsal\.app)?)$/,
      );
  });

  it.each(["install.sh", "launch.sh", "runtime.sh", "launcher.applescript"])("aren't made without %s", (name) => {
    expect(() => rehearsalLauncher({ ...real, [name]: "# another way\n" })).toThrow(`launcher/${name}`);
    const without = { ...real };
    delete without[name];
    expect(() => rehearsalLauncher(without)).toThrow(`launcher/${name}`);
  });

  // Each beside the old line, which stays: what the change of names can't reach.
  it.each([
    [
      "the app's folder with its spaces escaped",
      "launch.sh",
      "rm -rf ~/Library/Application\\ Support/ACU\\ Intl\\ Books/run",
    ],
    ["its name in two parts", "launch.sh", 'N=ACU; mkdir -p "$HOME/Library/Application Support/$N Intl Books/data"'],
    ["its name with the other part apart", "launch.sh", 'N=books; mkdir -p "$APP_HOME/../books_node_dist-$N"'],
    ["its name in two strings", "launcher.applescript", 'set appHome to "ACU" & " " & "Intl Books"'],
    ["its name's first word alone", "install.sh", "echo Acu"],
    ["its name's second word alone", "install.sh", 'echo "Int\'l"'],
    ["its name's last word alone", "install.sh", "echo books"],
    ["its shown name with the apostrophe escaped", "launch.sh", "osascript -e 'beep \"ACU Int'\\''l  Books\"'"],
    ["its name in capitals", "install.sh", 'echo "ACU INTL BOOKS"'],
    ["its name in an address", "install.sh", 'open "file:///Applications/ACU%20Int%27l%20Books.app"'],
    ["a place named for it", "install.sh", 'touch "$HOME/Library/LaunchAgents/org.example.acu-intl-books.plist"'],
    [
      "the archive under another name",
      "runtime.sh",
      'curl "$releases/download/v$version/acu_intl_books_$version.tar.gz"',
    ],
    ["an archive with no app's name", "runtime.sh", 'curl "$releases/download/v$version/app-$version.tar.gz"'],
    ["release.json by a variable", "launch.sh", 'M=release.json; curl "$releases/latest/download/$M"'],
    ["release.json at a quoted address", "launch.sh", 'curl "$releases"/"latest"/"download"/release.json'],
    ["the latest's address in parts", "launch.sh", 'D=latest/download; curl "$releases/$D/release.json"'],
    ["another file of a release's", "install.sh", 'curl "${RELEASES}/changes.json"'],
  ])("aren't made when one comes to hold %s", (_what, name, line) => {
    expect(() => rehearsalLauncher({ ...real, [name]: `${real[name]}\n${line}\n` })).toThrow(`launcher/${name}`);
  });

  it("aren't made when a new file of the launcher's holds the real app's name, and are when it holds none", () => {
    expect(() => rehearsalLauncher({ ...real, "extra.sh": "echo acu intl books\n" })).toThrow("launcher/extra.sh");
    const more = { ...real, "extra.sh": 'echo "ACU Intl Books"\ncurl "$releases/latest/download/release.json"\n' };
    expect(rehearsalLauncher(more)["extra.sh"]).toBe(
      'echo "ACU Intl Books Rehearsal"\ncurl "$releases/latest/download/rehearsal-release.json"\n',
    );
    const shown = { ...real, "extra.sh": "echo \"ACU Int'l Books isn't open\"\n" };
    expect(rehearsalLauncher(shown)["extra.sh"]).toBe("echo \"ACU Int'l Books Rehearsal isn't open\"\n");
  });
});

describe("the launcher's scripts, once install.sh names the app's public repo (#712)", () => {
  const ADDRESS = "https://github.com/made-up-owner/acu-intl-books/releases";
  const LINE = `  RELEASES="\${BOOKS_RELEASES:-${ADDRESS}}"`;
  /** The real install.sh with this in place of its line for the releases address, whatever that names today. */
  const install = (line: string): string => real["install.sh"]!.replace(RELEASES_LINE, () => line);
  const launcher = (line: string) => rehearsalLauncher({ ...real, "install.sh": install(line) });

  it("are made with every other name changed, and that line as it was", () => {
    const made = launcher(LINE);
    const lines = made["install.sh"]!.split("\n");

    expect(lines.filter((line) => line.includes("made-up-owner"))).toEqual([LINE]);
    const others = (text: string) => text.split("\n").filter((line) => !RELEASES_LINE.test(line));
    expect(others(made["install.sh"]!)).toEqual(others(rehearsalLauncher(real)["install.sh"]!));
  });

  it("ask --serve's own address, with the repo's gone", () => {
    const served = installScriptFor(launcher(LINE)["install.sh"]!, "http://127.0.0.1:4320/releases");

    expect(served).toContain('RELEASES="${BOOKS_RELEASES:-http://127.0.0.1:4320/releases}"');
    expect(served).not.toContain("made-up-owner");
  });

  it.each([
    ["a second time", `${LINE}\n${LINE}`],
    ["with no variable for the tests", `  RELEASES="${ADDRESS}"`],
    ["by another variable", LINE.replace("BOOKS_RELEASES", "ELSEWHERE")],
    ["on another host", LINE.replace("github.com", "example.org")],
    ["with a download after it", LINE.replace("/releases}", "/releases/latest/download}")],
    ["with a command in it", LINE.replace("made-up-owner", "$(echo made-up-owner)")],
    ["with more on its line", `${LINE}; open "$HOME/Applications/ACU"`],
    ["in a comment beside it", `${LINE}\n  # ${ADDRESS}`],
    ["beside the app's name in two parts", `${LINE}\n  N=books`],
  ])("aren't made when it stands there %s", (_what, line) => {
    expect(() => launcher(line)).toThrow("launcher/install.sh names the real app or its release");
  });

  it.each(["launch.sh", "runtime.sh", "launcher.applescript", "extra.sh"])(
    "aren't made when %s holds the address too, not even in the very same line",
    (name) => {
      for (const line of [LINE, `# ${ADDRESS}`]) {
        const files = { ...real, "install.sh": install(LINE), [name]: `${real[name] ?? ""}\n${line}\n` };
        expect(() => rehearsalLauncher(files)).toThrow(`launcher/${name}`);
      }
    },
  );
});

describe("the address in a served install.sh", () => {
  it("is the server's, in place of the releases repo's or its placeholder, and nothing else changes", () => {
    const at = "http://127.0.0.1:4320/releases";
    const filled = installScriptFor(real["install.sh"]!, at);

    const changed = filled.split("\n").filter((line, i) => line !== real["install.sh"]!.split("\n")[i]);
    expect(changed).toEqual([`  RELEASES="\${BOOKS_RELEASES:-${at}}"`]);
    const named = real["install.sh"]!.replace("github.com/OWNER/REPO/releases}", "github.com/a-owner/a.repo/releases}");
    expect(installScriptFor(named, at)).toContain(changed[0]);
  });

  it("can't be filled in when the script has no such line, or two", () => {
    expect(() => installScriptFor("echo hello\n", "x")).toThrow(/install\.sh/);
    expect(() => installScriptFor(`${real["install.sh"]}\n${real["install.sh"]}`, "x")).toThrow(/install\.sh/);
  });
});

describe("--serve", () => {
  let servers: Server[];
  let lines: string[];
  beforeEach(() => {
    servers = [];
    lines = [];
  });
  afterEach(async () => {
    for (const server of servers) await new Promise((done) => server.close(done));
  });

  /** A built rehearsal: a made-up archive, its release.json and the real install.sh under a rehearsal's names. */
  function built(version: string, archive = `made-up archive ${version}`): string {
    const dir = join(tmp, version);
    mkdirSync(dir, { recursive: true });
    const sha256 = createHash("sha256").update(archive).digest("hex");
    writeFileSync(join(dir, `acu-intl-books-rehearsal-${version}.tar.gz`), archive);
    writeFileSync(join(dir, "release.json"), releaseJson({ version, node: "26.1.0", notes: [], sha256 }));
    writeFileSync(join(dir, "install.sh"), rehearsalLauncher(real)["install.sh"]!);
    return dir;
  }

  async function serve(latest: string | null = null, port = 0): Promise<number> {
    const server = await serveRehearsals({ from: tmp, latest, port, log: (line) => void lines.push(line) });
    servers.push(server);
    return (server.address() as AddressInfo).port;
  }

  /** One request, its path sent as it is written: fetch would tidy it first. */
  function ask(port: number, path: string, opts: { method?: string; headers?: Record<string, string> } = {}) {
    return new Promise<{ status: number; body: string; headers: Record<string, unknown> }>((resolve, reject) => {
      const req = request({ host: "127.0.0.1", port, path, agent: false, ...opts }, (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (d: Buffer) => chunks.push(d));
        res.on("end", () =>
          resolve({ status: res.statusCode!, body: Buffer.concat(chunks).toString("utf8"), headers: res.headers }),
        );
      });
      req.on("error", reject);
      req.end();
    });
  }
  const LATEST = "/releases/latest/download/rehearsal-release.json";

  it("answers the addresses the scripts ask for, and prints the one command to paste", async () => {
    built("0.3.0");
    built("0.3.1");
    const port = await serve();

    expect(JSON.parse((await ask(port, LATEST)).body)).toMatchObject({ version: "0.3.1" });
    for (const v of ["0.3.0", "0.3.1"])
      expect((await ask(port, `/releases/download/v${v}/acu-intl-books-rehearsal-${v}.tar.gz`)).body).toBe(
        `made-up archive ${v}`,
      );
    const install = (await ask(port, "/releases/latest/download/install.sh")).body;
    expect(install).toContain(`RELEASES="\${BOOKS_RELEASES:-http://127.0.0.1:${port}/releases}"`);
    expect(lines.filter((l) => l.startsWith("curl"))).toEqual([
      `curl -fsSL http://127.0.0.1:${port}/releases/latest/download/install.sh | /bin/bash`,
    ]);
    expect(lines).toContain("  0.3.1 (latest)");
  });

  it("offers the newest as the latest by its numbers, or the one --latest names", async () => {
    for (const v of ["0.3.9", "0.3.10", "0.2.0"]) built(v);

    expect(JSON.parse((await ask(await serve(), LATEST)).body)).toMatchObject({ version: "0.3.10" });
    expect(JSON.parse((await ask(await serve("0.2.0"), LATEST)).body)).toMatchObject({ version: "0.2.0" });
    await expect(serve("0.4.0")).rejects.toThrow(/no rehearsal 0\.4\.0.*0\.3\.10, 0\.3\.9, 0\.2\.0/);
  });

  it("listens on the loopback address only", async () => {
    built("0.3.0");
    await serve();

    // What the system says it is bound to: one on every address would answer the scripts just the same.
    expect(servers[0]!.address()).toMatchObject({ address: "127.0.0.1", family: "IPv4" });
  });

  it.each<[string, Record<string, string>]>([
    ["another name for this Mac, as a page that rebinds its own name sends", { host: "evil.example:4320" }],
    ["the address with another port", { host: "127.0.0.1:1" }],
    ["localhost, which the scripts never use", { host: "localhost" }],
    ["a page's origin", { origin: "https://evil.example" }],
    ["a page's own fetch with no origin", { "sec-fetch-site": "cross-site" }],
    ["an address typed in a browser", { "sec-fetch-mode": "navigate" }],
    ["a link followed from a page", { referer: "https://evil.example/" }],
  ])("refuses a request with %s", async (_what, headers) => {
    built("0.3.0");
    const port = await serve();
    const refused = await ask(port, LATEST, { headers });

    expect(refused.status).toBe(403);
    expect(refused.body).not.toContain("0.3.0");
    expect(refused.headers["access-control-allow-origin"]).toBeUndefined();
  });

  it.each([
    "/",
    "/releases",
    "/releases/latest/download/",
    "/releases/latest/download/../../../secret.txt",
    "/releases/latest/download/..%2f..%2f..%2fsecret.txt",
    "/releases/download/v0.3.0/../../secret.txt",
    "/releases/download/v0.3.0/%2e%2e/%2e%2e/secret.txt",
    "/releases/download/v0.3.0/install.sh",
    "/releases/download/v0.3.0/acu-intl-books-0.3.0.tar.gz",
    "//releases/latest/download/rehearsal-release.json",
    "/releases/latest/download/release.json",
    "/releases/latest/download/rehearsal-release.json?x=1",
    "/releases/latest/download/rehearsal-release.json/",
    "/__proto__",
    "http://127.0.0.1/releases/latest/download/rehearsal-release.json",
  ])("has no file at %s", async (path) => {
    built("0.3.0");
    writeFileSync(join(tmp, "secret.txt"), "made-up secret");
    const answer = await ask(await serve(), path);

    expect(answer.status).toBe(404);
    expect(answer.body).not.toContain("secret");
  });

  it("only gives files: any method but GET and HEAD is refused", async () => {
    built("0.3.0");
    const port = await serve();

    for (const method of ["POST", "PUT", "DELETE", "OPTIONS"])
      expect((await ask(port, LATEST, { method })).status).toBe(405);
    expect(await ask(port, LATEST, { method: "HEAD" })).toMatchObject({ status: 200, body: "" });
  });

  it("offers nothing that isn't a whole rehearsal: a link, a half-written build, a dry run's or a release's", async () => {
    built("0.3.0");
    writeFileSync(join(built("0.3.1"), "acu-intl-books-rehearsal-0.3.1.tar.gz"), "changed since");
    rmSync(join(built("0.3.2"), "install.sh"));
    const release = built("0.3.3");
    renameSync(join(release, "acu-intl-books-rehearsal-0.3.3.tar.gz"), join(release, "acu-intl-books-0.3.3.tar.gz"));
    writeFileSync(join(tmp, "elsewhere"), "made-up archive 0.3.4");
    const linked = built("0.3.4");
    rmSync(join(linked, "acu-intl-books-rehearsal-0.3.4.tar.gz"));
    symlinkSync(join(tmp, "elsewhere"), join(linked, "acu-intl-books-rehearsal-0.3.4.tar.gz"));
    symlinkSync(join(tmp, "0.3.0"), join(tmp, "0.3.5"));
    mkdirSync(join(tmp, "notes"));
    const port = await serve();

    expect(lines[5]).toMatch(/^Offering 1 rehearsal /);
    expect(lines.slice(0, 5).every((l) => /isn't a whole rehearsal/.test(l))).toBe(true);
    expect(JSON.parse((await ask(port, LATEST)).body)).toMatchObject({ version: "0.3.0" });
    for (const v of ["0.3.1", "0.3.2", "0.3.3", "0.3.4", "0.3.5"])
      expect((await ask(port, `/releases/download/v${v}/acu-intl-books-rehearsal-${v}.tar.gz`)).status).toBe(404);
  });

  it("says when nothing is built, whether or not the folder is there", async () => {
    await expect(serve()).rejects.toThrow(/Build one first/);
    rmSync(tmp, { recursive: true });
    await expect(serve()).rejects.toThrow(/Build one first/);
  });

  it("says when the port is taken, and what a change of port means, rather than take another", async () => {
    built("0.3.0");
    const port = await serve();
    lines = [];

    await expect(serve(null, port)).rejects.toThrow(new RegExp(`Port ${port} is in use.*--port.*paste the command`));
    expect(lines).toEqual([]);
  });

  it("gives what it read and checked at its start, whatever takes a file's place or is removed since", async () => {
    const dir = built("0.3.0");
    const port = await serve();
    const archive = "acu-intl-books-rehearsal-0.3.0.tar.gz";
    writeFileSync(join(tmp, "secret.txt"), "made-up secret, longer than what it stands in for ".repeat(20));
    rmSync(join(dir, "release.json"));
    symlinkSync(join(tmp, "secret.txt"), join(dir, "release.json"));
    writeFileSync(join(dir, archive), "changed since");

    expect(JSON.parse((await ask(port, LATEST)).body)).toMatchObject({ version: "0.3.0" });
    rmSync(dir, { recursive: true });
    const given = await ask(port, `/releases/download/v0.3.0/${archive}`);
    expect(given.body).toBe("made-up archive 0.3.0");
    expect(given.headers["content-length"]).toBe(String(given.body.length));
  });
});

// The release archive's check (#78, plan 78 §4.1 step 4): checkArchive refuses anything that isn't the app, real data's
// file names, native code, and in our own files any shape real data or an ID takes. Made-up file lists and contents.

import { join, resolve } from "node:path";
import { build, mergeConfig, type Plugin } from "vite";
import { describe, expect, it } from "vitest";
import { TermIndex } from "../scripts/guard/lists";
import { childEnv } from "../scripts/release/archive";
import { type ArchiveFile, checkArchive, type CheckOptions, checkPacked } from "../scripts/release/check";
import releaseScreens from "../scripts/release/vite.screens.config";
import { claudeLogin, githubToken } from "./guard-plants";

/** A made-up archive file with text contents. */
function file(path: string, text = "export const x = 1;\n"): ArchiveFile {
  return { path, read: () => Buffer.from(text) };
}

/** A clean dry-run archive: the server, the screens, production node_modules and the release's own files. */
function clean(): ArchiveFile[] {
  return [
    file("server/index.js"),
    file("server/session-abc123.js"),
    file("screens/index.html", "<!doctype html><title>ACU Int'l Books</title>"),
    file("screens/assets/index-a1b2c3.js"),
    file("node_modules/hono/package.json", '{"name":"hono"}'),
    file("node_modules/hono/dist/index.js"),
    file("package.json", '{"name":"acu-intl-books","version":"0.3.0"}'),
    file("package-lock.json", "{}"),
    file("launcher/launch.sh", "#!/bin/bash\n"),
    file("release.json", '{\n  "v": 1,\n  "version": "0.3.0"\n}\n'),
    file("changes.json", '{"v":1,"entries":[]}'),
  ];
}

const DRY = { publish: false } as const;
/** Made-up list terms, normalised as listsFrom gives them. */
const LISTS = new TermIndex([
  ["canary person", "payee"],
  ["canary müller", "payee"],
  ["4321", "card"],
]);
const PUBLISH: CheckOptions = { publish: true, lists: LISTS };
const REHEARSAL: CheckOptions = { publish: false, rehearsal: true, lists: null };

/** The paths a check names, so a test reads as a list. */
function refused(files: ArchiveFile[], opts: CheckOptions = DRY): string[] {
  return checkArchive(files, opts).map((f) => f.path);
}

describe("checkArchive", () => {
  it("passes a clean dry-run archive", () => {
    expect(checkArchive(clean(), DRY)).toEqual([]);
  });

  it.each([
    "config.json",
    "server/config.json",
    ".secrets/oauth-client.json",
    "node_modules/some-package/.secrets/token.json",
    ".profiles/amazon/Cookies",
    "downloads/receipts-inbox/manifest.json",
    "screens/downloads/x.pdf",
    "config/vendor-aliases.json",
    "fixtures-private/sheet-2026.csv",
    "problem-reports/20261102-100000-aaaaaa-error.txt",
    ".env.local",
    "node_modules/some-package/.env",
    "server/.envrc",
    "Config.JSON",
  ])("refuses %s, a real-data or credential name, at any depth", (path) => {
    expect(refused([...clean(), file(path)])).toEqual([path]);
  });

  it("refuses a native addon anywhere", () => {
    expect(refused([...clean(), file("node_modules/fast-thing/build/Release/addon.node")])).toEqual([
      "node_modules/fast-thing/build/Release/addon.node",
    ]);
  });

  it.each([
    ["64-bit", [0xcf, 0xfa, 0xed, 0xfe]],
    ["32-bit", [0xce, 0xfa, 0xed, 0xfe]],
    ["universal", [0xca, 0xfe, 0xba, 0xbe]],
  ])("refuses a %s Mach-O file in node_modules, whatever its name", (_kind, magic) => {
    const binary: ArchiveFile = {
      path: "node_modules/some-tool/bin/helper",
      read: () => Buffer.from([...magic, 0, 0, 0, 7]),
    };
    expect(refused([...clean(), binary])).toEqual(["node_modules/some-tool/bin/helper"]);
  });

  it.each([
    ["a DE00 IBAN", "const iban = 'DE00123456780000000000';"],
    ["a grouped IBAN", "const iban = 'DE00 1234 5678 0000 0000 00';"],
    ["a long digit run", "const ref = '123456789012';"],
    ["an email address", "const who = 'someone@example.org';"],
    ["a 44-character ID shape", "const sheet = '1aBcDeFgHiJkLmNoPqRsTuVwXyZ0123456789_-AbCd';"],
  ])("refuses %s in our own files", (_kind, text) => {
    for (const path of ["server/index.js", "screens/assets/index-a1b2c3.js", "release.json", "changes.json"]) {
      expect(refused([...clean().filter((f) => f.path !== path), file(path, text)])).toEqual([path]);
    }
  });

  it("allows the same shapes in node_modules: third-party code isn't scanned", () => {
    const text = "DE00123456780000000000 123456789012 someone@example.org 1aBcDeFgHiJkLmNoPqRsTuVwXyZ0123456789_-AbCd";
    expect(refused([...clean(), file("node_modules/some-package/README.md", text)])).toEqual([]);
  });

  it("allows them in screens/third-party/, where the release build puts only chunks made of node_modules, and nowhere else in screens/", () => {
    const text = "case 1073741823: return 536870912;";
    expect(refused([...clean(), file("screens/third-party/vendor-x1Y2z3.js", text)])).toEqual([]);
    expect(refused([...clean(), file("screens/third-party/vendor-x1Y2z3.css", text)])).toEqual([
      "screens/third-party/vendor-x1Y2z3.css",
    ]);
    expect(refused([...clean(), file("screens/third-party/deeper/vendor-x1Y2z3.js", text)])).toEqual([
      "screens/third-party/deeper/vendor-x1Y2z3.js",
    ]);
    expect(refused([...clean(), file("screens/vendor-x1Y2z3.js", text)])).toEqual(["screens/vendor-x1Y2z3.js"]);
    expect(refused([...clean(), file("server/third-party/vendor-x1Y2z3.js", text)])).toEqual([
      "server/third-party/vendor-x1Y2z3.js",
    ]);
  });

  // Review of deb77a9, Bugs 2: the third-party chunk was known by its name alone, so our own module vendor-rules.ts,
  // loaded with import(), landed in screens/assets/vendor-rules-<hash>.js and went unscanned.
  it.each([
    ["a DE00 IBAN", "const iban = 'DE00123456780000000000';"],
    ["a long digit run", "const ref = '123456789012';"],
    ["an email address", "const who = 'someone@example.org';"],
    ["a 44-character ID shape", "const sheet = '1aBcDeFgHiJkLmNoPqRsTuVwXyZ0123456789_-AbCd';"],
  ])("refuses %s in screens/assets/vendor-*.js: a chunk's name never makes it third-party", (_kind, text) => {
    for (const own of ["screens/assets/vendor-rules-Cq3xT9aB.js", "screens/assets/vendor-Db-_YT-E.js"]) {
      expect(refused([...clean(), file(own, text)])).toEqual([own]);
    }
  });

  it("names what it found, never the value", () => {
    const findings = checkArchive([...clean(), file("server/extra.js", "x = 'DE00123456780000000000';")], DRY);

    expect(findings).toHaveLength(1);
    expect(JSON.stringify(findings)).not.toContain("DE00123456780000000000");
    expect(findings[0]!.why).toMatch(/bank identifier/);
  });

  it.each(["README.md", "src/app/server/main.ts", "tests/app.test.ts", "dist/server/index.js", "launcher2/x.sh"])(
    "refuses %s, outside the allowlist",
    (path) => {
      expect(refused([...clean(), file(path)])).toEqual([path]);
    },
  );

  it("refuses an OAuth client in a dry run: only a published release carries it", () => {
    expect(refused([...clean(), file("oauth-client.json", '{"installed":{}}')])).toEqual(["oauth-client.json"]);
  });

  it("refuses a published archive with no OAuth client, and passes one with it", () => {
    expect(checkArchive(clean(), PUBLISH)).toEqual([{ path: "oauth-client.json", why: expect.any(String) }]);
    expect(checkArchive([...clean(), file("oauth-client.json", '{"installed":{}}')], PUBLISH)).toEqual([]);
  });

  it("refuses an archive with no server or no screens", () => {
    expect(refused(clean().filter((f) => f.path !== "server/index.js"))).toEqual(["server/index.js"]);
    expect(refused(clean().filter((f) => f.path !== "screens/index.html"))).toEqual(["screens/index.html"]);
  });

  it("allows a link inside the archive, as npm's .bin links, and refuses one that points out of it", () => {
    const link = (path: string, target: string): ArchiveFile => ({ path, link: target, read: () => Buffer.alloc(0) });

    expect(refused([...clean(), link("node_modules/.bin/tool", "../some-tool/bin/tool.js")])).toEqual([]);
    expect(refused([...clean(), link("node_modules/.bin/tool", "../../../.secrets")])).toEqual([
      "node_modules/.bin/tool",
    ]);
    expect(refused([...clean(), link("node_modules/.bin/tool", "/Users/someone/.secrets")])).toEqual([
      "node_modules/.bin/tool",
    ]);
  });

  it("refuses a path that climbs out of the archive or starts at the root", () => {
    expect(refused([...clean(), file("server/../../etc/x")])).toEqual(["server/../../etc/x"]);
    expect(refused([...clean(), file("/server/index.js")])).toEqual(["/server/index.js"]);
  });

  it.each([
    ["a Claude login", claudeLogin()],
    ["a GitHub token", githubToken()],
  ])("refuses %s in our own files, in a dry run too, and never prints it", (kind, secret) => {
    const findings = checkArchive([...clean(), file("server/extra.js", `const key = "${secret}";`)], DRY);

    expect(findings.map((f) => f.path)).toEqual(["server/extra.js"]);
    expect(findings[0]!.why).toContain(kind);
    expect(JSON.stringify(findings)).not.toContain(secret);
  });
});

describe("checkArchive for a published release: the real-data lists", () => {
  /** A clean published archive with one file more, or one replaced. */
  const withFile = (path: string, text: string): ArchiveFile[] => [
    ...clean().filter((f) => f.path !== path),
    file("oauth-client.json", '{"installed":{}}'),
    file(path, text),
  ];

  it.each([
    "server/index.js",
    "server/extra.js",
    "screens/assets/index-a1b2c3.js",
    "launcher/install.sh",
    "release.json",
    "changes.json",
    "package.json",
    "package-lock.json",
  ])("refuses a listed value in %s, naming the file and the kind only", (path) => {
    const findings = checkArchive(withFile(path, '"paid Canary Person, card 4321"'), PUBLISH);

    expect(findings.map((f) => f.path)).toEqual([path]);
    expect(findings[0]!.why).toContain("a name from the bank's transfers");
    expect(findings[0]!.why).toContain("a card's last four");
    expect(JSON.stringify(findings)).not.toMatch(/canary|person|4321/i);
  });

  it.each([
    ["a line break in the source", "Canary\nPerson"],
    ["an escaped line break", String.raw`"Canary\nPerson"`],
    ["an escaped letter", String.raw`"Canary M\u00fcller"`],
    ["an escaped letter in braces", String.raw`"Canary M\u{FC}ller"`],
    ["an escaped byte", String.raw`"Canary M\xfcller"`],
    ["a letter and its accent apart", "Canary Mu\u0308ller"],
  ])("finds one the build wrote with %s", (_how, text) => {
    expect(refused(withFile("server/extra.js", text), PUBLISH)).toEqual(["server/extra.js"]);
  });

  it.each([
    ["an HTML entity", "Canary M&uuml;ller"],
    ["an HTML entity in capitals", "CANARY M&Uuml;LLER"],
    ["an HTML entity for a space", "Canary&nbsp;Person"],
    ["a numeric HTML entity", "Canary M&#252;ller"],
    ["a hexadecimal HTML entity", "Canary M&#xFC;ller"],
    ["a percent escape", "?q=Canary%20Person"],
    ["a percent escape of two bytes", "canary%20m%C3%BCller"],
    ["a percent escape inside a JavaScript escape's text", String.raw`"\u0043anary%20Person"`],
  ])("finds one written with %s", (_how, text) => {
    expect(refused(withFile("server/extra.js", text), PUBLISH)).toEqual(["server/extra.js"]);
  });

  it.each([
    ["a percent sign that is no escape", "100% Canary, 5 %Person"],
    ["a percent escape that is no text", "Canary%FFPerson%"],
    ["an entity too large to be a character", "&#x110000; &#99999999;"],
  ])("isn't stopped by %s", (_how, text) => {
    expect(() => refused(withFile("server/extra.js", text), PUBLISH)).not.toThrow();
  });

  it.each([
    ["little-endian", (text: string) => Buffer.from(text, "utf16le")],
    ["big-endian", (text: string) => Buffer.from(text, "utf16le").swap16()],
    [
      "little-endian, at an odd place in a binary file",
      (text: string) => Buffer.from(`\0${text}`, "utf16le").subarray(1),
    ],
  ])("finds one in %s UTF-16", (_order, bytes) => {
    const inFile = (text: string): ArchiveFile[] => [
      ...withFile("server/index.js", "x"),
      { path: "launcher/launcher.scpt", read: () => bytes(text) },
    ];

    expect(refused(inFile("paid Canary Müller, twice"), PUBLISH)).toEqual(["launcher/launcher.scpt"]);
    expect(refused(inFile("paid nobody, twice"), PUBLISH)).toEqual([]);
  });

  it.each(["canary-person", "Canary%20Person", "canary%20m%C3%BCller"])(
    "finds %s in a file's name, and hides it there",
    (name) => {
      const findings = checkArchive(withFile(`screens/assets/${name}-a1.js`, "x"), PUBLISH);

      expect(findings).toHaveLength(1);
      expect(findings[0]!.path).toMatch(/^screens\/assets\/.*a1\.js$/);
      expect(JSON.stringify(findings)).not.toMatch(/canary|person|ller/i);
    },
  );

  it("hides one in the name of a file refused for something else", () => {
    const findings = checkArchive(withFile("notes/Canary Person.txt", "x"), PUBLISH);

    expect(findings[0]!.why).toContain("outside the allowlist");
    expect(JSON.stringify(findings)).not.toMatch(/canary|person/i);
  });

  it("finds one in what a link of ours points to", () => {
    const link: ArchiveFile = { path: "server/x", link: "Canary Person", read: () => Buffer.alloc(0) };

    expect(refused([...withFile("server/index.js", "x"), link], PUBLISH)).toEqual(["server/x"]);
  });

  it("leaves third-party code alone, and the OAuth client, which is Google's file", () => {
    const text = "Canary Person 4321";

    expect(refused(withFile("node_modules/some-package/README.md", text), PUBLISH)).toEqual([]);
    expect(refused(withFile("screens/third-party/vendor-x1Y2z3.js", text), PUBLISH)).toEqual([]);
    expect(refused([...clean(), file("oauth-client.json", text)], PUBLISH)).toEqual([]);
  });
});

describe("checkArchive and a rehearsal's own files", () => {
  const CLIENT = file("oauth-client.json", '{"installed":{}}');
  const FILE = file("rehearsal.json", '{"v":1,"myDriveFolderName":"Made-up demo folder"}');
  const rehearsal = (): ArchiveFile[] => [...clean(), CLIENT, FILE];

  it("passes a rehearsal, and refuses one with no client or no rehearsal.json", () => {
    expect(checkArchive(rehearsal(), REHEARSAL)).toEqual([]);
    expect(refused([...clean(), FILE], REHEARSAL)).toEqual(["oauth-client.json"]);
    expect(refused([...clean(), CLIENT], REHEARSAL)).toEqual(["rehearsal.json"]);
  });

  it.each([
    "rehearsal.json",
    "Rehearsal.JSON",
    "server/rehearsal.json",
    "launcher/rehearsal.json",
    "screens/assets/rehearsal.json",
    "node_modules/some-package/rehearsal.json",
  ])("refuses %s in a release to publish and in a dry run, and says what it is", (path) => {
    for (const [files, opts] of [
      [[...clean(), CLIENT], PUBLISH],
      [clean(), DRY],
    ] as const) {
      const findings = checkArchive([...files, file(path, "{}")], opts);

      expect(findings.map((f) => f.path)).toEqual([path]);
      expect(findings[0]!.why).toMatch(/rehearsal/);
    }
  });

  it("refuses a link of that name in a release to publish", () => {
    const link: ArchiveFile = { path: "rehearsal.json", link: "release.json", read: () => Buffer.alloc(0) };

    expect(refused([...clean(), CLIENT, link], PUBLISH)).toEqual(["rehearsal.json"]);
  });

  it("refuses a rehearsal's launcher in a release to publish, and the server's own mention of one isn't it", () => {
    const text = 'APP_HOME="$HOME/Library/Application Support/ACU Intl Books Rehearsal"\n';
    const published = [...clean(), CLIENT];

    expect(refused([...published, file("launcher/install.sh", text)], PUBLISH)).toEqual(["launcher/install.sh"]);
    const shown = file("launcher/launch.sh", `echo "ACU Int'l Books Rehearsal isn't installed."\n`);
    expect(refused([...published, shown], PUBLISH)).toEqual(["launcher/launch.sh"]);
    expect(refused([...published, file("server/rehearsal-a1b2c3.js", text)], PUBLISH)).toEqual([]);
    expect(refused([...rehearsal(), file("launcher/install.sh", text)], REHEARSAL)).toEqual([]);
  });

  it("allows one only at the top of a rehearsal", () => {
    expect(refused([...rehearsal(), file("server/rehearsal.json", "{}")], REHEARSAL)).toEqual([
      "server/rehearsal.json",
    ]);
  });

  it("checks a rehearsal's own files for shapes as any release's, and against the lists only when given them", () => {
    const shaped = [...rehearsal(), file("server/extra.js", "const who = 'someone@example.org';")];
    const listed = [...rehearsal(), file("server/extra.js", '"paid Canary Person"')];

    expect(refused(shaped, REHEARSAL)).toEqual(["server/extra.js"]);
    expect(refused(listed, REHEARSAL)).toEqual([]);
    expect(refused(listed, { publish: false, rehearsal: true, lists: LISTS })).toEqual(["server/extra.js"]);
  });
});

// Review of deb77a9, Bugs 2, end to end: the release's own screens config (vite.screens.config.ts) on made-up modules
// that exist only in this plugin (build.write is false), then checkArchive on what it built.
describe("the release's screens build, then checkArchive", () => {
  const WEB = resolve(import.meta.dirname, "../src/app/web");
  const ENTRY = join(WEB, "release-check-entry.ts");
  const THIRD_PARTY = resolve(import.meta.dirname, "../node_modules/made-up-library/index.js");
  const SYNTHETIC_IBAN = "DE00123456780000000000";
  const BIT_FLAGS = "1073741823";

  /** An entry of ours that loads our module `name` with import() and a made-up library from node_modules. */
  function madeUpModules(name: string): Plugin {
    const own = join(WEB, `${name}.ts`);
    return {
      name: "release-check-made-up-modules",
      enforce: "pre",
      resolveId(source, importer) {
        if (source === ENTRY) return ENTRY;
        if (source === `./${name}` && importer === ENTRY) return own;
        if (source === "made-up-library" && importer === ENTRY) return THIRD_PARTY;
        return null;
      },
      load(id) {
        if (id === ENTRY)
          return `import { flags } from "made-up-library";\nimport("./${name}").then((m) => console.log(flags(m.RULES.length)));\n`;
        if (id === own) return `export const RULES = ["${SYNTHETIC_IBAN}"];\n`;
        // CommonJS, as React is: the bundler's runtime helpers then join the library's chunk.
        if (id === THIRD_PARTY) return `module.exports.flags = function (x) { return x & ${BIT_FLAGS}; };\n`;
        return null;
      },
    };
  }

  /** Builds the made-up modules with the release's screens config; the archive's screens and what the check refused. */
  async function builtAndChecked(name: string): Promise<{ holding: (text: string) => string; refused: string[] }> {
    const built = await build(
      mergeConfig(releaseScreens, {
        configFile: false,
        logLevel: "silent",
        plugins: [madeUpModules(name)],
        build: { write: false, rolldownOptions: { input: ENTRY } },
      }),
    );
    const outputs = (Array.isArray(built) ? built : [built]).flatMap((b) => ("output" in b ? b.output : []));
    const screens = outputs.map((o) => file(`screens/${o.fileName}`, o.type === "chunk" ? o.code : String(o.source)));
    const holding = (text: string): string => {
      const holders = screens.filter((f) => Buffer.from(f.read()).toString("utf8").includes(text));
      expect(holders).toHaveLength(1);
      return holders[0]!.path;
    };
    const archive = [file("server/index.js"), file("screens/index.html", "<!doctype html>"), ...screens];
    return { holding, refused: checkArchive(archive, DRY).map((f) => f.path) };
  }

  it.each(["rule-list", "vendor-rules", "vendor"])(
    "refuses a lazily loaded module of ours named %s.ts that holds an IBAN's shape",
    async (name) => {
      const { holding, refused } = await builtAndChecked(name);

      expect(holding(SYNTHETIC_IBAN)).toMatch(/^screens\/assets\//);
      expect(refused).toEqual([holding(SYNTHETIC_IBAN)]);
    },
  );

  it("puts a chunk made only of node_modules (and the bundler's runtime) in screens/third-party/, and leaves it unscanned", async () => {
    const { holding, refused } = await builtAndChecked("rule-list");

    expect(holding(BIT_FLAGS)).toMatch(/^screens\/third-party\/[^/]+\.js$/);
    expect(refused).not.toContain(holding(BIT_FLAGS));
  });
});

/** One tar entry made by hand: a ustar header block, then the body padded to whole blocks. */
function tarEntry(
  name: string,
  owner: { uid?: number; gid?: number; uname?: string; gname?: string } = {},
  body = "",
  type = "0",
): Buffer {
  const header = Buffer.alloc(512);
  const octal = (n: number, width: number): string => `${n.toString(8).padStart(width - 1, "0")}\0`;
  header.write(name, 0);
  header.write(octal(owner.uid ?? 0, 8), 108);
  header.write(octal(owner.gid ?? 0, 8), 116);
  header.write(octal(Buffer.byteLength(body), 12), 124);
  header.write(type, 156);
  header.write("ustar\u000000", 257);
  header.write(owner.uname ?? "", 265);
  header.write(owner.gname ?? "", 297);
  const padded = Buffer.alloc(Math.ceil(Buffer.byteLength(body) / 512) * 512);
  padded.write(body);
  return Buffer.concat([header, padded]);
}

/** A pax record, "<length> <key>=<value>\n", where the length counts the whole record. */
function paxRecord(key: string, value: string): string {
  const rest = ` ${key}=${value}\n`;
  let length = rest.length + 1;
  while (`${length}${rest}`.length !== length) length++;
  return `${length}${rest}`;
}

function tarOf(...entries: Buffer[]): Uint8Array {
  return Buffer.concat([...entries, Buffer.alloc(1024)]);
}

// Review of deb77a9, Bugs 3: tar wrote the packing account's name into every header of an archive that is public once
// published. checkPacked reads the packed archive's headers, as buildRelease does after packing.
describe("checkPacked", () => {
  it("passes an archive whose headers name nobody: ids 0, no names, or the superuser's (GNU tar's long-name entries)", () => {
    const tar = tarOf(
      tarEntry("acu-intl-books-0.3.0/"),
      tarEntry("acu-intl-books-0.3.0/server/index.js", {}, "export const x = 1;\n"),
      tarEntry(
        "././@LongLink",
        { uname: "root", gname: "root" },
        "acu-intl-books-0.3.0/node_modules/long/name.js",
        "L",
      ),
      tarEntry("acu-intl-books-0.3.0/release.json", { uname: "root", gname: "wheel" }, "{}"),
    );

    expect(checkPacked(tar)).toEqual([]);
  });

  it("refuses an owner's name or id in any header, once per kind, and never names the value", () => {
    const someone = { uid: 501, gid: 20, uname: "someone", gname: "someones-group" };
    const tar = tarOf(
      tarEntry("acu-intl-books-0.3.0/server/index.js", someone, "export const x = 1;\n"),
      tarEntry("acu-intl-books-0.3.0/release.json", someone, "{}"),
    );

    const findings = checkPacked(tar);

    expect(findings.map((f) => f.path)).toEqual(["acu-intl-books-0.3.0/server/index.js"]);
    expect(findings[0]!.why).toMatch(/owner/);
    expect(JSON.stringify(findings)).not.toMatch(/someone|501/);
  });

  it.each([
    ["a user name", { uname: "someone" }],
    ["a group name", { gname: "someones-group" }],
    ["a user id", { uid: 501 }],
    ["a group id", { gid: 20 }],
  ])("refuses %s on its own", (_kind, owner) => {
    expect(checkPacked(tarOf(tarEntry("acu-intl-books-0.3.0/server/index.js", owner, "x")))).toHaveLength(1);
  });

  it.each([
    ["uname", "someone"],
    ["gname", "someones-group"],
    ["uid", "501"],
    ["gid", "20"],
  ])("refuses an owner's %s in a pax extended header, which overrides the ustar header", (key, value) => {
    const tar = tarOf(
      tarEntry("acu-intl-books-0.3.0/PaxHeader/index.js", {}, paxRecord(key, value), "x"),
      tarEntry("acu-intl-books-0.3.0/server/index.js", {}, "x"),
    );

    expect(checkPacked(tar)).toHaveLength(1);
  });
});

// Review of deb77a9, Bugs 1: the build's child processes took NODE_ENV from the shell, and Vite built React's
// development build under NODE_ENV=development.
describe("childEnv: the environment the release build's commands run in", () => {
  it("drops the caller's NODE_ENV, keeps the rest, never downloads a browser, has git read the commit's own files, and takes the step's own values", () => {
    const parent = { PATH: "/usr/bin", NODE_ENV: "development", HOME: "/Users/someone" };

    expect(childEnv(parent)).toEqual({
      PATH: "/usr/bin",
      HOME: "/Users/someone",
      PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD: "1",
      GIT_NO_REPLACE_OBJECTS: "1",
    });
    expect(childEnv(parent, { NODE_ENV: "production" })).toMatchObject({ NODE_ENV: "production" });
    expect(parent.NODE_ENV).toBe("development");
  });
});

// npm run guard on fake ports: each command's exit code, failing closed without the lists, the bank exports' payees,
// allow-found writing hashes only, and no value in the output unless support asks for --show-terms. Synthetic values only.

import { describe, expect, it } from "vitest";
import { type GuardPaths, type GuardPorts, main } from "../scripts/guard/cli";
import { explain } from "../scripts/guard/findings";
import { termHash } from "../scripts/guard/lists";
import { claudeLogin, githubToken } from "./guard-plants";
import { COMMERZBANK_HEADER } from "../src/tools/import-bank-statement/formats/commerzbank";

const PATHS: GuardPaths = { realData: "/real", bankExports: "/exports", control: "/control", allow: "/allow.json" };

/** A Commerzbank line: booking, value, type, text, amount, currency, IBAN, category, sender, recipient, purpose. */
const bankLine = (type: string, recipient: string) =>
  [
    "05.10.2026",
    "05.10.2026",
    type,
    `${recipient} text`,
    "-5",
    "EUR",
    "DE00123456780000000000",
    "",
    "",
    recipient,
    "",
  ].join(";");

const EXPORT = [
  COMMERZBANK_HEADER,
  bankLine("Transfer", "Canary Person"),
  bankLine("Transfer", "Canary Shop Musterstadt"),
  bankLine("Debit", "Canary Card Merchant"),
].join("\r\n");

function fakes(files: Record<string, string>, git: Record<string, string> = {}) {
  const written: Record<string, string> = {};
  const ports: GuardPorts = {
    git: async (args) => {
      const key = args.join(" ");
      const hit = Object.entries(git).find(([k]) => key.includes(k));
      return hit?.[1] ?? "";
    },
    readText: async (path) => written[path] ?? files[path] ?? null,
    readDir: async (path) => {
      const names = Object.keys(files)
        .filter((f) => f.startsWith(`${path}/`))
        .map((f) => f.slice(path.length + 1).split("/")[0]!);
      return names.length > 0 ? [...new Set(names)] : null;
    },
    writeText: async (path, text) => {
      written[path] = text;
    },
  };
  return { ports, written };
}

const REAL = {
  "/allow.json": JSON.stringify({ termHashes: [], files: [], shapeFiles: [] }),
  "/real/config.json": JSON.stringify({ personalCards: ["4321"] }),
  "/real/config/vendor-aliases.json": JSON.stringify({
    vendors: [{ match: "Canary Shop", vendor: "Canary Shop" }],
    credits: [],
    creditDefault: "PAYMENT",
  }),
  "/real/downloads/302-5550001-0000001/invoice.pdf": "",
  "/exports/2026.csv": EXPORT,
};

describe("guard text", () => {
  it("passes clean text and refuses a payee from the bank's transfers, a card and an order number", async () => {
    const { ports } = fakes({
      ...REAL,
      "/msg": "Fixes the date check.",
      "/bad": "Paid Canary Person, card 4321, order 302-5550001-0000001",
    });
    expect(await main(["text", "/msg"], ports, PATHS)).toMatchObject({ exitCode: 0 });
    const bad = await main(["text", "/bad"], ports, PATHS);
    expect(bad.exitCode).toBe(1);
    expect(bad.output).toContain("a name from the bank's transfers");
    expect(bad.output).toContain("a card's last four");
    expect(bad.output).toContain("an Amazon order number");
    for (const value of ["Canary", "4321", "5550001"]) expect(bad.output).not.toContain(value);
  });

  it("doesn't list a transfer to a vendor, or a card payment's merchant", async () => {
    const { ports } = fakes({ ...REAL, "/msg": "Canary Shop Musterstadt and Canary Card Merchant" });
    expect(await main(["text", "/msg"], ports, PATHS)).toMatchObject({ exitCode: 0 });
  });

  it.each([
    ["config.json", "/real/config.json"],
    ["the alias file", "/real/config/vendor-aliases.json"],
    ["the bank exports", "/exports/2026.csv"],
  ])("fails closed without %s, unless asked for shapes only", async (_, missing) => {
    const files: Record<string, string> = { ...REAL, "/msg": "Fixes the date check." };
    delete files[missing];
    const { ports } = fakes(files);
    const closed = await main(["text", "/msg"], ports, PATHS);
    expect(closed.exitCode).toBe(2);
    expect(closed.output).toContain("can't be read, so nothing passes");
    expect(await main(["text", "/msg", "--shapes-only"], ports, PATHS)).toMatchObject({ exitCode: 0 });
  });

  it("fails closed when downloads/ can't be read, or a manifest it lists can't be", async () => {
    const noDownloads = fakes({ ...REAL, "/msg": "Fixes the date check." }).ports;
    const listed = noDownloads.readDir;
    noDownloads.readDir = async (path) => (path === "/real/downloads" ? null : listed(path));
    expect(await main(["text", "/msg"], noDownloads, PATHS)).toMatchObject({ exitCode: 2 });

    const brokenManifest = fakes({
      ...REAL,
      "/msg": "Fixes the date check.",
      "/real/downloads/inbox/manifest.json": "x",
    });
    const read = brokenManifest.ports.readText;
    brokenManifest.ports.readText = async (path) => (path.endsWith("manifest.json") ? null : read(path));
    const result = await main(["text", "/msg"], brokenManifest.ports, PATHS);
    expect(result.exitCode).toBe(2);
    expect(result.output).toContain("manifest 1 can't be read.");
  });

  it("refuses to run with an allow list it can't read", async () => {
    const { ports } = fakes({ ...REAL, "/allow.json": '{"terms": []}', "/msg": "x" });
    expect(await main(["text", "/msg"], ports, PATHS)).toMatchObject({ exitCode: 2 });
  });
});

describe("guard staged and range", () => {
  const unified = "diff --git a/x.ts b/x.ts\n+++ b/x.ts\n@@ -0,0 +1 @@\n+const who = 'Canary Person';";

  it("checks the staged change", async () => {
    const { ports } = fakes(REAL, { "--cached --name-status": "A\0x.ts\0", "--cached": unified });
    const result = await main(["staged"], ports, PATHS);
    expect(result).toMatchObject({ exitCode: 1 });
    expect(result.output).toContain("x.ts:1: real data from the local lists");
  });

  const P = "1".repeat(40);
  const C1 = "a".repeat(40);
  const C2 = "b".repeat(40);
  const C3 = "c".repeat(40);
  const EMPTY_TREE = "4b825dc642cb6eb9a060e54bf8d69288fbee4904";
  /** `git log --reverse --format=%H%x00%P%x00%B%x00` for these commits, oldest first. */
  const logOf = (...commits: [sha: string, parents: string, message: string][]) =>
    commits.map(([sha, parents, message]) => `${sha}\0${parents}\0${message}\n\0`).join("\n");
  /** One commit's diff against a parent, keyed as the guard asks git for it. */
  const commitDiff = (parent: string, sha: string, nameStatusZ: string, text: string) => ({
    [`--name-status -z --no-renames ${parent} ${sha}`]: nameStatusZ,
    [`--dst-prefix=b/ ${parent} ${sha}`]: text,
  });

  it("checks each commit's diff and each commit's message, naming the commit", async () => {
    const log = logOf([C1, P, "Subject\n\nCo-Authored-By: X <x@example.org>"]);
    const { ports } = fakes(REAL, { "log ": log, ...commitDiff(P, C1, "A\0x.ts\0", unified) });
    const result = await main(["range", "main", "HEAD"], ports, PATHS);
    expect(result.exitCode).toBe(1);
    expect(result.output).toContain(`commit ${C1.slice(0, 12)} x.ts:1: real data from the local lists`);
    expect(result.output).toContain(`commit ${C1.slice(0, 12)} message:3: a Co-Authored-By line`);
  });

  it("refuses a shape one commit adds and a later one takes out, though the net change is clean", async () => {
    const added = `diff --git a/t.txt b/t.txt\n+++ b/t.txt\n@@ -0,0 +1 @@\n+token = ${githubToken()}`;
    const removed = "diff --git a/t.txt b/t.txt\n+++ /dev/null\n@@ -1 +0,0 @@\n-token";
    const log = logOf([C1, P, "Add t"], [C2, C1, "Take t out"]);
    const { ports } = fakes(REAL, {
      "log ": log,
      ...commitDiff(P, C1, "A\0t.txt\0", added),
      ...commitDiff(C1, C2, "D\0t.txt\0", removed),
      [`${P}...`]: "",
    });
    const result = await main(["range", P, C2, "--shapes-only"], ports, PATHS);
    expect(result).toEqual({
      output: `commit ${C1.slice(0, 12)} t.txt:1: ${explain("github-token")}\n1 found. Nothing above shows a value.\n`,
      exitCode: 1,
    });
  });

  it("refuses a login's shape in a commit message, by commit and line, never the value", async () => {
    const log = logOf([C1, P, `A plain change\n\nlogin ${claudeLogin()}`]);
    const { ports } = fakes(REAL, { "log ": log, ...commitDiff(P, C1, "A\0e.txt\0", "") });
    const result = await main(["range", P, C1, "--shapes-only"], ports, PATHS);
    expect(result.exitCode).toBe(1);
    expect(result.output).toContain(`commit ${C1.slice(0, 12)} message:3: a Claude login token's shape`);
    expect(result.output).not.toContain("oat01");
  });

  it("reads a merge against its first parent, and a root commit against the empty tree", async () => {
    const asked: string[] = [];
    const log = logOf([C1, "", "Start"], [C3, `${C1} ${C2}`, "Merge main"]);
    const { ports } = fakes(REAL, { "log ": log, "hash-object -t tree": `${EMPTY_TREE}\n` });
    const git = ports.git;
    ports.git = async (args) => {
      asked.push(args.join(" "));
      return git(args);
    };
    expect(await main(["range", P, C3, "--shapes-only"], ports, PATHS)).toMatchObject({ exitCode: 0 });
    expect(asked.filter((a) => a.includes("--name-status"))).toEqual([
      `diff --name-status -z --no-renames ${EMPTY_TREE} ${C1}`,
      `diff --name-status -z --no-renames ${C1} ${C3}`,
    ]);
    expect(asked.filter((a) => a.includes("--dst-prefix=b/"))).toEqual([
      `-c core.quotePath=false diff --no-color --no-ext-diff --text --no-renames --unified=0 --src-prefix=a/ --dst-prefix=b/ ${EMPTY_TREE} ${C1}`,
      `-c core.quotePath=false diff --no-color --no-ext-diff --text --no-renames --unified=0 --src-prefix=a/ --dst-prefix=b/ ${C1} ${C3}`,
    ]);
  });

  it("leaves out the commits a known commit already holds, when it's given one", async () => {
    const asked: string[] = [];
    const { ports } = fakes(REAL);
    ports.git = async (args) => {
      asked.push(args.join(" "));
      return "";
    };
    expect(await main(["range", P, C2, C1, "--shapes-only"], ports, PATHS)).toMatchObject({ exitCode: 0 });
    expect(asked).toEqual([`log --reverse --format=%H%x00%P%x00%B%x00 ${P}..${C2} ^${C1}`]);
    expect(await main(["range", P, C2, C1, C3], ports, PATHS)).toMatchObject({ exitCode: 2 });
  });

  it("fails rather than pass a log it can't read", async () => {
    const { ports } = fakes(REAL, { "log ": "not-a-sha\0\0Subject\n\0" });
    await expect(main(["range", P, C1, "--shapes-only"], ports, PATHS)).rejects.toThrow(/can't read/);
  });
});

describe("guard baseline and allow-found", () => {
  const tree = { ...REAL, "src/a.ts": "// Canary Person\nconst x = 1;\n", "src/b.ts": "const card = '4321';\n" };
  const git = { "ls-files": "src/a.ts\0src/b.ts\0" };

  it("counts the distinct terms found by kind, and names them only with --show-terms", async () => {
    const { ports } = fakes(tree, git);
    const plain = await main(["baseline"], ports, PATHS);
    expect(plain.exitCode).toBe(1);
    expect(plain.output).toContain("payee: 1 terms, 1 lines");
    expect(plain.output).not.toContain("canary");
    const shown = await main(["baseline", "--show-terms"], ports, PATHS);
    expect(shown.output).toContain('[payee] "canary person": 1 lines in 1 files, first src/a.ts:1');
  });

  it("allows the found terms of a kind by hash, and the tree is then clean of them", async () => {
    const { ports, written } = fakes(tree, git);
    const result = await main(["allow-found", "payee"], ports, PATHS);
    expect(result).toEqual({ output: "Allowed 1 terms of payee. Values aren't shown.\n", exitCode: 0 });
    expect(JSON.parse(written["/allow.json"]!).termHashes).toEqual([termHash("Canary Person")]);
    expect(written["/allow.json"]).not.toContain("anary");
    const after = await main(["baseline"], ports, PATHS);
    expect(after.output).not.toContain("payee:");
    expect(after.output).toContain("card: 1 terms");
  });

  it("refuses an unknown kind", async () => {
    const { ports } = fakes(tree, git);
    expect(await main(["allow-found", "vendor"], ports, PATHS)).toMatchObject({ exitCode: 2 });
  });
});

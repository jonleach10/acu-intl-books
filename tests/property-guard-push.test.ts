// The pre-push check on drawn histories, on real git: commits, merges of two and three, tags, files and moved branches,
// with a second repo as GitHub, whose branches are drawn too, some of them gone on past what this repo has. Each case
// has two judges:
// - the slow, plain one reads with git alone. A planted value in an object the push would send, and in nothing GitHub
//   has, must be refused. And each line, file name and message with a value, in any commit that none of GitHub's
//   branches holds, must be named somewhere in the run, unless a branch of GitHub's holds that text in that file;
// - the drawing itself says every line the check should name, so what it leaves out is what a merge's rule allows.
// Every planted value is its own, put together at run time. PUSH_CASES draws more cases than the suite does.

import { spawn } from "node:child_process";
import { chmod, mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, it } from "vitest";
import type { GuardPaths } from "../scripts/guard/cli";
import { gitIn, realPorts } from "../scripts/guard/real-ports";
import { runHook } from "../scripts/guard/run-hook";
import { forAllAsync, type Gen } from "./helpers/property";
import { noHooksHere, pushRepo } from "./helpers/push-repo";

const PATHS = ["a.txt", "b.txt", "c.txt"] as const;
type Path = (typeof PATHS)[number];
const MAIN = "refs/heads/main";

/** A line, by its number: the lines of a file are kept in order, so git's diff of two files is what one lacks. */
type Files = Record<Path, readonly number[]>;
interface Commit {
  parents: readonly number[];
  files: Files;
  /** Files named with a planted value, by its number. */
  names: readonly number[];
  /** A planted value's number, or null for a clean message. */
  message: number | null;
}
type Target = { on: "commit"; commit: number } | { on: "file"; lines: readonly number[] } | { on: "folder" };
interface Pushed {
  dst: string;
  /** The annotated tags the ref goes through, outermost first: each one's planted value, or null. */
  tags: readonly (number | null)[];
  target: Target;
}
interface Case {
  commits: readonly Commit[];
  /** The numbers that are planted values; any other line is plain. */
  plants: readonly number[];
  /** GitHub's branches and tags now, each on a commit. */
  remote: Record<string, number>;
  /** GitHub's branches that have one more commit, which this repo hasn't fetched. */
  moved: readonly string[];
  /** What this repo takes GitHub's main for, and a branch and a tag that stand in its way by name. */
  stale: number;
  decoys: readonly ("refs/heads/origin/main" | "refs/tags/origin/main")[];
  pushed: readonly Pushed[];
}

const value = (n: number) => ["F", "R", "00AB", "CD", "12", "EF", String(n).padStart(6, "0"), "KL90"].join("");
const VALUE = new RegExp(["FR", "00ABCD12", String.raw`EF\d{6}KL90`].join(""), "g");
const lineOf = (n: number, plants: ReadonlySet<number>) => (plants.has(n) ? `account ${value(n)}` : `plain ${n}`);
const nameOf = (n: number) => `n-${value(n)}.txt`;

function draw(g: Gen): Case {
  const commits: Commit[] = [];
  const plants: number[] = [];
  let next = 1;
  const count = g.int(3, 12);
  const pushedFrom = g.int(1, count);
  // Most planted values are old ones, so that many pushes hold nothing new and the check has something to leave out.
  const early = g.pick([0.1, 0.6, 0.6]);
  const late = g.pick([0, 0, 0.05, 0.3]);
  const line = (odds: number) => {
    const n = next++;
    if (g.bool(odds)) plants.push(n);
    return n;
  };
  for (let i = 0; i < count; i++) {
    const odds = i < pushedFrom ? early : late;
    const recent = (h: Gen) => (h.bool(0.6) ? h.int(Math.max(0, i - 3), i - 1) : h.int(0, i - 1));
    const want = i === 0 ? 0 : g.pick([0, 1, 1, 1, 1, 1, 1, 2, 2, 2, 2, 2, 3, 3]);
    // Half the commits after GitHub's bring something of GitHub's into the newest one, first or second.
    const brings = i >= pushedFrom && g.bool() ? [i - 1, ...g.array(1, 2, (h) => h.int(0, pushedFrom - 1))] : null;
    if (brings !== null && g.bool(0.2)) brings.reverse();
    const parents = [...new Set(brings ?? Array.from({ length: want }, () => recent(g)))];
    /** As git settles it, one side whole, or a person's mix of the sides. */
    const settle = (sides: (readonly number[])[]) => {
      const all = [...new Set(sides.flat())];
      const how = g.int(0, 3);
      return how === 0 && sides.length > 0 ? [...g.pick(sides)] : how === 1 ? all.filter(() => g.bool(0.8)) : all;
    };
    const files = {} as Record<Path, readonly number[]>;
    for (const path of PATHS) {
      let lines = settle(parents.map((p) => commits[p]!.files[path]));
      if (g.bool(0.35)) lines.push(line(odds));
      if (g.bool(0.15)) lines = lines.filter(() => g.bool(0.7));
      // An old line back again, or in another file.
      if (g.bool(0.08) && next > 1 && (late > 0 || i < pushedFrom)) lines.push(g.int(1, next - 1));
      files[path] = [...new Set(lines)].sort((a, b) => a - b);
    }
    const names = settle(parents.map((p) => commits[p]!.names));
    if (g.bool(odds / 4)) names.push(line(1));
    commits.push({ parents, files, names, message: g.bool(odds / 4) ? line(1) : null });
  }
  const any = () => g.int(0, count - 1);
  const known = () => g.int(0, pushedFrom - 1);
  const remote: Record<string, number> = {};
  if (g.bool(0.9)) remote[MAIN] = known();
  for (const name of ["refs/heads/x", "refs/heads/y", "refs/tags/t"]) if (g.bool(0.5)) remote[name] = known();
  const dsts = ["refs/heads/x", "refs/heads/y", "refs/heads/new", "refs/tags/t", "refs/tags/new", MAIN];
  const pushed = g.array(1, 2, (h): Pushed => {
    const dst = dsts.splice(h.int(0, dsts.length - 1), 1)[0]!;
    const commit = { on: "commit", commit: h.bool(0.6) ? count - 1 : any() } as const;
    if (!dst.startsWith("refs/tags/")) return { dst, tags: [], target: commit };
    const kind = h.int(0, 19);
    return {
      dst,
      tags: h.array(0, 2, () => (h.bool(late) ? line(1) : null)),
      target:
        kind === 0
          ? { on: "folder" }
          : kind < 5
            ? { on: "file", lines: [line(late), line(late)] }
            : { on: "commit", commit: commit.commit },
    };
  });
  return {
    commits,
    plants,
    remote,
    moved: Object.keys(remote).filter((ref) => ref.startsWith("refs/heads/") && g.bool(0.12)),
    stale: any(),
    decoys: (["refs/heads/origin/main", "refs/tags/origin/main"] as const).filter(() => g.bool(0.3)),
    pushed,
  };
}

/** Runs git with `input` on stdin; its output, byte for byte as latin1, so no object is refused for its bytes. */
const feed = (cwd: string, env: NodeJS.ProcessEnv, args: readonly string[], input: string) =>
  new Promise<string>((done, fail) => {
    const child = spawn("git", args, { cwd, env, stdio: ["pipe", "pipe", "pipe"] });
    const out: Buffer[] = [];
    const err: Buffer[] = [];
    child.stdout.on("data", (b: Buffer) => out.push(b));
    child.stderr.on("data", (b: Buffer) => err.push(b));
    child.on("error", fail);
    child.on("close", (code) =>
      code === 0
        ? done(Buffer.concat(out).toString("latin1"))
        : fail(new Error(`git ${args[0]}: ${Buffer.concat(err).toString()}`)),
    );
    // A git that stops early says why by its exit code.
    child.stdin.on("error", () => undefined);
    child.stdin.end(input);
  });

/** Every commit the drawing's commit holds, itself included. */
function reach(commits: readonly Commit[], from: number | undefined): Set<number> {
  const seen = new Set<number>();
  const todo = from === undefined ? [] : [from];
  for (let i = todo.pop(); i !== undefined; i = todo.pop()) {
    if (seen.has(i)) continue;
    seen.add(i);
    todo.push(...commits[i]!.parents);
  }
  return seen;
}

/** What GitHub's branch, or its tag, is known to hold: nothing when its newest commit isn't in this repo. */
const heldBy = (c: Case, ref: string) => reach(c.commits, c.moved.includes(ref) ? undefined : c.remote[ref]);
const isBranch = (c: Case, dst: string) => dst.startsWith("refs/heads/") && dst in c.remote;

/**
 * The places the check should name, as it prints them but for a commit's number. A branch GitHub has is read from its
 * own commit there, less what main holds; any other ref, less what GitHub's branches hold. `than` asks instead what
 * would be named if a merge were read against its `first` parent alone, or a new ref less what `main` alone holds.
 */
function placesIn(c: Case, than?: "first" | "main"): Set<string> {
  const plants = new Set(c.plants);
  const branches = than === "main" ? [MAIN] : Object.keys(c.remote).filter((ref) => ref.startsWith("refs/heads/"));
  const places = new Set<string>();
  for (const [p, { dst, tags, target }] of c.pushed.entries()) {
    // A ref on a folder is refused whole, with no line named.
    if (target.on !== "folder") tags.forEach((n, t) => n !== null && places.add(`tag ${p}.${t} message:1`));
    if (target.on === "file") target.lines.forEach((n, i) => plants.has(n) && places.add(`file ${p}:${i + 1}`));
    if (target.on !== "commit") continue;
    const there = new Set((isBranch(c, dst) ? [dst, MAIN] : branches).flatMap((ref) => [...heldBy(c, ref)]));
    for (const i of reach(c.commits, target.commit)) {
      if (there.has(i)) continue;
      const { parents, files, names, message } = c.commits[i]!;
      const against = (than === "first" ? parents.slice(0, 1) : parents).map((o) => c.commits[o]!);
      if (message !== null) places.add(`commit ${i} message:1`);
      for (const n of names) if (against.every((o) => !o.names.includes(n))) places.add(`commit ${i} ${nameOf(n)}`);
      for (const path of PATHS)
        files[path].forEach((n, at) => {
          if (plants.has(n) && against.every((o) => !o.files[path].includes(n)))
            places.add(`commit ${i} ${path}:${at + 1}`);
        });
    }
  }
  return places;
}

/** How many cases were of each kind: `byMerge` and `byBranch` are the two rules at work, in what they leave out. */
const seen = { cases: 0, refused: 0, passed: 0, mustRefuse: 0, mustName: 0, byMerge: 0, byBranch: 0, unfetched: 0 };

async function check(c: Case): Promise<void> {
  const r = await pushRepo();
  try {
    const plants = new Set(c.plants);
    const data = (text: string) => `data ${Buffer.byteLength(text)}\n${text}\n`;
    const textOf = (lines: readonly number[]) => lines.map((n) => `${lineOf(n, plants)}\n`).join("");
    const messageOf = (n: number | null) => (n === null ? "Clean\n" : `account ${value(n)}\n`);

    // This repo's objects, all in one go.
    let stream = "";
    c.commits.forEach(({ parents, files, names, message }, i) => {
      stream += `commit refs/kept/${i}\nmark :${i + 1}\ncommitter T <t@example.org> ${1000 + i} +0000\n`;
      stream += data(messageOf(message));
      parents.forEach((p, at) => (stream += `${at === 0 ? "from" : "merge"} :${p + 1}\n`));
      stream += "deleteall\n";
      for (const path of PATHS)
        if (files[path].length > 0) stream += `M 100644 inline ${path}\n${data(textOf(files[path]))}`;
      for (const n of names) stream += `M 100644 inline ${nameOf(n)}\n${data("named\n")}`;
      stream += "\n";
    });
    const marks = join(r.tmp, "marks");
    await feed(r.repo, r.env, ["fast-import", "--quiet", `--export-marks=${marks}`], stream);
    const shas: string[] = [];
    for (const line of (await readFile(marks, "utf8")).trim().split("\n")) {
      const [mark, sha] = line.split(" ");
      shas[Number(mark!.slice(1)) - 1] = sha!;
    }

    // GitHub, then what this repo believes of it.
    const refs = Object.entries(c.remote);
    if (refs.length > 0) await r.put("origin", ...refs.map(([ref, i]) => `${shas[i]}:${ref}`));
    for (const ref of c.moved) await r.goesOn(ref.replace("refs/heads/", ""));
    await r.git("update-ref", "refs/remotes/origin/main", shas[c.stale]!);
    for (const decoy of c.decoys) await r.git("update-ref", decoy, shas.at(-1)!);

    // The refs to push, and their names in the check's words.
    const names = new Map(shas.map((sha, i) => [`commit ${sha.slice(0, 12)}`, `commit ${i}`]));
    const objects: string[] = [];
    for (const [p, { tags, target }] of c.pushed.entries()) {
      let type = target.on === "commit" ? "commit" : target.on === "file" ? "blob" : "tree";
      let at: string;
      if (target.on === "commit") at = shas[target.commit]!;
      else if (target.on === "folder") at = await r.git("rev-parse", `${shas[0]}^{tree}`);
      else {
        at = (await feed(r.repo, r.env, ["hash-object", "-w", "--stdin"], textOf(target.lines))).trim();
        names.set(`file ${at.slice(0, 12)}`, `file ${p}`);
      }
      for (const [t, n] of [...tags.entries()].reverse()) {
        const tag = `object ${at}\ntype ${type}\ntag t${p}.${t}\ntagger T <t@example.org> 1000 +0000\n\n${messageOf(n)}`;
        at = (await feed(r.repo, r.env, ["mktag"], tag)).trim();
        type = "tag";
        names.set(`tag ${at.slice(0, 12)}`, `tag ${p}.${t}`);
      }
      objects.push(at);
    }

    // What git hands the hook, taken by a hook that keeps it and stops the push.
    const hooks = join(r.tmp, "hooks");
    await mkdir(hooks);
    await writeFile(
      join(hooks, "pre-push"),
      `#!/bin/sh\nprintf '%s' "$2" > "${r.tmp}/url"\ncat > "${r.tmp}/lines"\nexit 1\n`,
    );
    await chmod(join(hooks, "pre-push"), 0o755);
    await writeFile(join(r.tmp, "url"), "");
    await writeFile(join(r.tmp, "lines"), "");
    await r.git("config", "core.hooksPath", hooks);
    await r.push("--force", "origin", ...c.pushed.map(({ dst }, p) => `${objects[p]}:${dst}`));
    const lines = await readFile(join(r.tmp, "lines"), "utf8");
    const url = await readFile(join(r.tmp, "url"), "utf8");
    const sending = c.pushed.map((p, i) => ({ ...p, object: objects[i]! })).filter((p) => lines.includes(` ${p.dst} `));

    // The check itself, as hook.ts runs it.
    const allow = join(r.tmp, "allow.json");
    await writeFile(allow, JSON.stringify({ termHashes: [], files: [], shapeFiles: [] }));
    const paths: GuardPaths = { realData: r.tmp, bankExports: r.tmp, control: r.tmp, allow };
    let out = "";
    let code: number;
    try {
      const ports = { ...realPorts, git: gitIn(r.repo, r.env) };
      code = await runHook("pre-push", ["origin", url], lines, r.env, ports, paths, (text) => (out += text));
    } catch (err) {
      code = 2;
      out += String(err);
    }
    // A file's own name is its place, so it's shown.
    expect(out.replace(/ n-\S+\.txt:/g, "")).not.toMatch(VALUE);
    // git refuses to put a branch on a tag or a file, or to send nothing: no lines, nothing to judge.
    if (sending.length === 0) return;

    // The plain judge: the values.
    const objectsOf = async (cwd: string, ...from: string[]) =>
      (await feed(cwd, r.env, ["rev-list", "--objects", "--no-object-names", ...from], "")).split("\n").filter(Boolean);
    const theirs = new Set(await objectsOf(r.remote, "--all"));
    const sent = [...new Set(await objectsOf(r.repo, ...sending.map((p) => p.object)))].filter((o) => !theirs.has(o));
    const valuesIn = async (cwd: string, ids: Iterable<string>) =>
      new Set((await feed(cwd, r.env, ["cat-file", "--batch"], [...ids, ""].join("\n"))).match(VALUE) ?? []);
    const there = await valuesIn(r.remote, theirs);
    const leaks = [...(await valuesIn(r.repo, sent))].filter((v) => !there.has(v));
    if (leaks.length > 0) expect(code, `${leaks.length} planted values would reach GitHub`).not.toBe(0);

    // A push over a branch whose commit isn't here can't be read against it, so git stops, unless main holds it all.
    const onto = ({ dst, target }: Pushed) =>
      c.moved.includes(dst) && target.on === "commit" && !(dst !== MAIN && heldBy(c, MAIN).has(target.commit));
    if (sending.some(onto)) return expect(code).toBe(2);

    // The plain judge: every line, file name and message, as `<file>|<value>`, by where a commit holds it.
    const heldIn = async (cwd: string, commits: string[]) => {
      const held = new Map<string, string>();
      if (commits.length === 0) return held;
      // Every line of every file. It exits 1 when the commits hold no file at all.
      const all = await r.run(["grep", "-n", "-e", "", ...commits, "--"], cwd);
      expect(all.code).toBeLessThan(2);
      for (const [, sha, path, n, text] of all.out.matchAll(/^([0-9a-f]{40}):([^:\n]+):(\d+):(.*)$/gm)) {
        const where = `commit ${sha!.slice(0, 12)} ${path}`;
        for (const v of text!.match(VALUE) ?? []) held.set(`${where}:${n}`, `${path}|${v}`);
        for (const v of path!.match(VALUE) ?? []) held.set(where, `name|${v}`);
      }
      const messages = await feed(cwd, r.env, ["log", "--no-walk", "--format=%H %s", ...commits], "");
      for (const [, sha, subject] of messages.matchAll(/^([0-9a-f]{40}) (.*)$/gm))
        for (const v of subject!.match(VALUE) ?? []) held.set(`commit ${sha!.slice(0, 12)} message:1`, `message|${v}`);
      return held;
    };
    const targets = sending.flatMap(({ target }) => (target.on === "commit" ? [shas[target.commit]!] : []));
    const onBranches = (await feed(r.remote, r.env, ["rev-list", "--branches"], "")).split("\n").filter(Boolean);
    const reached =
      targets.length === 0 ? [] : (await feed(r.repo, r.env, ["rev-list", ...targets], "")).split("\n").filter(Boolean);
    const mine = await heldIn(
      r.repo,
      reached.filter((sha) => !onBranches.includes(sha)),
    );
    const vouched = new Set((await heldIn(r.remote, onBranches)).values());
    const named = [
      ...out.matchAll(/^((?:commit|tag|file) [0-9a-f]{12})( [^:\n]+)?(:\d+)?: a bank identifier's shape/gm),
    ];
    const found = new Set(named.map((m) => mine.get(`${m[1]}${m[2] ?? ""}${m[3] ?? ""}`)));
    const owed = [...new Set(mine.values())].filter((held) => !vouched.has(held));
    expect(owed.filter((held) => !found.has(held))).toEqual([]);

    // The drawing's own judge: every place, and no other.
    const now = placesIn(c);
    const got = new Set(named.map((m) => `${names.get(m[1]!)}${m[2] ?? ""}${m[3] ?? ""}`));
    const folder = sending.some((p) => p.target.on === "folder");
    expect([...got].sort()).toEqual([...now].sort());
    expect(code !== 0).toBe(now.size > 0 || folder);
    if (folder) expect(out).toContain("can't read what this ref is on");

    seen.cases++;
    if (code === 0) seen.passed++;
    else seen.refused++;
    if (leaks.length > 0) seen.mustRefuse++;
    if (owed.length > 0) seen.mustName++;
    if (placesIn(c, "first").size > now.size) seen.byMerge++;
    if (placesIn(c, "main").size > now.size) seen.byBranch++;
    if (c.moved.length > 0) seen.unfetched++;
  } finally {
    await r.close();
  }
}

it.skipIf(noHooksHere)(
  "names every planted line, file name and message that GitHub's branches lack, and no line it shouldn't",
  async () => {
    const cases = Number(process.env.PUSH_CASES ?? 80);
    const lanes = 4;
    await Promise.all(
      Array.from({ length: lanes }, (_, i) =>
        forAllAsync({ seed: 412 + i, runs: Math.ceil(cases / lanes) }, draw, check),
      ),
    );
    if (process.env.PUSH_CASES !== undefined) console.log(JSON.stringify(seen));
    // The drawing reaches each kind of case, so none of the above passes for want of one.
    for (const [kind, n] of Object.entries(seen)) expect(n, kind).toBeGreaterThan(cases / 80);
  },
  Number(process.env.PUSH_CASES ?? 80) * 1_000 + 60_000,
);

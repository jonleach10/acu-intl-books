// What each git hook asks the guard: pre-commit the staged change, commit-msg the message, pre-push each pushed
// range and its messages. With GUARD_SHAPES_ONLY=1, set in a clone with none of the real files, the lists are
// skipped and the shapes still checked. Anywhere else the lists are required. Only pre-push asks git anything, through
// the `git` it's handed, and the remote (remote.ts).

import { type Git, remoteAt } from "./remote";

export type { Git };

export type HookName = "pre-commit" | "commit-msg" | "pre-push";

export const HOOKS: readonly HookName[] = ["pre-commit", "commit-msg", "pre-push"];

/**
 * The base of a ref that is no branch of the remote's yet, by name only: guardCommands reads it less what each of the
 * remote's branches holds now. The name is never handed to git, which would take a branch or a tag of that name first;
 * `range` spells it in full.
 */
export const PUSH_BASE = "origin/main";

const ZERO = /^0+$/;
const SHA = /^[0-9a-f]{40,64}$/;

type Env = Readonly<Record<string, string | undefined>>;

/** The commits from base to head, less those `known` holds. */
export interface PushRange {
  base: string;
  head: string;
  known?: string;
}

/**
 * The refs a push sends, from the lines git hands pre-push on stdin: `<local ref> <local sha> <remote ref>
 * <remote sha>`. A deleted ref sends nothing. Throws on a line it can't read, so nothing is pushed unchecked.
 */
function pushedRefs(stdin: string): { local: string; name: string; remote: string }[] {
  const refs: { local: string; name: string; remote: string }[] = [];
  for (const line of stdin.split("\n")) {
    if (line.trim() === "") continue;
    const parts = line.trim().split(/\s+/);
    const [, local, name, remote] = parts;
    if (parts.length !== 4 || !SHA.test(local!) || !SHA.test(remote!))
      throw new Error("git handed pre-push a line the guard can't read, so nothing is pushed.");
    if (!ZERO.test(local!)) refs.push({ local: local!, name: name!, remote: remote! });
  }
  return refs;
}

/**
 * The ranges a push sends, from git's lines on stdin and the URL it hands as the second argument. A new branch, and
 * any tag, starts from PUSH_BASE. A branch the remote has starts from its commit there, less the commits already on
 * the remote's main, so a release doesn't read them again; a head already on that main sends no range. What only
 * another branch there holds is read again, so a value main has dropped doesn't come back through a merge unseen. When
 * git can't say what that main holds, the whole range is sent.
 */
export async function pushRanges(
  stdin: string,
  url: string | undefined,
  git: Git,
  remote = remoteAt(url, git),
): Promise<PushRange[]> {
  const ranges: PushRange[] = [];
  for (const ref of pushedRefs(stdin)) {
    if (ZERO.test(ref.remote) || !ref.name.startsWith("refs/heads/")) {
      ranges.push({ base: PUSH_BASE, head: ref.local });
      continue;
    }
    const main = await remote.main();
    // Where the head left that main: the head itself when main holds it. It fails when main's commit isn't here, and
    // when the two share no history.
    const fork = main === null ? null : await git(["merge-base", ref.local, main]).catch(() => null);
    if (main === null || fork === null) ranges.push({ base: ref.remote, head: ref.local });
    else if (fork.trim() !== ref.local) ranges.push({ base: ref.remote, head: ref.local, known: main });
  }
  return ranges;
}

/** Set by hand in a clone with none of the real files: nothing else turns the lists off. */
export const skipsLists = (env: Env): boolean => env.GUARD_SHAPES_ONLY === "1";
const listFlags = (env: Env): string[] => (skipsLists(env) ? ["--shapes-only"] : []);

/** What each git hook and the gh check say when the lists are skipped, so that it never happens unseen. */
export const SHAPES_ONLY =
  "Only shapes are checked: GUARD_SHAPES_ONLY=1 skips the lists, so a name, a card or an order number passes unseen.";

/**
 * The commands that check each object a push puts a ref on, for what no range reads: an annotated tag's message and a
 * file's text. A ref on anything else but a commit is refused there. pre-push runs these as well as guardCommands'.
 */
export const objectCommands = (stdin: string, env: Env): string[][] =>
  [...new Set(pushedRefs(stdin).map((ref) => ref.local))].map((id) => ["object", id, ...listFlags(env)]);

/** git's cut line, and the note it writes under it: everything from the cut line on is dropped. */
const CUT_LINE = "# ------------------------ >8 ------------------------";
const CUT_NOTE = "# Do not modify or remove the line above.";
/** git's hint when it will strip comment lines; its "will be kept" hint means it won't. */
const STRIP_HINT = /^#.*with '#' will be ignored/;

/**
 * The message git keeps from the file it hands commit-msg. When the message is edited, git adds its own comment
 * lines (the changed files' names, and under `commit -v` the diff below its cut line) and drops them after the
 * hook. Those are blanked, so a finding's line is still the file's. Only git's own marks are read: with no hint
 * or cut line from git, every line is checked, since git then keeps a line that starts with "#".
 */
export function keptMessage(raw: string): string {
  let lines = raw.split("\n");
  const cut = lines.findIndex((line, i) => line === CUT_LINE && lines[i + 1] === CUT_NOTE);
  if (cut !== -1) lines = lines.slice(0, cut);
  if (lines.some((line) => STRIP_HINT.test(line))) lines = lines.map((line) => (line.startsWith("#") ? "" : line));
  return lines.join("\n");
}

/** The guard commands a hook runs, each as `npm run guard` arguments. All must pass. */
export async function guardCommands(
  hook: HookName,
  args: readonly string[],
  stdin: string,
  env: Env,
  git: Git,
  // git's arguments to pre-push: the remote's name, then the URL it pushes to.
  remote = remoteAt(args[1], git),
): Promise<string[][]> {
  const lists = listFlags(env);
  switch (hook) {
    case "pre-commit":
      return [["staged", ...lists]];
    case "commit-msg":
      if (args[0] === undefined) throw new Error("commit-msg needs the message file.");
      return [["message", args[0], ...lists]];
    case "pre-push": {
      const commands: string[][] = [];
      for (const { base, head, known } of await pushRanges(stdin, args[1], git, remote)) {
        if (base === PUSH_BASE) commands.push(["all", head, ...(await remote.known()), ...lists]);
        else commands.push(["range", base, head, ...(known === undefined ? [] : [known]), ...lists]);
      }
      return commands;
    }
  }
}

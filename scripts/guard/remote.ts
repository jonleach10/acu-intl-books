// What the repo being pushed to has now, asked of it once, with a time limit. This repo's own refs/remotes/origin is
// only what it last fetched, and may hold a commit the remote has since dropped, so a push never goes by it. Whatever
// can't be known counts as not there, so more is checked, never less.

/** How long the remote has to answer. It usually takes about a second. */
export const ASK_LIMIT_MS = 10_000;

/** Ends the refusal of a push that was checked without the remote's answer. */
export const UNASKED =
  "The remote couldn't be asked, so what's refused may be old content it has already. Push again once it answers.";

/** git in the repository, returning stdout; it throws when git fails, or runs past `limitMs`. */
export type Git = (args: readonly string[], opts?: { limitMs?: number }) => Promise<string>;

export interface Remote {
  /** The commit its main is at, or null when it has none or can't be asked. */
  main(): Promise<string | null>;
  /** The commits its branches are at, those this repo has: the remote holds all that they hold. */
  known(): Promise<string[]>;
  /** Why a refusal may be for old content, and what to do about it. Null when it can't be. */
  hint(): Promise<string | null>;
}

/**
 * The remote a push goes to, by the URL git hands the hook. It's asked only when that is the URL origin is read from:
 * no other address is known to be the same repo. `say` takes the reason when it can't be asked.
 */
export function remoteAt(url: string | undefined, git: Git, say: (line: string) => void = () => {}): Remote {
  let unasked = false;
  /** Each commit a check would leave out, whether or not this repo has it. */
  const wanted = new Set<string>();

  const EVERYTHING = "so every commit in this push is checked, old ones too";
  const ask = async (): Promise<Map<string, string>> => {
    const origin = await git(["remote", "get-url", "origin"]).catch(() => "");
    if (url === undefined || origin.trim() !== url) {
      say(
        `This push doesn't go to the address origin is read from, ${EVERYTHING}. ` +
          "If it's meant for origin, push to origin's own address (git remote get-url origin).",
      );
      return new Map();
    }
    try {
      const lines = await git(["ls-remote", "origin", "refs/heads/*"], { limitMs: ASK_LIMIT_MS });
      return new Map([...lines.matchAll(/^([0-9a-f]{40,64})\trefs\/heads\/(\S+)$/gm)].map((m) => [m[2]!, m[1]!]));
    } catch (err) {
      unasked = true;
      const late = (err as { killed?: unknown } | null)?.killed === true;
      const why = late
        ? `didn't say which branches it has within ${ASK_LIMIT_MS / 1000} seconds`
        : "couldn't say which branches it has";
      say(`The remote ${why}, ${EVERYTHING}.`);
      return new Map();
    }
  };
  let answer: Promise<Map<string, string>> | undefined;
  const branches = () => (answer ??= ask());

  /** Those of the wanted commits this repo has. git leaves out one that isn't here. */
  const here = async (): Promise<string[]> =>
    wanted.size === 0
      ? []
      : (await git(["rev-list", "--no-walk=unsorted", "--ignore-missing", ...wanted])).split("\n").filter(Boolean);

  return {
    async main() {
      const at = (await branches()).get("main") ?? null;
      if (at !== null) wanted.add(at);
      return at;
    },
    async known() {
      for (const at of (await branches()).values()) wanted.add(at);
      return here();
    },
    async hint() {
      if (unasked) return UNASKED;
      if ((await here()).length === wanted.size) return null;
      return (
        "The remote's branches hold commits this repo hasn't fetched, so what's refused may be old content it has " +
        "already. If it is, run git fetch origin, then push again."
      );
    },
  };
}

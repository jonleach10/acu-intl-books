// What a pushed ref sends besides commits: an annotated tag's message, and a file's text when the ref, or the tag it
// names, is on a file object. A commit's own text is the range's to read.

import { type Finding, textFindings } from "./findings";
import type { Git } from "./hooks";
import { lineKinds } from "./diff";
import type { TermIndex } from "./lists";

/** A text the ref sends: a tag's message, read as a message, or a file's, read as a file in a commit is. */
export interface SentText {
  where: string;
  kind: "message" | "file";
  text: string;
}

/** A tag object's fixed lines, then its message. A tag with any other line isn't one the guard can read. */
const TAG = /^object ([0-9a-f]{40,64})\ntype (?:commit|tag|tree|blob)\ntag [^\n]*\n(?:tagger [^\n]*\n)?\n/;

/**
 * The texts the object holds, through a tag on a tag to what the last one names. `problem` says why it can't be read,
 * and then it must not be pushed: a folder, a file that isn't plain text, or a tag written in a way git doesn't write.
 * Throws when git can't open an object.
 */
export async function sentTexts(git: Git, id: string): Promise<{ texts: SentText[]; problem?: string }> {
  const texts: SentText[] = [];
  for (let at = id; ;) {
    const short = at.slice(0, 12);
    const type = (await git(["cat-file", "-t", at])).trim();
    if (type === "commit") return { texts };
    if (type === "blob") {
      const text = await git(["cat-file", "blob", at]);
      // A NUL, or a byte that isn't UTF-8, which reads as the replacement character.
      if (/[\0\uFFFD]/.test(text)) return { texts, problem: `file ${short} isn't plain text` };
      texts.push({ where: `file ${short}`, kind: "file", text });
      return { texts };
    }
    if (type !== "tag") return { texts, problem: `${short} is a ${type}, not a commit, a tag or a file` };
    const raw = await git(["cat-file", "tag", at]);
    const head = TAG.exec(raw);
    if (head === null) return { texts, problem: `tag ${short} isn't written as git writes one` };
    texts.push({ where: `tag ${short} message`, kind: "message", text: raw.slice(head[0].length) });
    at = head[1]!;
  }
}

export function sentFindings(texts: readonly SentText[], index: TermIndex | null): Finding[] {
  return texts.flatMap(({ where, kind, text }) =>
    kind === "message"
      ? textFindings(text, index).map((f) => ({ ...f, path: where }))
      : text
          .split("\n")
          .flatMap((line, i) => lineKinds(line, index, true).map((k) => ({ kind: k, path: where, line: i + 1 }))),
  );
}

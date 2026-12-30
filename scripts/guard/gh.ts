// The gh text check: what a Bash command would post to GitHub through gh, and whether the real-data guard lets it.
// A PR, issue or comment body must come from a file, which is what gh posts and what the guard reads; a title or
// a short field is checked as typed. Text the shell would change first (a variable, a substitution, a tilde) is
// refused, since the guard would read something other than what is posted. A script file that calls gh isn't seen:
// the guard reads only what is typed. The parse is pure; checkGhCommand reads the files and the lists.

import { isAbsolute, resolve } from "node:path";
import { type GuardPaths, type GuardPorts, guardLists } from "./cli";
import { formatFinding, textFindings } from "./findings";
import { SHAPES_ONLY, skipsLists } from "./hooks";
import type { TermIndex } from "./lists";

/** What a command would post: refusals stop it outright; files and texts go to the guard. */
export interface GhPost {
  refusals: string[];
  files: { label: string; path: string }[];
  texts: { label: string; text: string }[];
}

/** One shell word: its text with the quotes taken off, whether the shell would change it, and its substitutions. */
interface Word {
  text: string;
  expanded: boolean;
  subs: string[];
}

const CANT_READ =
  "The gh text check can't read this command's quoting, and it names gh. Run gh on its own, with the text in a file.";
const NAMES_GH = /(^|[^\w.-])gh([^\w.-]|$)/;
const SHELL_CHANGES =
  "the shell would change this text before gh sees it (a variable, a substitution or a tilde), so the check can't read it. Write it out plainly, or put it in a file and give the file's absolute path.";

type Role = { role: "text" } | { role: "file" } | { role: "body"; fileFlag: string } | { role: "refuse"; why: string };

const TEXT: Role = { role: "text" };
const FILE: Role = { role: "file" };
const body = (fileFlag: string): Role => ({ role: "body", fileFlag });
const FILL: Role = {
  role: "refuse",
  why: "takes the text from the commits, which this check doesn't read. Give --title and --body-file.",
};
const EDITOR: Role = { role: "refuse", why: "opens an editor, whose text this check can't read. Give --body-file." };

const TITLE = { "--title": TEXT, "-t": TEXT };
const BODY = { "--body": body("--body-file"), "-b": body("--body-file"), "--body-file": FILE, "-F": FILE };
const EDITORS = { "--editor": EDITOR, "-e": EDITOR };
const COMMENT = { "--comment": TEXT, "-c": TEXT };
const NOTES = {
  ...TITLE,
  "--notes": body("--notes-file"),
  "-n": body("--notes-file"),
  "--notes-file": FILE,
  "-F": FILE,
};

/** The flags that carry text, for each gh command that posts it. Any other gh command posts none. */
const TEXT_FLAGS: Record<string, Record<string, Role>> = {
  "pr create": {
    ...TITLE,
    ...BODY,
    ...EDITORS,
    "--fill": FILL,
    "-f": FILL,
    "--fill-first": FILL,
    "--fill-verbose": FILL,
  },
  "pr edit": { ...TITLE, ...BODY },
  "pr comment": { ...BODY, ...EDITORS },
  "pr review": BODY,
  "pr merge": { "--subject": TEXT, "-t": TEXT, ...BODY },
  "pr close": COMMENT,
  "pr reopen": COMMENT,
  "issue create": { ...TITLE, ...BODY, ...EDITORS },
  "issue edit": { ...TITLE, ...BODY },
  "issue comment": { ...BODY, ...EDITORS },
  "issue close": COMMENT,
  "issue reopen": COMMENT,
  "release create": NOTES,
  "release edit": NOTES,
};

const SHELLS = new Set(["sh", "bash", "zsh", "dash", "ksh"]);
/**
 * The words the check reads a segment from: gh itself, the shells and commands that run gh out of its sight, and cd.
 * The first one anywhere in a segment counts, so a wrapper (`timeout`, `sudo`, `env`, `nice`…) can't hide gh, and an
 * echo of a gh command is read as one too.
 */
const KEY_WORDS = new Set(["gh", "xargs", "eval", "cd", "pushd", ...SHELLS]);
/** A shell's flag word that holds -c: -c, -lc, -ec and the like. */
const SCRIPT_FLAG = /^-[A-Za-z]*c[A-Za-z]*$/;

const baseName = (path: string): string => path.split("/").pop()!;

/** What a Bash command would post to GitHub through gh. A command that can't be read refuses only if it names gh. */
export function ghPosts(command: string): GhPost {
  const post: GhPost = { refusals: [], files: [], texts: [] };
  let segments: Word[][];
  try {
    segments = lex(command);
  } catch {
    if (NAMES_GH.test(command)) post.refusals.push(CANT_READ);
    return post;
  }
  let cd = false;
  /** The segment each file came from. */
  const fileSegment: number[] = [];
  segments.forEach((words, s) => {
    const before = post.files.length;
    for (const word of words) for (const sub of word.subs) merge(post, ghPosts(sub));
    const at = words.findIndex((w) => !w.expanded && KEY_WORDS.has(baseName(w.text)));
    const args = at === -1 ? [] : words.slice(at);
    const name = args[0] === undefined ? undefined : baseName(args[0].text);
    if (name === "cd" || name === "pushd") cd = true;
    else if (name !== undefined && SHELLS.has(name)) {
      const flag = args.findIndex((a) => SCRIPT_FLAG.test(a.text));
      const script = flag === -1 ? undefined : args[flag + 1];
      if (script !== undefined && !script.expanded) merge(post, ghPosts(script.text));
      else if (script !== undefined && NAMES_GH.test(script.text)) post.refusals.push(CANT_READ);
    } else if (name === "xargs" || name === "eval") {
      if (args.some((a) => NAMES_GH.test(a.text)))
        post.refusals.push(`gh through ${name}: the text it posts isn't on the line. Run gh on its own.`);
    } else if (name === "gh") ghCall(args.slice(1), post, cd);
    for (let i = before; i < post.files.length; i++) fileSegment[i] = s;
  });
  // The check reads a file before the command runs, so a file another part of the command names may be written
  // after it was read: by a redirect, a heredoc, cp or tee.
  post.files.forEach((file, i) => {
    const base = baseName(file.path);
    const named = segments.some(
      (words, s) =>
        s !== fileSegment[i] &&
        words.some((w) => w.text === base || w.text.endsWith(`/${base}`) || w.text.endsWith(`>${base}`)),
    );
    if (named)
      post.refusals.push(
        `${file.label} ${file.path}: another part of this command names the file and may write it after the check reads it. Write the file in one Bash call, then post in the next.`,
      );
  });
  post.refusals = [...new Set(post.refusals)];
  return post;
}

function merge(into: GhPost, from: GhPost): void {
  into.refusals.push(...from.refusals);
  into.files.push(...from.files);
  into.texts.push(...from.texts);
}

function ghCall(args: Word[], post: GhPost, cd: boolean): void {
  const [group, sub] = args.map((a) => a.text);
  if (group === "api") return apiCall(args.slice(1), post, cd);
  if (group === "gist" && (sub === "create" || sub === "edit")) {
    post.refusals.push(
      `gh gist ${sub}: a gist's files aren't checked. Post the text in an issue or PR comment instead.`,
    );
    return;
  }
  const flags = TEXT_FLAGS[`${group} ${sub}`];
  if (flags === undefined) return;
  const command = `gh ${group} ${sub}`;
  for (const { flag, role, value } of flagValues(args.slice(2), flags)) {
    const label = `${command} ${flag}`;
    if (role.role === "refuse") post.refusals.push(`${label} ${role.why}`);
    else if (value === undefined) continue;
    else if (role.role === "body")
      post.refusals.push(
        `${label}: the body goes in a file. Write it to a file and pass ${role.fileFlag} <file>; the check reads the file.`,
      );
    else if (role.role === "text") addText(post, label, value);
    else addFile(post, label, value, cd);
  }
}

/** Each text flag with its value: `--flag value`, `--flag=value`, `-f value` or `-fvalue`. Stops at `--`. */
function flagValues(
  words: Word[],
  flags: Record<string, Role>,
): { flag: string; role: Role; value: Word | undefined }[] {
  const found: { flag: string; role: Role; value: Word | undefined }[] = [];
  for (let i = 0; i < words.length; i++) {
    const word = words[i]!;
    if (word.text === "--") break;
    const long = word.text.startsWith("--");
    const flag = long ? word.text.split("=")[0]! : word.text.slice(0, 2);
    const role = word.text.startsWith("-") ? flags[flag] : undefined;
    if (role === undefined) continue;
    if (role.role === "refuse") {
      found.push({ flag, role, value: undefined });
      continue;
    }
    const joined = long ? (word.text.includes("=") ? word.text.slice(flag.length + 1) : null) : word.text.slice(2);
    const value = joined ? { ...word, text: joined } : words[++i];
    found.push({ flag, role, value });
  }
  return found;
}

/** gh api: `--input` is a file; each field is checked as typed, or from its file (`-F key=@file`). A body comes from a file. */
function apiCall(words: Word[], post: GhPost, cd: boolean): void {
  const FIELDS: Record<string, "raw" | "typed"> = {
    "-f": "raw",
    "--raw-field": "raw",
    "-F": "typed",
    "--field": "typed",
  };
  const roles: Record<string, Role> = { "--input": FILE, "-f": TEXT, "--raw-field": TEXT, "-F": TEXT, "--field": TEXT };
  for (const { flag, value } of flagValues(words, roles)) {
    if (value === undefined) continue;
    if (flag === "--input") {
      addFile(post, "gh api --input", value, cd);
      continue;
    }
    const eq = value.text.indexOf("=");
    const key = eq === -1 ? value.text : value.text.slice(0, eq);
    const field = eq === -1 ? "" : value.text.slice(eq + 1);
    const label = `gh api ${flag} ${key}`;
    if (FIELDS[flag] === "typed" && field.startsWith("@")) addFile(post, label, { ...value, text: field.slice(1) }, cd);
    else if (key === "body")
      post.refusals.push(`${label}: the body goes in a file. Write it to a file and pass -F body=@<file>.`);
    else addText(post, label, { ...value, text: field });
  }
}

function addText(post: GhPost, label: string, value: Word): void {
  if (value.expanded) post.refusals.push(`${label}: ${SHELL_CHANGES}`);
  else post.texts.push({ label, text: value.text });
}

function addFile(post: GhPost, label: string, value: Word, cd: boolean): void {
  if (value.expanded) post.refusals.push(`${label}: ${SHELL_CHANGES}`);
  else if (value.text === "-") post.refusals.push(`${label}: text from stdin can't be checked. Give a file.`);
  else if (cd && !isAbsolute(value.text))
    post.refusals.push(`${label}: after a cd the check can't tell which file this is. Give its absolute path.`);
  else post.files.push({ label, path: value.text });
}

/**
 * The command as the shell splits it: segments at `;`, `&`, `|`, newlines and parentheses, each a list of words.
 * Quotes are taken off; `$`, backticks and a leading `~` mark a word as one the shell would change, and each `$(…)`
 * or backtick substitution is kept so its own command can be read. Throws on quoting it can't close.
 */
export function lex(command: string): Word[][] {
  const segments: Word[][] = [[]];
  let word: Word | null = null;
  const current = (): Word => (word ??= { text: "", expanded: false, subs: [] });
  const end = () => {
    if (word !== null) segments[segments.length - 1]!.push(word);
    word = null;
  };
  let i = 0;
  while (i < command.length) {
    const c = command[i]!;
    if (c === "'") {
      const close = command.indexOf("'", i + 1);
      if (close === -1) throw new Error("unclosed quote");
      current().text += command.slice(i + 1, close);
      i = close + 1;
    } else if (c === '"') i = doubleQuoted(command, i + 1, current());
    else if (c === "\\") {
      if (i + 1 >= command.length) throw new Error("trailing backslash");
      if (command[i + 1] !== "\n") current().text += command[i + 1];
      i += 2;
    } else if (c === "$" || c === "`") i = expansion(command, i, current());
    else if (c === "#" && word === null) {
      const newline = command.indexOf("\n", i);
      i = newline === -1 ? command.length : newline;
    } else if (c === " " || c === "\t") {
      end();
      i++;
    } else if (";&|\n()".includes(c)) {
      end();
      if (segments[segments.length - 1]!.length > 0) segments.push([]);
      i++;
    } else {
      if (c === "~" && word === null) current().expanded = true;
      current().text += c;
      i++;
    }
  }
  end();
  return segments.filter((s) => s.length > 0);
}

/** Reads a double-quoted part from `from` (after its opening quote) into the word; returns the index after the close. */
function doubleQuoted(command: string, from: number, word: Word): number {
  let i = from;
  while (i < command.length) {
    const c = command[i]!;
    if (c === '"') return i + 1;
    if (c === "\\" && i + 1 < command.length && '$`"\\\n'.includes(command[i + 1]!)) {
      if (command[i + 1] !== "\n") word.text += command[i + 1];
      i += 2;
    } else if (c === "$" || c === "`") i = expansion(command, i, word);
    else {
      word.text += c;
      i++;
    }
  }
  throw new Error("unclosed double quote");
}

/** Reads a `$…` or backtick expansion at `at` into the word, marking it; returns the index after it. */
function expansion(command: string, at: number, word: Word): number {
  const next = command[at + 1];
  if (command[at] === "`") {
    let i = at + 1;
    while (i < command.length && command[i] !== "`") i += command[i] === "\\" ? 2 : 1;
    if (i >= command.length) throw new Error("unclosed backtick");
    return substitution(command, at, at + 1, i, i + 1, word);
  }
  if (next === "(") {
    const close = closingParen(command, at + 2);
    return substitution(command, at, at + 2, close, close + 1, word);
  }
  if (next === "{") {
    const close = command.indexOf("}", at + 2);
    if (close === -1) throw new Error("unclosed ${");
    word.text += command.slice(at, close + 1);
    word.expanded = true;
    return close + 1;
  }
  if (next === "'") {
    const close = command.indexOf("'", at + 2);
    if (close === -1) throw new Error("unclosed $'");
    word.text += command.slice(at, close + 1);
    word.expanded = true;
    return close + 1;
  }
  const name = /^(?:[A-Za-z_][A-Za-z0-9_]*|[0-9@*#?$!-])/.exec(command.slice(at + 1));
  if (name === null) {
    word.text += "$";
    return at + 1;
  }
  word.text += `$${name[0]}`;
  word.expanded = true;
  return at + 1 + name[0].length;
}

function substitution(command: string, at: number, from: number, to: number, after: number, word: Word): number {
  word.text += command.slice(at, after);
  word.expanded = true;
  word.subs.push(command.slice(from, to));
  return after;
}

/** The index of the `)` that closes a `$(` whose body starts at `from`, skipping quoted parts. */
function closingParen(command: string, from: number): number {
  let depth = 1;
  let i = from;
  while (i < command.length) {
    const c = command[i]!;
    if (c === "\\") i += 2;
    else if (c === "'") {
      const close = command.indexOf("'", i + 1);
      if (close === -1) break;
      i = close + 1;
    } else if (c === '"') {
      i++;
      while (i < command.length && command[i] !== '"') i += command[i] === "\\" ? 2 : 1;
      i++;
    } else {
      if (c === "(") depth++;
      if (c === ")" && --depth === 0) return i;
      i++;
    }
  }
  throw new Error("unclosed $(");
}

/**
 * Every reason to block a Bash command, empty when it may run. Files are read from the session's cwd. With
 * GUARD_SHAPES_ONLY=1 the lists are skipped, as in the git hooks, and shapes are still checked.
 * `say` gets the line that tells so. Lists that can't be read anywhere else block, so the check fails closed. Never
 * prints a value.
 */
export async function checkGhCommand(
  command: string,
  cwd: string,
  env: Readonly<Record<string, string | undefined>>,
  ports: GuardPorts,
  paths: GuardPaths,
  say: (line: string) => void,
): Promise<string[]> {
  const post = ghPosts(command);
  if (post.refusals.length > 0) return post.refusals;
  if (post.files.length === 0 && post.texts.length === 0) return [];
  let index: TermIndex | null = null;
  if (skipsLists(env)) say(SHAPES_ONLY);
  else {
    const lists = await guardLists(ports, paths);
    if (lists.index === null)
      return [`The real-data lists can't be read, so nothing is posted: ${lists.problems.join(" ")}`];
    index = lists.index;
  }
  const problems: string[] = [];
  const check = (label: string, text: string) => {
    for (const finding of textFindings(text, index)) problems.push(`${label}: ${formatFinding(finding)}`);
  };
  for (const { label, text } of post.texts) check(label, text);
  for (const { label, path } of post.files) {
    const text = await ports.readText(isAbsolute(path) ? path : resolve(cwd, path));
    if (text === null) problems.push(`${label} ${path}: can't be read, so nothing is posted.`);
    else check(`${label} ${path}`, text);
  }
  return problems;
}

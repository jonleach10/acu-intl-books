// The release archive's check (#78, plan 78 §4.1 step 4). Pure: it reads only what each file's `read` gives it.
// A release is public once published, so this refuses, with the path and the reason but never the value:
// - a path outside the allowlist, or one that climbs out of the archive, and a link that points out of it;
// - a real-data or credential name (the sandbox guard's FORBIDDEN_PATHS, or a name starting .env) at any depth;
// - native code: a *.node addon or a Mach-O file, so nothing in a release needs a signature;
// - in our own files (server/, screens/, launcher/, release.json, changes.json), a bank identifier's shape or a long
//   digit run (src/shared/bank-ids.ts), an email address, a Google ID's shape, a Claude login's or a GitHub token's.
//   Third-party code isn't scanned: node_modules/, and screens/third-party/, where the release build puts React
//   (vite.screens.config.ts);
// - for a published release, any value the guard's real-data lists hold (scripts/guard/lists.ts), in our own files,
//   package.json and package-lock.json, and in their paths, also when written with escapes (listedIn);
// - the OAuth client in a dry run, and its absence in a published archive;
// - a rehearsal's file, rehearsal.json, at any depth, and a rehearsal's launcher, in anything but a rehearsal (#506).
//   A rehearsal must hold its file and a client, and is checked against the lists when it's given them.
// checkPacked then reads the packed archive's tar headers: none may name the account that packed it.

import { posix } from "node:path";
import { findIbanShapes, scrubBankIds } from "../../src/shared/bank-ids";
import { REHEARSAL_FILE, REHEARSAL_NAME } from "../../src/app/server/rehearsal";
import { REHEARSAL_SHOWN } from "./rehearsal";
import { FORBIDDEN_PATHS, FORBIDDEN_ROOT_PREFIX } from "../../src/sandbox/forbidden-files";
import { explain } from "../guard/findings";
import type { TermIndex, TermKind } from "../guard/lists";
import { credentialsIn, EMAIL, GOOGLE_ID, MASK } from "../guard/shapes";

export interface ArchiveFile {
  /** Relative to the archive's top folder, with forward slashes, such as "server/index.js". */
  path: string;
  /** A symbolic link's target, as the link holds it. Its own contents aren't read. */
  link?: string;
  read(): Uint8Array;
}

export interface Finding {
  path: string;
  why: string;
}

/**
 * A published release is checked against the real-data lists too, so it can't be checked without them. A rehearsal,
 * which never leaves the Mac it is built on, may be, and says when it isn't: null.
 */
export type CheckOptions =
  | { publish: false; rehearsal?: undefined; lists?: undefined }
  | { publish: true; rehearsal?: undefined; lists: TermIndex }
  | { publish: false; rehearsal: true; lists: TermIndex | null };

/** The archive's folders, each holding anything inside. */
const FOLDERS = ["server", "screens", "node_modules", "launcher"];
/** The archive's files at the top. */
const TOP_FILES = ["package.json", "package-lock.json", "release.json", "changes.json"];
const OAUTH_CLIENT = "oauth-client.json";
/** Our own files: scanned for real data's shapes. */
const OWN_FOLDERS = ["server", "screens", "launcher"];
const OWN_TOP_FILES = ["release.json", "changes.json"];
/** Checked against the lists as well, though not for shapes: npm's checksums are long runs of letters and digits. */
const LISTS_ONLY = ["package.json", "package-lock.json"];
const CREDENTIALS = { "claude-login": "a Claude login's shape", "github-token": "a GitHub token's shape" } as const;
/**
 * The screens' third-party code, split out by the release build: React's bit flags are long digit runs. The build puts
 * a chunk in third-party/ only when every module in it comes from node_modules (vite.screens.config.ts); a chunk's
 * name never makes it third-party, since a module of ours can take any name.
 */
const SCREENS_THIRD_PARTY = /^screens\/third-party\/[^/]+\.js$/;
/** What every release must hold. */
const REQUIRED = ["server/index.js", "screens/index.html"];

/** The first four bytes of a Mach-O file, either byte order, thin or universal. */
const MACH_O = ["feedface", "feedfacf", "cefaedfe", "cffaedfe", "cafebabe", "bebafeca"];

/** Every finding in the archive's files, one per path, in the files' order; empty when it can be released. */
export function checkArchive(files: readonly ArchiveFile[], opts: CheckOptions): Finding[] {
  const findings: Finding[] = [];
  for (const file of files) {
    const reasons = reasonsFor(file, opts);
    if (reasons.length > 0) findings.push({ path: shownPath(file.path, opts), why: reasons.join("; ") });
  }
  const paths = new Set(files.map((f) => f.path));
  for (const path of REQUIRED) if (!paths.has(path)) findings.push({ path, why: "missing: every release holds it" });
  if (opts.publish && !paths.has(OAUTH_CLIENT))
    findings.push({ path: OAUTH_CLIENT, why: "missing: a published release carries the app's OAuth client" });
  if (opts.rehearsal)
    for (const path of [OAUTH_CLIENT, REHEARSAL_FILE])
      if (!paths.has(path)) findings.push({ path, why: "missing: every rehearsal holds it" });
  return findings;
}

function reasonsFor(file: ArchiveFile, opts: CheckOptions): string[] {
  const segments = file.path.split("/");
  if (file.path.startsWith("/") || segments.some((s) => s === "" || s === "." || s === ".."))
    return ["not a plain path inside the archive"];

  const reasons: string[] = [];
  const top = segments[0]!;
  const inFolder = FOLDERS.includes(top) && segments.length > 1;
  const rehearsals = opts.rehearsal === true && file.path === REHEARSAL_FILE;
  const isTopFile = segments.length === 1 && (TOP_FILES.includes(top) || top === OAUTH_CLIENT);
  if (!inFolder && !isTopFile && !rehearsals) reasons.push("outside the allowlist");
  // In any case, as a Mac's disk reads names.
  if (!rehearsals && segments.some((s) => s.toLowerCase() === REHEARSAL_FILE))
    reasons.push("a rehearsal's file, which goes at the top of a rehearsal only");
  if (file.path === OAUTH_CLIENT && !opts.publish && !opts.rehearsal)
    reasons.push("the OAuth client goes in a published release only");
  if (isForbiddenName(segments)) reasons.push("a real-data or credential name");
  if (file.path.endsWith(".node")) reasons.push("a native addon");
  const own = isOwn(segments) && !SCREENS_THIRD_PARTY.test(file.path);
  const lists = own || LISTS_ONLY.includes(file.path) ? (opts.lists ?? null) : null;
  if (file.link !== undefined) {
    if (linksOut(file.path, file.link)) reasons.push("a link that points out of the archive");
    if (lists !== null) reasons.push(...listedIn([file.path, file.link], lists));
    return reasons;
  }
  const bytes = file.read();
  if (isMachO(bytes)) reasons.push("a Mach-O file");
  const text = Buffer.from(bytes).toString("utf8");
  if (own) reasons.push(...shapesIn(text));
  // The server names a rehearsal's home too, to refuse any other; only the launcher acts on it.
  if (top === "launcher" && !opts.rehearsal && [REHEARSAL_NAME, REHEARSAL_SHOWN].some((name) => text.includes(name)))
    reasons.push("a rehearsal's launcher");
  if (lists !== null) reasons.push(...listedIn([file.path, text, ...utf16In(bytes)], lists));
  return reasons;
}

/** The path as a finding may show it: a listed value in it is hidden, whichever reason refused the file. */
function shownPath(path: string, opts: CheckOptions): string {
  const { lists } = opts;
  if (!lists || listedIn([path], lists).length === 0) return path;
  // Hidden as it is written, then again after each kind of escape is undone.
  return [(text: string) => text, ...UNDO].reduce(
    (shown, undo) => lists.maskIn(undo(shown).normalize("NFKC"), MASK),
    path,
  );
}

/**
 * What the real-data lists hold of these texts, by kind only. Each text is read as it is, then with one more kind of
 * escape undone each time. Not found: words joined as in camelCase, digits joined to letters, a word split by an
 * invisible character, and base64.
 */
function listedIn(texts: readonly string[], lists: TermIndex): string[] {
  const kinds = new Set<TermKind>();
  for (const text of texts) {
    const forms = new Set([text]);
    UNDO.reduce((form, undo) => {
      const undone = undo(form);
      forms.add(undone);
      return undone;
    }, text);
    for (const form of forms) for (const kind of lists.kindsIn(form)) kinds.add(kind);
  }
  return [...kinds].map((kind) => explain(`term:${kind}`));
}

/**
 * The bytes read as UTF-16, when they can be: such text holds zero bytes. Read from the first byte and from the
 * second, which finds it at any place in a binary file, and finds big-endian text too, but for letters past Latin-1.
 */
function utf16In(bytes: Uint8Array): string[] {
  if (!bytes.includes(0)) return [];
  const buffer = Buffer.from(bytes);
  return [buffer.toString("utf16le"), buffer.subarray(1).toString("utf16le")];
}

const ESCAPE = /\\(?:u\{([0-9a-f]{1,6})\}|u([0-9a-f]{4})|x([0-9a-f]{2})|[bfnrtv0])/gi;

/** JavaScript's and JSON's escapes as the characters they stand for: a bundler may write "ü" as "\u00fc". */
function unescaped(text: string): string {
  return text.replace(ESCAPE, (_, braced?: string, four?: string, two?: string) => {
    const hex = braced ?? four ?? two;
    // A half of a surrogate pair stays a half, and joins the other half in the text.
    return hex === undefined ? " " : character(parseInt(hex, 16));
  });
}

const character = (code: number): string => (code > 0x10ffff ? " " : String.fromCodePoint(code));

/** Percent escapes, as in an address: each run is the bytes of UTF-8 text. */
const unpercented = (text: string): string =>
  text.replace(/(?:%[0-9a-f]{2})+/gi, (run) => Buffer.from(run.replaceAll("%", ""), "hex").toString("utf8"));

/** The accents HTML names, each as the mark that joins the letter before it. */
const ACCENTS: Record<string, string> = {
  ...{ uml: "\u0308", acute: "\u0301", grave: "\u0300", circ: "\u0302", tilde: "\u0303", ring: "\u030a" },
  ...{ cedil: "\u0327", caron: "\u030c" },
};
const LETTERS: Record<string, string> = { szlig: "ß", oslash: "ø", aelig: "æ", oelig: "œ" };
const ENTITY = /&(?:#x([0-9a-f]{1,6})|#([0-9]{1,7})|([a-z])(uml|acute|grave|circ|tilde|ring|cedil|caron)|([a-z]+));/gi;

/** HTML's entities. A named one that is no letter, such as &nbsp;, separates words. */
const unentitied = (text: string): string =>
  text.replace(ENTITY, (_, hex?: string, decimal?: string, letter?: string, accent?: string, name?: string) => {
    if (letter !== undefined) return letter + ACCENTS[accent!.toLowerCase()]!;
    if (name !== undefined) return LETTERS[name.toLowerCase()] ?? " ";
    return character(hex === undefined ? Number(decimal) : parseInt(hex, 16));
  });

/** Each kind of escape undone, in the order they are undone. */
const UNDO = [unescaped, unpercented, unentitied];

/** A forbidden path at any depth: each tail of the path is checked as the sandbox guard checks the repo's root. */
function isForbiddenName(segments: readonly string[]): boolean {
  const lower = segments.map((s) => s.toLowerCase());
  if (lower.some((s) => s.startsWith(FORBIDDEN_ROOT_PREFIX))) return true;
  return lower.some((_, i) => {
    const tail = lower.slice(i).join("/");
    return (FORBIDDEN_PATHS as readonly string[]).some((f) => tail === f || tail.startsWith(`${f}/`));
  });
}

function linksOut(path: string, target: string): boolean {
  if (posix.isAbsolute(target)) return true;
  const resolved = posix.normalize(posix.join(posix.dirname(path), target));
  return resolved === ".." || resolved.startsWith("../");
}

function isMachO(bytes: Uint8Array): boolean {
  if (bytes.length < 4) return false;
  return MACH_O.includes(Buffer.from(bytes.subarray(0, 4)).toString("hex"));
}

function isOwn(segments: readonly string[]): boolean {
  return segments.length === 1 ? OWN_TOP_FILES.includes(segments[0]!) : OWN_FOLDERS.includes(segments[0]!);
}

const BLOCK = 512;
/** The owner names a header may hold: none, or the superuser's (GNU tar writes root into its long-name entries). */
const NOBODY = ["", "root", "wheel"];

/**
 * The packed archive's tar headers (uncompressed tar): one finding, at the first entry that has it, when any header
 * or pax record gives an owner's name other than NOBODY's or an owner's id other than 0. A published archive is
 * public, so it never names the account that packed it. Like checkArchive, it says what, never the value.
 */
export function checkPacked(tar: Uint8Array): Finding[] {
  const bytes = Buffer.from(tar.buffer, tar.byteOffset, tar.byteLength);
  let first: string | undefined;
  let entries = 0;
  for (let at = 0; at + BLOCK <= bytes.length;) {
    const header = bytes.subarray(at, at + BLOCK);
    if (header.every((byte) => byte === 0)) break;
    const size = octal(header, 124, 12);
    if (!Number.isFinite(size)) throw new Error("The packed archive isn't a tar archive this check can read.");
    const type = field(header, 156, 1);
    const named =
      octal(header, 108, 8) !== 0 ||
      octal(header, 116, 8) !== 0 ||
      !NOBODY.includes(field(header, 265, 32)) ||
      !NOBODY.includes(field(header, 297, 32)) ||
      ((type === "x" || type === "g") && paxNamesOwner(bytes.subarray(at + BLOCK, at + BLOCK + size)));
    if (named) {
      entries++;
      first ??= entryPath(header);
    }
    at += BLOCK + Math.ceil(size / BLOCK) * BLOCK;
  }
  return first === undefined ? [] : [{ path: first, why: `a tar header names its owner (${entries} entries)` }];
}

/** A header's text field: its bytes up to the first NUL. */
function field(header: Buffer, at: number, length: number): string {
  const raw = header.subarray(at, at + length);
  const end = raw.indexOf(0);
  return raw.subarray(0, end === -1 ? length : end).toString("utf8");
}

/** A header's octal number; NaN when it isn't one (such as a base-256 number), which counts as an owner's id. */
function octal(header: Buffer, at: number, length: number): number {
  const digits = field(header, at, length).trim();
  return /^[0-7]*$/.test(digits) ? parseInt(digits || "0", 8) : NaN;
}

/** The entry's path; a POSIX ustar header may hold its start in the prefix field. */
function entryPath(header: Buffer): string {
  const name = field(header, 0, 100);
  const prefix = field(header, 257, 6) === "ustar" ? field(header, 345, 155) : "";
  return prefix ? `${prefix}/${name}` : name;
}

/** Whether a pax header's records ("<length> <key>=<value>\n") give an owner's name or a non-zero id. */
function paxNamesOwner(body: Uint8Array): boolean {
  return Buffer.from(body)
    .toString("utf8")
    .split("\n")
    .some((record) => {
      const match = /^\d+ (uname|gname|uid|gid)=(.*)$/.exec(record);
      if (!match) return false;
      const [, key, value] = match;
      return key === "uname" || key === "gname" ? !NOBODY.includes(value!) : Number(value) !== 0;
    });
}

/** What real data's shapes the text holds, by kind only. */
function shapesIn(text: string): string[] {
  const found: string[] = [];
  if (findIbanShapes(text) > 0 || scrubBankIds(text) !== text)
    found.push("a bank identifier's shape or a long digit run");
  if (EMAIL.test(text)) found.push("an email address");
  if (GOOGLE_ID.test(text)) found.push("a Google ID's shape");
  for (const kind of credentialsIn(text)) found.push(CREDENTIALS[kind]);
  return found;
}

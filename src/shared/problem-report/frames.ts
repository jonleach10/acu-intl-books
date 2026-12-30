// An error, cleaned for a problem report: its class, HTTP status, Node code and where in the
// code it was thrown. Never its message, which can hold a sheet ID, a file name or Amazon's URL. The one module in
// problem-report/ that reads an error's stack (a source test holds it to that).

import { fileURLToPath } from "node:url";
import { maskBankDetails } from "./bank-mask";

/** An error's class name as a report may show it. */
const CLASS = /^[A-Z][A-Za-z0-9]{0,40}$/;
/** A Node error code, such as ENOTFOUND or EAI_AGAIN. */
const NODE_CODE = /^E[A-Z_]{2,20}$/;
/** A function name as a report may show it. */
const FUNCTION = /^[A-Za-z_$][\w$.<>]{0,80}$/;
/** A file of the app's own code, relative to its root. Never one with `..` in it, which could leave src/ again. */
const SOURCE_FILE = /^src\/(?!.*\.\.)[\w/.-]+\.(ts|tsx)$/;
/**
 * A file of the installed app's server, relative to its release: server/index.js, or a chunk the build put beside it, its
 * module's name and an eight-character hash (vite.server.config.ts). Nothing else in server/, and nothing in a folder
 * there. The report's check (gate.ts) takes the same shape.
 */
export const SERVER_FILE_SOURCE = String.raw`server/(?:index|[a-z][a-z0-9-]{0,40}-[\w-]{8})\.js`;
const SERVER_FILE = new RegExp(`^${SERVER_FILE_SOURCE}$`);
/** A package's name, scoped or not. */
const PACKAGE = /^(@[a-z0-9._-]+\/)?[a-z0-9._-]+$/i;
/** A line of a stack that names a frame. */
const FRAME_LINE = /^\s+at (.+)$/;

/** The most frames a report shows, innermost first. */
export const MAX_FRAMES = 15;

/** What a report may say about an error without its text. */
export interface ErrorFacts {
  /** The error's name when it looks like a class name, else `Error`. */
  class: string;
  /** An HTTP status, 100 to 599. */
  status: number | null;
  /** A Node error code, from the error or its cause. */
  code: string | null;
}

/** One place in the code. Outside the app's own files there's no line or column. */
export interface CleanFrame {
  /** The function's name, or `(anonymous)`. */
  fn: string;
  /** `src/...`, `server/<file>.js`, `node_modules/<package>`, `node:internal` or `(elsewhere)`. */
  file: string;
  line: number | null;
  column: number | null;
}

/** An error as a report may hold it. */
export interface CleanError extends ErrorFacts {
  frames: CleanFrame[];
}

type Props = {
  name?: unknown;
  status?: unknown;
  code?: unknown;
  cause?: unknown;
  errors?: unknown;
  stack?: unknown;
};

function props(value: unknown): Props {
  return typeof value === "object" && value !== null ? (value as Props) : {};
}

function httpStatus(value: unknown): number | null {
  return typeof value === "number" && Number.isInteger(value) && value >= 100 && value <= 599 ? value : null;
}

function nodeCode(value: unknown): string | null {
  return typeof value === "string" && NODE_CODE.test(value) ? value : null;
}

/** The error's class, status and code: the parts that can't carry a value. */
export function errorFacts(err: unknown): ErrorFacts {
  const e = props(err);
  return {
    class: typeof e.name === "string" && CLASS.test(e.name) ? e.name : "Error",
    status: httpStatus(e.status) ?? httpStatus(e.code),
    code: nodeCode(e.code) ?? nodeCode(props(e.cause).code),
  };
}

/**
 * The error's facts and up to 15 frames of its stack. `root` is the folder the code is in, a checkout or a release: a
 * path inside it becomes `src/...` or `server/...`, so the Mac's user name never survives.
 */
export function cleanError(err: unknown, root: string): CleanError {
  return { ...errorFacts(err), frames: frames(props(err).stack, root.replace(/\/+$/, "")) };
}

/** How many places a line of the server's log names. */
const PLACES = 3;

/** The first places in the app's own code, innermost first, each a file and its line. */
export function ownPlaces({ frames }: CleanError): string[] {
  return frames
    .filter((f) => f.line !== null)
    .slice(0, PLACES)
    .map((f) => `${f.file}:${f.line}`);
}

/** A cleaned error in the server's log: its class, status and Node code, then the first places in the app's own code. */
export function cleanForLog(error: CleanError): string {
  const facts = [error.class, error.status, error.code].filter((part) => part !== null).join(" ");
  const places = ownPlaces(error);
  return places.length === 0 ? facts : `${facts} at ${places.join(", ")}`;
}

/**
 * The frames are the stack's last lines that name a frame. The message comes first and can run over several
 * lines, so only the unbroken block at the end counts. A frame-shaped line from a message that ends the block
 * names a place outside the app's files, so it keeps no function name.
 */
function frames(stack: unknown, root: string): CleanFrame[] {
  if (typeof stack !== "string") return [];
  const lines = stack.split(/\r?\n/);
  const first = firstFrame(lines);
  return lines.slice(first, first + MAX_FRAMES).map((line) => frame(FRAME_LINE.exec(line)![1]!, root));
}

/** Where the unbroken block of frames at the stack's end begins; past the last line when it has none. */
function firstFrame(lines: readonly string[]): number {
  let first = lines.length;
  while (first > 1 && FRAME_LINE.test(lines[first - 1]!)) first--;
  return first;
}

function frame(line: string, root: string): CleanFrame {
  // An anonymous async caller has no brackets: "async file:///...".
  const text = line.replace(/^async /, "");
  const named = /^(.*) \((.*)\)$/.exec(text);
  const where = place(named ? named[2]! : text, root);
  if (where.file === ELSEWHERE.file) return { fn: "(anonymous)", ...where };
  return { fn: named ? functionName(named[1]!) : "(anonymous)", ...where };
}

function functionName(raw: string): string {
  const name = raw.replace(/^new /, "").replace(/ \[as [^\]]*\]$/, "");
  return FUNCTION.test(name) ? name : "(anonymous)";
}

const ELSEWHERE = { file: "(elsewhere)", line: null, column: null } as const;

function place(location: string, root: string): Omit<CleanFrame, "fn"> {
  const at = /^(.*):(\d+):(\d+)$/.exec(location);
  let path = at ? at[1]! : location;
  if (path.startsWith("node:")) return { file: "node:internal", line: null, column: null };
  if (path.startsWith("file://")) {
    try {
      path = fileURLToPath(path);
    } catch {
      return ELSEWHERE;
    }
  }
  if (root === "" || !path.startsWith(`${root}/`) || path.includes("/../")) return ELSEWHERE;
  const modules = path.lastIndexOf("/node_modules/");
  if (modules >= 0) {
    const [scope = "", name = ""] = path.slice(modules + "/node_modules/".length).split("/");
    const pkg = scope.startsWith("@") ? `${scope}/${name}` : scope;
    return PACKAGE.test(pkg) ? { file: `node_modules/${pkg}`, line: null, column: null } : ELSEWHERE;
  }
  const file = path.slice(root.length + 1);
  // The server's files run long, so one without its line says nothing: the check refuses it too.
  if (SOURCE_FILE.test(file) || (at !== null && SERVER_FILE.test(file))) {
    return { file, line: at ? Number(at[2]) : null, column: at ? Number(at[3]) : null };
  }
  return ELSEWHERE;
}

/** How many errors a report's code is looked for in: the error, then what it wraps, one in the other. */
export const MAX_CAUSES = 5;
/** The most characters of one error's text that are kept: some errors carry a whole web page. */
export const MAX_ERROR_TEXT = 100_000;
/** What stands before the text of an error another one wraps, and of each error a joined one is made of. */
export const CAUSED_BY = "Caused by:";
export const ONE_OF = "One of its errors:";
/** What stands in for the browser's call log: its page requests, with their headers and so Amazon's session cookies. */
export const CALL_LOG_OUT = "(The browser's call log is left out here: it can hold a sign-in.)";
/** What ends a text that was cut. */
export const CUT_HERE = "(The text is cut here.)";

/**
 * The error's text, its message and stack, and the text of what it wraps, down to the last error a report's code can come
 * from: each with every bank identifier masked, and cut when it's very long. For the error's file kept on the admin's Mac
 * only; it never goes into a report. "" when no error says anything.
 */
export function errorText(err: unknown): string {
  const said: string[] = [];
  const say = (before: string[], one: unknown): void => {
    const text = ownText(one);
    if (text.trim() !== "") said.push(...before, text);
  };
  const seen = new Set<unknown>();
  // The last error looked at for a code can take it from its own cause (errorFacts), hence one more.
  for (let at = err; seen.size <= MAX_CAUSES && !seen.has(at) && (seen.size === 0 || at != null); at = causeOf(at)) {
    say(seen.size === 0 ? [] : [CAUSED_BY], at);
    seen.add(at);
    for (const part of partsOf(at)) say([ONE_OF], part);
  }
  return said.join("\n");
}

/** The most characters of one error's text that are read for what to mask: millions take too long, or can't be. */
const MAX_READ = 1_000_000;
/** What goes from the end of a text cut before the masking, so no part of an identifier stays there. */
const AT_THE_CUT = 1_000;

/** One error's own text, without what it wraps. "" when it can't be read: a problem is kept without its error's words. */
function ownText(err: unknown): string {
  try {
    const { stack } = props(err);
    const text = withoutCallLog(typeof stack === "string" ? stack : String(err));
    const whole = text.length <= MAX_READ;
    const masked = maskBankDetails(withoutSignIn(whole ? text : text.slice(0, MAX_READ)));
    const clean = whole ? masked : masked.slice(0, -AT_THE_CUT);
    return whole && clean.length <= MAX_ERROR_TEXT ? clean : `${clean.slice(0, MAX_ERROR_TEXT)}\n${CUT_HERE}\n`;
  } catch {
    return "";
  }
}

/** The text without the values a sign-in goes by: a cookie's or a token's, and what follows Amazon's sign-in address. */
function withoutSignIn(text: string): string {
  return text
    .replace(
      /((?:set-)?cookie|authorization|(?:access|refresh|id)_?token|client_secret)(["']?\s{0,2}[:=])[^\n]*/gi,
      "$1$2 …",
    )
    .replace(/([?&]code=)[^&\s"']+/gi, "$1…")
    .replace(/(\/ap\/[\w/-]{0,100}\?)[^\s"'<>]*/gi, "$1…");
}

function causeOf(err: unknown): unknown {
  try {
    return props(err).cause;
  } catch {
    return undefined;
  }
}

/** The first errors a joined one is made of, such as one for each address a connection tried. */
function partsOf(err: unknown): unknown[] {
  try {
    const { errors } = props(err);
    return Array.isArray(errors) ? errors.slice(0, MAX_CAUSES) : [];
  } catch {
    return [];
  }
}

/** Playwright ends its message with the call log, so all of it goes, up to the frames. */
function withoutCallLog(stack: string): string {
  const start = stack.indexOf("Call log:");
  if (start < 0) return stack;
  const lines = stack.split(/\r?\n/);
  return [`${stack.slice(0, start)}${CALL_LOG_OUT}`, ...lines.slice(firstFrame(lines))].join("\n");
}

// Starts macOS's own text reader on one file: osascript, which every Mac has, with launcher/read-text.js, which also draws
// a page. The program gets the file's path and a page's number, no address, no token and none of the app's environment,
// and its answer stays in memory: it is written, logged and thrown nowhere. The sandbox can't reach this module: it starts
// no program.

import { execFile } from "node:child_process";
import { join, resolve } from "node:path";
import { macPageFrom, type MacPagePort, macTextFrom, type MacTextPort, type MacTextProblem } from "./mac-text";

/** By its full path, so nothing else on the PATH answers for it. */
const OSASCRIPT = { file: "/usr/bin/osascript", args: ["-l", "JavaScript"] };
/** A page takes about half a second. */
const READ_MS = 60_000;
/**
 * In bytes: far more than the text of a long scan, or the picture of a page. Not as a product, which the build works out:
 * the release check takes the eight digits for a bank's.
 */
const MOST_PRINTED = 32e6;

export interface MacTextOptions {
  /** The checkout, or the installed app's release: both hold launcher/read-text.js. */
  codeRoot: string;
  platform?: NodeJS.Platform;
  program?: { file: string; args: readonly string[] };
  limitMs?: number;
}

type Printed = { ok: true; printed: string } | { ok: false; why: MacTextProblem };

/**
 * The real port. Make one and keep it for a whole run. The first read after a macOS update can take longer than the
 * limit: macOS then prepares its reader for this Mac, and goes on with that when the program is stopped. So the first
 * receipt the port's reader gets to work on has a second go, once. A new port for each receipt would give every one two.
 */
export function macText(options: MacTextOptions): MacTextPort & MacPagePort {
  const { codeRoot, platform = process.platform, program = OSASCRIPT, limitMs = READ_MS } = options;
  const script = join(codeRoot, "launcher", "read-text.js");
  let prepared = false;

  const start = (...given: string[]): Promise<Printed> =>
    new Promise((done) => {
      try {
        execFile(
          program.file,
          [...program.args, script, ...given],
          { encoding: "utf8", env: {}, timeout: limitMs, killSignal: "SIGKILL", maxBuffer: MOST_PRINTED },
          (error, printed) => {
            if (error === null) done({ ok: true, printed });
            // Stopped by the limit, and not for printing too much, which has a code. What went wrong isn't told: the
            // error could quote the receipt.
            else done({ ok: false, why: error.killed && typeof error.code !== "string" ? "timed-out" : "failed" });
          },
        );
      } catch {
        // Some starts are refused at once, such as a path with a NUL in it.
        done({ ok: false, why: "failed" });
      }
    });
  const readOnce = async (path: string) => {
    const answer = await start(path);
    return answer.ok ? macTextFrom(answer.printed) : answer;
  };

  return {
    async read(path) {
      if (platform !== "darwin") return { ok: false, why: "not-a-mac" };
      const whole = resolve(path);
      let result = await readOnce(whole);
      if (!prepared && !result.ok && result.why === "timed-out") result = await readOnce(whole);
      // A file turned away before the reader read anything shows nothing about whether macOS has prepared it.
      if (result.ok || result.why === "no-text" || result.why === "timed-out") prepared = true;
      return result;
    },
    async draw(path, page) {
      if (platform !== "darwin") return null;
      const answer = await start(resolve(path), String(page));
      return answer.ok ? macPageFrom(answer.printed) : null;
    },
  };
}

// The real ports of npm run release -- --publish: git and gh with support's own sign-ins, the app's OAuth client, the
// real-data guard's lists, and a public read. Making them asks nothing and reads nothing.

import { execFile } from "node:child_process";
import { dirname, join } from "node:path";
import { createInterface, type Interface } from "node:readline";
import { promisify } from "node:util";
import { PATHS } from "../../src/shared/config";
import { type GuardPaths, type GuardPorts, guardLists } from "../guard/cli";
import { realPaths, realPorts } from "../guard/real-ports";
import { buildRelease } from "./archive";
import type { PublishLists, PublishPorts } from "./publish";

const exec = promisify(execFile);

/**
 * The app's own Desktop client, in support's secrets folder. Never PATHS.oauthClient, the command line's: a release
 * makes its client public, and the public one must be replaceable without signing support's tools out.
 */
export const APP_CLIENT_FILE = join(dirname(PATHS.oauthClient), "app-oauth-client.json");

/**
 * The command line's own client, as its file's text, or null when there is none to read. From the program's folder,
 * where the guard reads the real data (folder-setting.ts), and with its refusal: in a checkout set up for the demo
 * environment, PATHS.oauthClient is the test account's.
 */
export const commandLineClient = async (): Promise<string | null> =>
  realPorts.readText(join(realPaths().realData, ".secrets", "oauth-client.json"));

const MINUTE = 60_000;
/** git's longest step is a push, whose hook may read every commit. */
const GIT_LIMIT_MS = 10 * MINUTE;
/** gh's is the upload, on a slow line. */
const GH_LIMIT_MS = 30 * MINUTE;

/**
 * A command in a folder. Its arguments go as a list, never through a shell. It is never waited on for an answer, nor
 * past `limitMs`: then it is stopped and fails, so what a stalled one leaves is said as after any failure. git reads
 * each object as a push sends it, never this checkout's own stand-in for one (git replace).
 */
export function commandIn(
  cwd: string,
  command: string,
  env: NodeJS.ProcessEnv = process.env,
  limitMs: number = GIT_LIMIT_MS,
): (args: readonly string[]) => Promise<string> {
  return async (args) => {
    const running = exec(command, [...args], {
      cwd,
      env: { ...env, GIT_TERMINAL_PROMPT: "0", GH_PROMPT_DISABLED: "1", GIT_NO_REPLACE_OBJECTS: "1" },
      maxBuffer: 64 * 1024 * 1024,
      timeout: limitMs,
    });
    running.child.stdin?.end();
    try {
      return (await running).stdout;
    } catch (err) {
      if ((err as { killed?: unknown }).killed !== true) throw err;
      throw new Error(`${command} ${args[0]} didn't end within ${limitMs / 1000} seconds, so it was stopped.`, {
        cause: err,
      });
    }
  };
}

/**
 * The guard's lists, and a refusal for each source that is there and can't be read. The guard itself passes over two:
 * a folder in downloads/, which it takes for a file and so for one with no manifest, and the names file, which is
 * optional. With no names file, this says so. A problem names the kind of source: a folder's name can be an order's.
 */
export async function publishLists(ports: GuardPorts, paths: GuardPaths): Promise<PublishLists> {
  const downloads = `${paths.realData}/downloads/`;
  const notFolders: string[] = [];
  const noting: GuardPorts = {
    ...ports,
    readDir: async (path) => {
      const entries = await ports.readDir(path);
      if (entries === null && path.startsWith(downloads)) notFolders.push(path);
      return entries;
    },
  };
  const { index, problems } = await guardLists(noting, paths);
  const refused = (problem: string): PublishLists => ({ index: null, problems: [...problems, problem], warnings: [] });
  // A file reads as text. What reads as neither is a folder that can't be read, or can't be told from one.
  for (const path of notFolders)
    if ((await ports.readText(path)) === null) return refused("A folder in downloads/ can't be read.");
  const names = "real-data-terms.txt";
  const folder = await ports.readDir(paths.control);
  if (folder === null) return refused("The names file's folder can't be read.");
  if (!folder.includes(names))
    return { index, problems, warnings: ["There is no names file, so no list of people's names is checked."] };
  if ((await ports.readText(join(paths.control, names))) === null) return refused("The names file can't be read.");
  return { index, problems, warnings: [] };
}

/** A public address's text, asked as a Mac with no account asks. */
export async function publicText(url: string, ask: typeof fetch = fetch): Promise<string> {
  const answer = await ask(url, { credentials: "omit", cache: "no-store", signal: AbortSignal.timeout(30_000) });
  if (answer.status !== 200) throw new Error(`HTTP ${answer.status}`);
  return answer.text();
}

type TerminalEnd<T> = T & { isTTY?: boolean };

/** How long what was typed before a question has to come out of the terminal, to be dropped. */
const TYPED_BEFORE_MS = 250;

/**
 * One line that a person types after they have seen the question. Null unless both ends are a terminal, so a script or
 * a pipe can't answer, and when the question is closed with Ctrl-C or Ctrl-D.
 *
 * A build takes minutes, and what is typed meanwhile waits in the terminal. So one reader takes all of that first and is
 * thrown away with it, a half line too, whatever the terminal can do. Only then does another one ask.
 */
export async function askInTerminal(
  question: string,
  input: TerminalEnd<NodeJS.ReadableStream> = process.stdin,
  output: TerminalEnd<NodeJS.WritableStream> = process.stdout,
): Promise<string | null> {
  if (input.isTTY !== true || output.isTTY !== true) return null;
  const open = await onTerminal<true>(input, output, (_lines, done) => void setTimeout(done, TYPED_BEFORE_MS, true));
  if (open === null) return null;
  return onTerminal<string>(input, output, (lines, done) => {
    // readline draws its line again at each key, so it gets only the last one.
    const last = question.lastIndexOf("\n") + 1;
    output.write(question.slice(0, last));
    lines.question(question.slice(last), done);
  });
}

/** What `use` gives, or null when the terminal is closed first, with Ctrl-C or Ctrl-D. */
async function onTerminal<T>(
  input: NodeJS.ReadableStream,
  output: NodeJS.WritableStream,
  use: (lines: Interface, done: (answer: T) => void) => void,
): Promise<T | null> {
  const lines = createInterface({ input, output, prompt: "" });
  try {
    return await new Promise((done) => {
      const closed = () => {
        // What comes next starts on a line of its own.
        output.write("\n");
        done(null);
      };
      lines.once("close", closed);
      use(lines, (answer) => {
        lines.off("close", closed);
        done(answer);
      });
    });
  } finally {
    // Lets go of the terminal: the command would never end otherwise.
    lines.close();
  }
}

export const realPublishPorts = (root: string, log: (line: string) => void): PublishPorts => ({
  root,
  git: commandIn(root, "git"),
  gh: commandIn(root, "gh", process.env, GH_LIMIT_MS),
  readClient: () => realPorts.readText(APP_CLIENT_FILE),
  commandLineClient,
  lists: () => publishLists(realPorts, realPaths()),
  build: (opts) => buildRelease(opts),
  fetchPublic: (url) => publicText(url),
  wait: (ms) => new Promise((done) => setTimeout(done, ms)),
  canAsk: () => process.stdin.isTTY === true && process.stdout.isTTY === true,
  ask: (question) => askInTerminal(question),
  log,
});

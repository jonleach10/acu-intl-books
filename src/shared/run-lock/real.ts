// The CLI's run-lock ports over Google and this Mac: the tool spreadsheet config.json names for
// the target, the signed-in account, Node's clock, this process and Ctrl-C. The tests use cli.ts's ports
// over the fakes instead; this module loads googleapis, so the sandbox never imports it.

import { hostname } from "node:os";
import { realClock } from "../clock";
import type { Config } from "../config";
import { getAuthClient } from "../google/auth";
import { signedInAs } from "../google/drive";
import { Sheets } from "../google/sheets";
import { programFromConfig } from "../program";
import { withCliRunLock, type CliLockPorts, type CliRun } from "./cli";
import { macLetters, readHardwareId } from "./mac-id";
import { macHost } from "./record";

/**
 * An entry point's run, inside the run lock: `tool` is the command as typed (`tool-setup`),
 * `readOnly` a dry run or a read-only tool. The work gets the report's "Run lock" line.
 */
export function cliRunLocked<T>(
  config: Config,
  opts: { tool: string; what: string; readOnly: boolean; production: boolean; lockIfPresent?: boolean },
  body: (run: CliRun) => Promise<T>,
): Promise<T> {
  return withCliRunLock(
    {
      via: `CLI ${opts.tool}`,
      what: opts.what,
      readOnly: opts.readOnly,
      dateFormat: programFromConfig(config).dateFormat,
      lockIfPresent: opts.lockIfPresent ?? false,
    },
    realCliLockPorts(config, { production: opts.production }),
    body,
  );
}

/** The CLI's run-lock ports for a run on the test copy, or on production with `production`. */
export function realCliLockPorts(config: Config, opts: { production: boolean }): CliLockPorts {
  const id = opts.production ? config.toolSpreadsheetId : config.testToolSpreadsheetId;
  return {
    toolSheet: id
      ? async () => {
          const sheets = new Sheets(await getAuthClient(), id);
          await sheets.listTabs(); // Reached, or refused before any write.
          return sheets;
        }
      : null,
    whose: opts.production ? "production" : "test copy",
    whoAmI: async () => signedInAs(await getAuthClient()),
    clock: realClock,
    thisMac: realThisMac(),
    log: (line) => console.log(line),
    warn: (line) => console.error(line),
    onInterrupt: (handler) => {
      process.on("SIGINT", handler);
      return () => void process.off("SIGINT", handler);
    },
    fail: () => {
      process.exitCode = 1;
    },
    exit: (code) => process.exit(code),
  };
}

/** This start's letters, worked out once: random ones must stay the same all through it. */
let letters: string | null = null;

/** This Mac's name and letters, this process, and a check on another process here: the run lock's same-Mac rule. */
export function realThisMac(): { host: string; pid: number; processAlive: (pid: number) => boolean } {
  letters ??= macLetters(readHardwareId());
  return { host: macHost(hostname(), letters), pid: process.pid, processAlive };
}

/** Whether a process on this Mac is running: signal 0 checks without sending anything. */
function processAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    // EPERM: it runs, under another user.
    return (err as NodeJS.ErrnoException).code === "EPERM";
  }
}

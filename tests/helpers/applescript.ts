// AppleScript as the Mac itself reads it: a quote that ends a text too early stops the compiler. The tests stand in for
// osascript and osacompile when they run the launcher's scripts, so what those were given is compiled here. It compiles
// only: nothing is shown and nothing runs. Off a Mac there is no compiler, and it checks nothing.

import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/**
 * The file the launcher app runs in this home, worked out from its script's own lines as macOS would: the user's
 * Application Support, then the two texts joined to it. Throws when the script no longer says it in these three lines,
 * so a launcher that finds its file in another way needs another check.
 */
export function scriptTheLauncherRuns(launcher: string, home: string): string {
  const folder =
    /^set appHome to \(POSIX path of \(path to application support folder from user domain\)\) & "([^"]+)"$/m;
  const appHome = folder.exec(launcher)?.[1];
  const script = /^set launchScript to appHome & "([^"]+)"$/m.exec(launcher)?.[1];
  const runs = /^\tdo shell script "\/bin\/bash " & quoted form of launchScript$/m.test(launcher);
  if (appHome === undefined || script === undefined || !runs)
    throw new Error("The launcher's script no longer says what it runs in the lines this test reads.");
  return `${join(home, "Library", "Application Support")}/${appHome}${script}`;
}

/** Throws with the compiler's message when macOS can't read the script. Takes osacompile's own: a file, or -e and text. */
export function compileAppleScript(...script: string[]): void {
  if (process.platform !== "darwin") return;
  const dir = mkdtempSync(join(tmpdir(), "applescript-"));
  try {
    execFileSync("/usr/bin/osacompile", ["-o", join(dir, "made.scpt"), ...script], { stdio: "pipe" });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

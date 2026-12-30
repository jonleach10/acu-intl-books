// What tells one Mac from another for the run lock: eight letters worked out from the Mac's hardware ID, which no one
// sets and which stays the same when the computer's name changes. The ID itself never leaves this file but as those
// letters: it is written, logged and thrown nowhere.

import { execFileSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";

/** The command that prints the hardware ID, by its full path, so nothing else on the PATH answers for it. */
const IOREG = { file: "/usr/sbin/ioreg", args: ["-rd1", "-c", "IOPlatformExpertDevice"] };

/** It answers in a few milliseconds. The launcher gives the whole app 10 seconds to start, so one that hangs gets two. */
const READ_MS = 2_000;

/**
 * This Mac's hardware ID, or null when it can't be read: the command isn't there, fails, says something else or hasn't
 * answered in time, when it is killed. What went wrong isn't told, since the error could quote what the command printed.
 */
export function readHardwareId(command = IOREG, timeoutMs = READ_MS): string | null {
  try {
    const printed = execFileSync(command.file, command.args, {
      encoding: "utf8",
      timeout: timeoutMs,
      killSignal: "SIGKILL",
      stdio: ["ignore", "pipe", "ignore"],
    });
    return hardwareIdIn(printed);
  } catch {
    return null;
  }
}

const HARDWARE_ID = /"IOPlatformUUID" = "([0-9A-F]{8}(?:-[0-9A-F]{4}){3}-[0-9A-F]{12})"/i;

/** The ID in what the command printed. One character repeated is a placeholder, which two Macs could share. */
function hardwareIdIn(printed: string): string | null {
  const id = HARDWARE_ID.exec(printed)?.[1]?.toUpperCase();
  return id === undefined || /^(.)\1*$/.test(id.replaceAll("-", "")) ? null : id;
}

/**
 * The Mac's eight letters: the same for one hardware ID every time, and the ID can't be worked out from them. With no
 * ID they are random, so a record another start wrote is never taken for this one's. Letters only, since a scrub of
 * bank identifiers looks for digits. Changing how they are made makes every Mac a new one, once.
 */
export function macLetters(hardwareId: string | null): string {
  const bytes =
    hardwareId === null ? randomBytes(8) : createHash("sha256").update(`run lock of this Mac: ${hardwareId}`).digest();
  return [...bytes.subarray(0, 8)].map((byte) => String.fromCharCode(97 + (byte % 26))).join("");
}

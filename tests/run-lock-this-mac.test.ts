// Which Mac this is, for the run lock: eight letters worked out from the Mac's hardware ID. The IDs here are made up,
// and no test prints this Mac's own.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { scrubBankIds, scrubReportText } from "../src/shared/bank-ids";
import { macLetters, readHardwareId } from "../src/shared/run-lock/mac-id";
import { claim, judge } from "../src/shared/run-lock/record";

const ID_A = "0A1B2C3D-0A1B-2C3D-4E5F-0A1B2C3D4E5F";
const ID_B = "0A1B2C3D-0A1B-2C3D-4E5F-0A1B2C3D4E5E";

/** An ID of one character repeated, as a machine that was never given one has. */
const allOf = (character: string): string => ID_A.replace(/[^-]/g, character);

/** What ioreg prints, with the given line for the hardware ID. */
const printed = (line: string): string =>
  ["+-o Demo  <class IOPlatformExpertDevice>", "    {", '      "model" = <"Demo1,1">', `      ${line}`, "    }"].join(
    "\n",
  );
/** A command that prints the text, in place of ioreg. */
const prints = (text: string) => ({ file: "/bin/echo", args: [text] });

describe("the letters", () => {
  it("are eight small letters, the same for one Mac every time and others for another Mac", () => {
    expect(macLetters(ID_A)).toMatch(/^[a-z]{8}$/);
    expect(macLetters(ID_A)).toBe(macLetters(ID_A));
    expect(macLetters(ID_A)).not.toBe(macLetters(ID_B));
  });

  it("stay as they are from version to version: a run that crashed before an update is still this Mac's", () => {
    expect(macLetters(ID_A)).toBe("hhyajdak");
  });

  it("are random when the hardware ID can't be read, so they are never another start's", () => {
    const starts = Array.from({ length: 50 }, () => macLetters(null));
    for (const letters of starts) expect(letters).toMatch(/^[a-z]{8}$/);
    expect(new Set(starts).size).toBe(starts.length);
  });

  it("pass every bank-identifier scrub unchanged, with the Mac's name and a process number", () => {
    const process = `Demo-Mac.local#${macLetters(ID_A)}:4242`;
    expect(scrubBankIds(process)).toBe(process);
    expect(scrubReportText(process)).toBe(process);
  });
});

describe("reading the hardware ID", () => {
  it("finds it in what ioreg prints", () => {
    expect(readHardwareId(prints(printed(`"IOPlatformUUID" = "${ID_A}"`)))).toBe(ID_A);
  });

  it.each([
    ["nothing", ""],
    ["no such line", printed('"IOPlatformSerialNumber" = "DEMO"')],
    ["an empty ID", printed('"IOPlatformUUID" = ""')],
    ["something else in its place", printed('"IOPlatformUUID" = "not set"')],
    ["a placeholder many Macs could share", printed(`"IOPlatformUUID" = "${allOf("0")}"`)],
    ["another placeholder", printed(`"IOPlatformUUID" = "${allOf("F")}"`)],
  ])("gives null when the command prints %s", (_what, text) => {
    expect(readHardwareId(prints(text))).toBeNull();
  });

  it("gives null when the command isn't there or fails", () => {
    expect(readHardwareId({ file: "/no/such/command", args: [] })).toBeNull();
    expect(readHardwareId({ file: "/bin/ls", args: ["/no/such/folder"] })).toBeNull();
  });

  it("gives up on a command that hangs, so the launch goes on", () => {
    const began = Date.now();
    expect(readHardwareId({ file: "/bin/sleep", args: ["30"] }, 200)).toBeNull();
    expect(Date.now() - began).toBeLessThan(5_000);
  });
});

describe("realThisMac", () => {
  const read = vi.fn<() => string | null>();
  let name: string;

  beforeEach(() => {
    vi.resetModules();
    name = "Demo-Mac.local";
    read.mockReset();
    vi.doMock("node:os", async (importOriginal) => ({
      ...(await importOriginal<typeof import("node:os")>()),
      hostname: () => name,
    }));
    vi.doMock("../src/shared/run-lock/mac-id", async (importOriginal) => ({
      ...(await importOriginal<typeof import("../src/shared/run-lock/mac-id")>()),
      readHardwareId: read,
    }));
  });
  afterEach(() => {
    vi.doUnmock("node:os");
    vi.doUnmock("../src/shared/run-lock/mac-id");
    vi.resetModules();
  });

  /** This Mac as one start of the app, or one command-line run, sees it. */
  async function start() {
    vi.resetModules();
    return (await import("../src/shared/run-lock/real")).realThisMac;
  }
  /** A run's record, claimed by the process `pid` on that host. */
  const record = (host: string, pid: number) =>
    claim(
      { person: "Admin A", via: "app", what: "A demo run", host, pid },
      { now: NOW, offsetMinutes: 0, hex: "aaaaaa" },
    );
  const NOW = new Date("2026-11-14T15:30:00.000Z");
  const nobodyAlive = (): boolean => false;

  it("is the computer's name, # and the letters, and never the hardware ID", async () => {
    read.mockReturnValue(ID_A);
    const mac = (await start())();
    expect(mac.host).toBe(`Demo-Mac.local#${macLetters(ID_A)}`);
    expect(mac.pid).toBe(process.pid);
    expect(mac.processAlive(process.pid)).toBe(true);
    for (const part of ID_A.split("-")) expect(JSON.stringify(mac)).not.toContain(part);
  });

  it("knows its own crashed run on the next start, after its name changed too", async () => {
    read.mockReturnValue(ID_A);
    const before = (await start())();
    name = "Demo-Mac-2.router.example";
    const after = (await start())();
    expect(after.host).not.toBe(before.host);
    expect(judge(record(before.host, 4242), NOW, { runId: "me", host: after.host }, nobodyAlive).kind).toBe("dead");
  });

  it("with no hardware ID never takes another process's run for its own, on this start or the next", async () => {
    read.mockReturnValue(null);
    const first = (await start())();
    const next = (await start())();
    expect(judge(record(first.host, 4242), NOW, { runId: "me", host: next.host }, nobodyAlive).kind).toBe("held");
  });

  it("reads the hardware ID once a start, and stays the same Mac all through it", async () => {
    read.mockReturnValue(null);
    const realThisMac = await start();
    expect(realThisMac().host).toBe(realThisMac().host);
    expect(read).toHaveBeenCalledTimes(1);
  });

  it.runIf(process.platform === "darwin")("reads this Mac's own ID, the same twice", () => {
    // Compared as a yes or no, so a failure never prints the ID.
    const [once, twice] = [readHardwareId(), readHardwareId()];
    expect(once !== null && once === twice).toBe(true);
  });
});

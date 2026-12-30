// What every app step shares (app-seam.ts): the local app's server built from the run's fake ports, as the launcher
// builds it, and the launch link's cookie. No socket and no browser: requests are sent in-process.

import type { RunEvent } from "../../app/api";
import { type AppOptions, createApp } from "../../app/server/app";
import { memoryAssets } from "../../app/server/assets";
import { reportsInDrive } from "../../app/server/report-drive";
import type { Ports } from "../../shared/ports";
import type { Program } from "../../shared/program";
import { type FakePorts, fakePorts } from "../fakes/ports";
import { FakeReportFiles } from "../fakes/report-files";

/** A made-up port and token, fixed so two runs of a seed give the same report. Nothing listens on the port. */
const PORT = 4310;
export const TOKEN = "sandbox-launch-token";
export const HOST = `127.0.0.1:${PORT}`;
export const WORK_FOLDER = "/sandbox/local";

/** The app on the run's fake ports, with no screens, on the sandbox's Mac. */
export function sandboxApp(...on: Parameters<typeof sandboxOptions>): ReturnType<typeof createApp> {
  return createApp(sandboxOptions(...on));
}

/** What that app is built from. */
export function sandboxOptions(
  program: Program,
  ports: Ports,
  log: (line: string) => void,
  more: Pick<AppOptions, "reportFiles" | "runKinds" | "receiptsOnThisMac" | "signature"> = {},
): AppOptions {
  return {
    token: TOKEN,
    workFolder: WORK_FOLDER,
    reportFiles: new FakeReportFiles(),
    reportsInDrive,
    port: PORT,
    person: { name: "the admin" },
    program,
    ports: () => ports,
    production: false,
    screens: memoryAssets({}),
    log,
    thisMac: { host: "Sandbox-Mac#sandboxa", pid: 1, processAlive: () => false },
    ...more,
  };
}

/** The same sheets, files and folders, on fakes of their own: what a step does there, no later step or scene sees. */
export function copyOf(program: Program, from: FakePorts): FakePorts {
  const to = fakePorts(program, { now: from.now() });
  to.drive.copyFrom(from.drive);
  for (const [id, bytes] of from.drive.bytes) to.drive.bytes.set(id, bytes);
  for (const id of from.spreadsheets.ids()) to.sheet(id).tabs = structuredClone(from.sheet(id).tabs);
  return to;
}

/** A run's events, from its whole server-sent stream. */
export function readEvents(text: string): RunEvent[] {
  return text
    .split("\n\n")
    .map((block) => block.split("\n").find((line) => line.startsWith("data: ")))
    .filter((line) => line !== undefined)
    .map((line) => JSON.parse(line.slice("data: ".length)) as RunEvent);
}

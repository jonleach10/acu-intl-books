// The yearly logs beside a program's tool spreadsheet, for the app's reads.

import { toolSpreadsheetFor } from "../../shared/config";
import { LogStore } from "../../shared/log/store";
import type { DrivePorts, Ports } from "../../shared/ports";
import type { Program } from "../../shared/program";

export interface LogReader extends Pick<LogStore, "find"> {
  /**
   * Whether the drive the program names is the one the tool spreadsheet is on. Drive gives the Tool folder from any
   * drive, but lists only the named one's files, so on another drive every log looks missing. One read: the folder's
   * files, which hold the tool spreadsheet itself on the right drive.
   */
  onToolDrive(): Promise<boolean>;
}

/**
 * The program's logs, for one request's reads only: a log that isn't there is none, never made. It opens the drive once,
 * since each opening looks the drive up by its name. Null when the program names no tool spreadsheet.
 */
export function logReader(
  ports: Pick<Ports, "openDrive" | "openSheets">,
  program: Program,
  opts: { production: boolean },
): LogReader | null {
  const tool = toolSpreadsheetFor(program, opts);
  if (tool === null) return null;
  let opened: Promise<DrivePorts> | null = null;
  const drive = (): Promise<DrivePorts> => (opened ??= ports.openDrive());
  const store = new LogStore(
    {
      drive: {
        parentOf: async (id) => (await drive()).parentOf(id),
        findSpreadsheet: async (folder, name) => (await drive()).findSpreadsheet(folder, name),
        createSpreadsheet: () => Promise.reject(new Error("The app's reads make no log")),
      },
      openSpreadsheet: (id) => ports.openSheets({ id, isProduction: tool.isProduction, label: `the log ${id}` }),
    },
    tool.id,
  );
  return {
    find: (year) => store.find(year),
    onToolDrive: async () => {
      const files = await (await drive()).listFiles(await store.toolFolder());
      return files.some((f) => f.id === tool.id);
    },
  };
}

// Puts the generated demo data into the sandbox's in-memory fakes. Each loader gives the fake a copy, so a
// run never changes the generated data.

import { isAbsolute, relative, sep } from "node:path";
import type { ReplayFs } from "../../tools/amazon-receipts/replay-port";
import type { FakeGmail } from "../fakes/gmail";
import type { FakeSheets } from "../fakes/sheets";
import type { DemoGmail, StartingSheet } from "./types";

/**
 * The Amazon recording as a read-only file system at `dir`, for the real replay port: replayPort(dir,
 * memoryReplayFs(dir, files)). A document's path is `dir` joined with its file, so a merge port that reads
 * it must use this file system too. Like the real file system, it finds a path however it's written: relative
 * or absolute, with `./`, a trailing slash or a doubled one, since the port lists `dir` as given but reads
 * `join(dir, name)`.
 */
export function memoryReplayFs(dir: string, files: Readonly<Record<string, Uint8Array>>): ReplayFs {
  const inside = (path: string): string | null => {
    const rel = relative(dir, path);
    return rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel) ? null : rel;
  };
  return {
    readFile: async (path) => {
      const rel = inside(path);
      const bytes = rel === null ? undefined : files[rel];
      if (bytes === undefined)
        throw Object.assign(new Error(`ENOENT: no such file, open '${path}'`), { code: "ENOENT" });
      return bytes.slice();
    },
    readdir: async (path) => {
      const rel = inside(path);
      if (rel === null) return [];
      const prefix = rel === "" ? "" : `${rel}/`;
      const names = Object.keys(files)
        .filter((f) => f.startsWith(prefix))
        .map((f) => f.slice(prefix.length).split("/")[0]!);
      return [...new Set(names)];
    },
    writeFile: async (path) => {
      throw new Error(`The demo recording is read-only: ${path}`);
    },
    mkdir: async (path) => {
      throw new Error(`The demo recording is read-only: ${path}`);
    },
  };
}

/** Adds every message, with its attachments' bytes, unread in the Inbox, and lists them under the label. */
export function loadGmail(gmail: FakeGmail, demo: DemoGmail): void {
  for (const m of demo.messages) {
    if (gmail.messages.has(m.id)) throw new Error(`The fake Gmail already holds ${m.id}`);
    const attachments = Object.fromEntries(Object.entries(m.attachments).map(([id, bytes]) => [id, bytes.slice()]));
    gmail.messages.set(m.id, { payload: structuredClone(m.payload), attachments });
    gmail.inbox.add(m.id);
    gmail.unread.add(m.id);
  }
  gmail.labels.set(demo.label, [...(gmail.labels.get(demo.label) ?? []), ...demo.messages.map((m) => m.id)]);
}

/** Adds the starting sheet's tabs to an empty fake sheet, in order. */
export async function loadSheet(sheets: FakeSheets, sheet: StartingSheet): Promise<void> {
  if (sheets.tabs.length > 0) throw new Error("The starting sheet goes into an empty fake sheet");
  for (const tab of sheet.tabs) {
    await sheets.addTab(tab.title, structuredClone(tab.grid), {
      hidden: tab.hidden,
      validation: structuredClone(tab.validation),
    });
  }
}

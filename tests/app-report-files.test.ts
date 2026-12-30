// The problem reports' folder on this Mac (#505), on a real temporary folder: each file is there whole or not at all,
// for this user only, never written over, and never through a link. A full disk and a crash are made up through the few
// file calls it uses. Synthetic data only.

import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import * as nodeFs from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { diskReportFiles, NOT_OWNED, type ReportFs } from "../src/app/server/report-files";

const REPORT = "20261102-100000-aaaaaa.txt";
const ERROR = "20261102-100000-aaaaaa-error.txt";

let home: string;
let dir: string;
beforeEach(() => {
  home = realpathSync(mkdtempSync(join(tmpdir(), "report-files-")));
  dir = join(home, "logs", "problem-reports");
});
afterEach(() => rmSync(home, { recursive: true, force: true }));

const mode = (path: string): number => statSync(path).mode & 0o777;
const failed = (code: string): Error => Object.assign(new Error(`${code}: made up, '${home}'`), { code });
/** The real file calls, on a Mac where this one path is another user's. */
const someoneElses = (theirs: string): ReportFs => ({
  ...nodeFs,
  lstat: (async (path: string) => {
    const seen = await nodeFs.lstat(path);
    if (path === theirs) seen.uid += 1;
    return seen;
  }) as ReportFs["lstat"],
});

describe("saving a file", () => {
  it("makes the folder and keeps the text's own bytes, both for this user only, and leaves nothing else", async () => {
    const text = "Problem report v1\nIn your words:\n  Größe, €, 🙂\n";

    await diskReportFiles(dir).save(REPORT, text);

    expect(readFileSync(join(dir, REPORT)).equals(Buffer.from(text, "utf8"))).toBe(true);
    expect([mode(join(dir, REPORT)), mode(dir)]).toEqual([0o600, 0o700]);
    expect(readdirSync(dir)).toEqual([REPORT]);
  });

  it("is for this user only whatever the process's own rule for new files says", async () => {
    const before = process.umask(0);
    try {
      await diskReportFiles(dir).save(ERROR, "text");
    } finally {
      process.umask(before);
    }

    expect([mode(join(dir, ERROR)), mode(dir)]).toEqual([0o600, 0o700]);
  });

  it("keeps the same bytes once, saved twice and two at once", async () => {
    const files = diskReportFiles(dir);

    await files.save(REPORT, "same");
    await files.save(REPORT, "same");
    await Promise.all(Array.from({ length: 8 }, () => files.save(ERROR, "same too")));

    expect(readdirSync(dir).sort()).toEqual([ERROR, REPORT].sort());
    expect(readFileSync(join(dir, ERROR), "utf8")).toBe("same too");
  });

  it("never writes over a file with other bytes", async () => {
    const files = diskReportFiles(dir);
    await files.save(REPORT, "first");

    await expect(files.save(REPORT, "second")).rejects.toMatchObject({ code: "EEXIST" });

    expect(readFileSync(join(dir, REPORT), "utf8")).toBe("first");
    expect(readdirSync(dir)).toEqual([REPORT]);
  });

  it("never writes through a link in the file's place, even one to the same bytes", async () => {
    mkdirSync(dir, { recursive: true });
    const elsewhere = join(home, "elsewhere.txt");
    writeFileSync(elsewhere, "same");
    symlinkSync(elsewhere, join(dir, REPORT));

    await expect(diskReportFiles(dir).save(REPORT, "same")).rejects.toMatchObject({ code: "EEXIST" });

    expect(lstatSync(join(dir, REPORT)).isSymbolicLink()).toBe(true);
    expect(readFileSync(elsewhere, "utf8")).toBe("same");
  });

  it("refuses a folder that is a link, and writes nothing where it points", async () => {
    const elsewhere = join(home, "elsewhere");
    mkdirSync(elsewhere);
    mkdirSync(join(home, "logs"));
    symlinkSync(elsewhere, dir);

    await expect(diskReportFiles(dir).save(REPORT, "text")).rejects.toMatchObject({ code: "ENOTDIR" });

    expect(readdirSync(elsewhere)).toEqual([]);
  });

  it("refuses a folder whose own folder is a link, makes nothing where it points, and lists nothing through it", async () => {
    const elsewhere = join(home, "elsewhere");
    mkdirSync(elsewhere);
    symlinkSync(elsewhere, join(home, "logs"));

    await expect(diskReportFiles(dir).save(REPORT, "text")).rejects.toMatchObject({ code: "ENOTDIR" });
    expect(readdirSync(elsewhere)).toEqual([]);

    mkdirSync(join(elsewhere, "problem-reports"));
    writeFileSync(join(elsewhere, "problem-reports", REPORT), "text");
    await expect(diskReportFiles(dir).names()).rejects.toMatchObject({ code: "ENOTDIR" });
  });

  it("makes a folder others can use this user's alone, and leaves the one it is in as it is", async () => {
    mkdirSync(dir, { recursive: true });
    chmodSync(dir, 0o777);
    chmodSync(join(home, "logs"), 0o755);

    await diskReportFiles(dir).save(REPORT, "text");

    expect([mode(dir), mode(join(home, "logs"))]).toEqual([0o700, 0o755]);
  });

  it("makes a file that is there with the same bytes this user's alone before it counts as kept", async () => {
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, ERROR), "same");
    chmodSync(join(dir, ERROR), 0o644);

    await diskReportFiles(dir).save(ERROR, "same");

    expect(mode(join(dir, ERROR))).toBe(0o600);
  });

  it("refuses a folder that belongs to someone else: writes nothing, changes nothing and lists nothing", async () => {
    mkdirSync(dir, { recursive: true });
    chmodSync(dir, 0o777);
    writeFileSync(join(dir, REPORT), "text");
    const files = diskReportFiles(dir, someoneElses(dir));

    await expect(files.save(ERROR, "text")).rejects.toMatchObject({ code: NOT_OWNED });
    await expect(files.names()).rejects.toMatchObject({ code: NOT_OWNED });

    expect([readdirSync(dir), mode(dir)]).toEqual([[REPORT], 0o777]);
  });

  it("doesn't count someone else's file with the same bytes as kept", async () => {
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, ERROR), "same");
    const files = diskReportFiles(dir, someoneElses(join(dir, ERROR)));

    await expect(files.save(ERROR, "same")).rejects.toMatchObject({ code: "EEXIST" });
  });

  it("refuses a broken link and a file in the folder's place", async () => {
    mkdirSync(join(home, "logs"));
    symlinkSync(join(home, "missing"), dir);
    await expect(diskReportFiles(dir).save(REPORT, "text")).rejects.toThrow();
    expect(existsSync(join(home, "missing"))).toBe(false);

    rmSync(dir);
    writeFileSync(dir, "a file");
    await expect(diskReportFiles(dir).save(REPORT, "text")).rejects.toThrow();
    expect(readFileSync(dir, "utf8")).toBe("a file");
  });

  it("refuses when the folder can't be made", async () => {
    mkdirSync(join(home, "logs"), { mode: 0o500 });
    try {
      await expect(diskReportFiles(dir).save(REPORT, "text")).rejects.toMatchObject({ code: "EACCES" });
    } finally {
      chmodSync(join(home, "logs"), 0o700);
    }
  });

  it.each(["../out.txt", "a/b.txt", ".hidden", "notes.txt", "", `${REPORT}\n`])(
    "takes no name but a report's: %j",
    async (name) => {
      await expect(diskReportFiles(dir).save(name, "text")).rejects.toThrow();
      expect(existsSync(dir)).toBe(false);
    },
  );
});

describe("a disk that fails", () => {
  it("leaves nothing behind when it is full part of the way", async () => {
    const full: ReportFs = {
      ...nodeFs,
      open: async (...args: Parameters<typeof nodeFs.open>) => {
        const file = await nodeFs.open(...args);
        file.sync = () => Promise.reject(failed("ENOSPC"));
        return file;
      },
    };

    await expect(diskReportFiles(dir, full).save(REPORT, "text")).rejects.toMatchObject({ code: "ENOSPC" });

    expect(readdirSync(dir)).toEqual([]);
  });

  it("has no file under the report's name until the whole of it is on the disk", async () => {
    const seen: string[][] = [];
    const watched: ReportFs = {
      ...nodeFs,
      link: async (from, to) => {
        seen.push(readdirSync(dir));
        expect(readFileSync(from, "utf8")).toBe("whole text");
        expect(mode(String(from))).toBe(0o600);
        await nodeFs.link(from, to);
      },
    };

    await diskReportFiles(dir, watched).save(REPORT, "whole text");

    expect(seen).toHaveLength(1);
    expect(seen[0]).not.toContain(REPORT);
  });

  it("lists no half-written file a crash left, and saves the report again beside it", async () => {
    const crash: ReportFs = {
      ...nodeFs,
      link: () => Promise.reject(failed("EIO")),
      rm: () => Promise.reject(failed("EIO")),
    };
    await expect(diskReportFiles(dir, crash).save(REPORT, "text")).rejects.toMatchObject({ code: "EIO" });
    expect(readdirSync(dir)).toHaveLength(1);

    const files = diskReportFiles(dir);
    expect(await files.names()).toEqual([]);
    await files.save(REPORT, "text");
    expect(await files.names()).toEqual([REPORT]);
  });
});

describe("reading a file back, for Send Again", () => {
  it("gives the text as it was saved, and null for one that isn't there, or no folder", async () => {
    const files = diskReportFiles(dir);
    expect(await files.read(REPORT)).toBeNull();
    await files.save(REPORT, "Größe, €, 🙂\n");

    expect(await files.read(REPORT)).toBe("Größe, €, 🙂\n");
    expect(await files.read(ERROR)).toBeNull();
  });

  it("never reads through a link, in the file's place or the folder's, nor another user's file", async () => {
    const elsewhere = join(home, "elsewhere");
    mkdirSync(elsewhere);
    writeFileSync(join(elsewhere, REPORT), "someone's own notes");
    mkdirSync(dir, { recursive: true });
    symlinkSync(join(elsewhere, REPORT), join(dir, REPORT));
    writeFileSync(join(dir, ERROR), "text");

    await expect(diskReportFiles(dir).read(REPORT)).rejects.toMatchObject({ code: NOT_OWNED });
    const theirs = diskReportFiles(dir, someoneElses(join(dir, ERROR)));
    await expect(theirs.read(ERROR)).rejects.toMatchObject({ code: NOT_OWNED });

    rmSync(dir, { recursive: true });
    symlinkSync(elsewhere, dir);
    await expect(diskReportFiles(dir).read(REPORT)).rejects.toMatchObject({ code: "ENOTDIR" });
  });

  it("takes no name but a report's", async () => {
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(home, "logs", "out.txt"), "text");
    await expect(diskReportFiles(dir).read("../out.txt")).rejects.toMatchObject({ code: "EINVAL" });
  });
});

describe("the names in the folder", () => {
  it("are none before the first report, and asking makes no folder", async () => {
    expect(await diskReportFiles(dir).names()).toEqual([]);
    expect(existsSync(join(home, "logs"))).toBe(false);
  });

  it("are the reports' and error files' alone, among files that aren't the app's", async () => {
    const files = diskReportFiles(dir);
    await files.save(REPORT, "text");
    await files.save(ERROR, "text");
    for (const name of [".DS_Store", "Erika Example.txt", "20261102-100000-aaaaaa.txt.bak", "20261102.txt"])
      writeFileSync(join(dir, name), "someone else's");
    mkdirSync(join(dir, "20261102-100000-bbbbbb.txt"));
    symlinkSync(join(dir, REPORT), join(dir, "20261102-100000-cccccc.txt"));

    expect((await files.names()).sort()).toEqual([ERROR, REPORT].sort());
  });

  it("are read without changing a folder others can use: only a save does", async () => {
    mkdirSync(dir, { recursive: true });
    chmodSync(dir, 0o755);
    writeFileSync(join(dir, REPORT), "text");

    expect(await diskReportFiles(dir).names()).toEqual([REPORT]);
    expect(mode(dir)).toBe(0o755);
  });

  it("aren't read through a link in the folder's place", async () => {
    const elsewhere = join(home, "elsewhere");
    mkdirSync(elsewhere);
    writeFileSync(join(elsewhere, REPORT), "text");
    mkdirSync(join(home, "logs"));
    symlinkSync(elsewhere, dir);

    await expect(diskReportFiles(dir).names()).rejects.toMatchObject({ code: "ENOTDIR" });
  });
});

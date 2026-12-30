// Starts sips, the picture tool every Mac has, on one picture: it opens JPEG, PNG, HEIC and more, and tells a picture by its
// content, whatever it is called. The program gets a file's path and nothing of the app's environment. It can't read from
// memory, so the picture lies in a folder of its own, closed to other users, for as long as the program works on it.
// The sandbox can't reach this module: it starts a program.

import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { PicturePort, PictureSize } from "./picture";

/** By its full path, so nothing else on the PATH answers for it. */
const SIPS = "/usr/bin/sips";
/** A photo of 48 megapixels takes about a second. */
const LIMIT_MS = 60_000;

export interface MacPicturesOptions {
  platform?: NodeJS.Platform;
  /** Where a picture lies while the program works on it. */
  tempDir?: string;
}

/** The real port. What the program can't do is null: its own words could name the file. */
export function macPictures({ platform = process.platform, tempDir = tmpdir() }: MacPicturesOptions = {}): PicturePort {
  const sips = (...args: string[]): Promise<string | null> =>
    new Promise((done) => {
      execFile(SIPS, args, { encoding: "utf8", env: {}, timeout: LIMIT_MS, killSignal: "SIGKILL" }, (error, printed) =>
        done(error === null ? printed : null),
      );
    });
  const sizeAt = async (path: string): Promise<PictureSize | null> => {
    const printed = (await sips("-g", "pixelWidth", "-g", "pixelHeight", path)) ?? "";
    const side = (name: string): number => Number(new RegExp(`${name}: (\\d+)`).exec(printed)?.[1] ?? 0);
    const [width, height] = [side("pixelWidth"), side("pixelHeight")];
    return width > 0 && height > 0 ? { width, height } : null;
  };
  const onDisk = async <T>(picture: Uint8Array, work: (path: string, dir: string) => Promise<T>): Promise<T | null> => {
    if (platform !== "darwin" || picture.length === 0) return null;
    const dir = await mkdtemp(join(tempDir, "picture-"));
    try {
      const path = join(dir, "in");
      await writeFile(path, picture, { mode: 0o600 });
      return await work(path, dir);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  };

  return {
    size: (picture) => onDisk(picture, sizeAt),
    jpeg: (picture, longSide) =>
      onDisk(picture, async (path, dir) => {
        const size = await sizeAt(path);
        if (size === null) return null;
        // -Z makes a small picture larger too.
        const long = Math.min(longSide, Math.max(size.width, size.height));
        const out = join(dir, "out.jpg");
        if ((await sips("-Z", String(long), "-s", "format", "jpeg", path, "--out", out)) === null) return null;
        // It can end well with nothing made.
        const jpeg = await readFile(out).catch(() => null);
        return jpeg === null || jpeg.length === 0 ? null : jpeg;
      }),
  };
}

// An in-memory local disk: what the tools' readFile, writeFile and makeDir ports, and the fakes that read a
// local file (an upload) or write one (a download), share in the sandbox. Nothing reaches the real disk.

export class MemoryDisk {
  /** Each file's bytes by path. */
  readonly files = new Map<string, Uint8Array>();
  /** The folders made, by path. A write needs none: paths are only keys. */
  readonly dirs = new Set<string>();

  /** A copy of the file's bytes; a path it doesn't hold fails as a missing file does. */
  readFile = async (path: string): Promise<Uint8Array> => {
    const bytes = this.files.get(path);
    if (bytes === undefined) throw Object.assign(new Error(`ENOENT: no such file, open '${path}'`), { code: "ENOENT" });
    return bytes.slice();
  };

  writeFile = async (path: string, bytes: Uint8Array): Promise<void> => {
    this.writeFileSync(path, bytes);
  };

  /** For a port that writes synchronously, as pull-email's does. */
  writeFileSync = (path: string, bytes: Uint8Array): void => {
    this.files.set(path, Uint8Array.from(bytes));
  };

  makeDir = (path: string): void => {
    this.dirs.add(path);
  };
}

// The built screens the server sends: Vite's output, read from its folder at launch, or held in memory for
// the tests and the sandbox.

import { readFile } from "node:fs/promises";
import { extname, join, resolve, sep } from "node:path";

export interface Asset {
  body: Uint8Array<ArrayBuffer>;
  /** The Content-Type header. */
  type: string;
}

/** The built screens by path relative to the build folder, such as "index.html" or "assets/index-abc.js". */
export interface AssetStore {
  get(path: string): Promise<Asset | null>;
}

const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
  ".json": "application/json",
};

function typeOf(path: string): string {
  return TYPES[extname(path).toLowerCase()] ?? "application/octet-stream";
}

/** Screens held in memory, for the tests and the sandbox. */
export function memoryAssets(files: Record<string, string | Uint8Array<ArrayBuffer>>): AssetStore {
  return {
    get: async (path) => {
      const body = files[path];
      if (body === undefined) return null;
      return { body: typeof body === "string" ? new TextEncoder().encode(body) : body, type: typeOf(path) };
    },
  };
}

/** The screens Vite built into `root`. A path that leads outside it, or to no file, is null. */
export function diskAssets(root: string): AssetStore {
  const base = resolve(root);
  return {
    get: async (path) => {
      const file = resolve(join(base, path));
      if (!file.startsWith(`${base}${sep}`)) return null;
      try {
        return { body: await readFile(file), type: typeOf(file) };
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code === "ENOENT" || (err as NodeJS.ErrnoException).code === "EISDIR")
          return null;
        throw err;
      }
    },
  };
}

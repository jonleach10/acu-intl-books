// Where Amazon's part of a run works on this Mac: the browser profile it opens and the folder it saves documents in come
// in as values, and the app gives its own. No browser opens and the live port is never built: Playwright and the port are
// made up here, so a folder is seen on its way in. Synthetic values only.

import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { BrowserContext } from "playwright";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PATHS, REPO_ROOT } from "../src/shared/config";
import { realPorts } from "../src/shared/real-ports";
import { downloadDocument } from "../src/tools/amazon-receipts/amazon/orders";
import { openAmazon } from "../src/tools/amazon-receipts/amazon/session";
import "./helpers/google-loaded";
import { TEST_PROGRAM } from "./helpers/program";

const seen = vi.hoisted(() => ({ profiles: [] as unknown[], ports: [] as unknown[] }));

vi.mock("playwright", () => ({
  chromium: {
    launchPersistentContext: async (dir: unknown) => {
      seen.profiles.push(dir);
      return { pages: () => ["a made-up page"] };
    },
  },
}));
vi.mock("../src/tools/amazon-receipts/amazon-port", () => ({
  createAmazonPort: (...folders: unknown[]) => {
    seen.ports.push(folders);
    return { port: {}, close: async () => {} };
  },
}));

afterEach(() => {
  for (const list of [seen.profiles, seen.ports]) list.length = 0;
});

/** PATHS' own two folders, written out. Ports that are given none take these. */
const DEFAULTS = { profileDir: join(REPO_ROOT, ".profiles/amazon"), downloads: join(REPO_ROOT, "downloads") };

describe("the real ports", () => {
  it("take PATHS' own two folders when they are given none", async () => {
    await realPorts(TEST_PROGRAM).openAmazon();
    expect(seen.ports).toEqual([[DEFAULTS]]);
  });

  it("open Amazon on the profile and the folder the app gives, never those", async () => {
    const ports = realPorts(TEST_PROGRAM, undefined, {
      appAmazonProfile: "/demo/data/amazon",
      downloads: "/demo/cache",
    });
    await ports.openAmazon();
    expect(seen.ports).toEqual([[{ profileDir: "/demo/data/amazon", downloads: "/demo/cache" }]]);
  });
});

describe("the live Amazon port's modules", () => {
  it("open the profile they are given", async () => {
    await openAmazon("/demo/data/amazon");
    expect(seen.profiles).toEqual(["/demo/data/amazon"]);
  });

  it("save a document in its order's folder, inside the folder they are given and nowhere else", async () => {
    const folder = mkdtempSync(join(tmpdir(), "amazon-folders-"));
    try {
      const browser = {
        request: { get: async () => ({ ok: () => true, body: async () => Buffer.from("%PDF- made up") }) },
      } as unknown as BrowserContext;
      const link = { orderId: "302-0000000-0000001", kind: "invoice", url: "https://www.example.org/x" } as const;

      const doc = await downloadDocument(browser, link, join(folder, "not there yet"));

      expect(doc.path).toBe(join(folder, "not there yet", link.orderId, `invoice-${doc.id}.pdf`));
      expect(readFileSync(doc.path, "utf8")).toBe("%PDF- made up");
      expect(readdirSync(folder, { recursive: true })).toHaveLength(3);
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  });

  // The port itself runs in no test, so its source is held to handing on what it was given.
  it("name no folder of their own: the port hands on the two it was given", () => {
    const dir = "src/tools/amazon-receipts";
    for (const file of ["run.ts", "amazon-port.ts", "amazon/orders.ts", "amazon/session.ts"]) {
      expect(read(`${dir}/${file}`), file).not.toMatch(/PATHS|REPO_ROOT|shared\/config|import\.meta|process\.cwd/);
    }
    const port = read(`${dir}/amazon-port.ts`);
    expect([...port.matchAll(/await openAmazon\((.*?)\)/g)].map((m) => m[1])).toEqual(["folders.profileDir"]);
    expect([...port.matchAll(/await downloadDocument\((.*?)\)/g)].map((m) => m[1])).toEqual([
      "context, link, folders.downloads",
    ]);
  });

  it("are given PATHS' own two folders today", () => {
    expect({ profileDir: PATHS.amazonProfile, downloads: PATHS.downloads }).toEqual(DEFAULTS);
  });
});

/** A source file without its comments, so a comment that names a folder doesn't count. */
function read(path: string): string {
  return readFileSync(join(REPO_ROOT, path), "utf8")
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/(^|[^:])\/\/.*$/gm, "$1");
}

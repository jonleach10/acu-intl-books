// The Mac's text reader, everywhere but the reader itself: how its answer becomes a receipt's text, and what the
// program that gives it is started with. A stand-in in tests/fixtures/mac-text takes the program's place, so this runs
// on CI's Linux. tests/mac-text-real.test.ts reads made-up receipts with the real one, on a Mac.

import { execFile } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { checkArchive } from "../scripts/release/check";
import { FakeMacText } from "../src/sandbox/fakes/mac-text";
import { MAC_TEXT_REASONS, macTextFrom } from "../src/shared/reading/mac-text";
import { macText, type MacTextOptions } from "../src/shared/reading/mac-text-program";
import { fileEdges } from "./helpers/source-imports";

// The real one, watched.
vi.mock("node:child_process", async (load) => {
  const real = await load<typeof import("node:child_process")>();
  return { ...real, execFile: vi.fn(real.execFile) };
});

type Corner = [number, number];
type Piece = { text: string; corners: Corner[] };

/** A piece of text 20 pixels tall on a page turned by `tilt` degrees about its bottom left corner. */
function piece(text: string, x: number, y: number, width: number, tilt = 0): Piece {
  const angle = (tilt * Math.PI) / 180;
  const at = (px: number, py: number): Corner => [
    px * Math.cos(angle) - py * Math.sin(angle),
    px * Math.sin(angle) + py * Math.cos(angle),
  ];
  return { text, corners: [at(x, y + 20), at(x + width, y + 20), at(x, y)] };
}

const printed = (...pages: Piece[][]): string =>
  JSON.stringify({ pages: pages.map((lines) => ({ width: 800, height: 1200, lines })) });

const receipt = (tilt: number): Piece[] => [
  piece("14,70 €", 500, 800, 110, tilt),
  piece("Tee", 40, 850, 60, tilt),
  piece("SUMME", 40, 800, 90, tilt),
  piece("3,50 €", 510, 850, 100, tilt),
  piece("Bäckerei Süßes Beispiel", 40, 900, 400, tilt),
];

describe("a page's text", () => {
  it.each([0, 5, -5, 12])(
    "has a word and its amount on one line, top to bottom, on a page tilted by %d degrees",
    (tilt) => {
      expect(macTextFrom(printed(receipt(tilt)))).toEqual({
        ok: true,
        pages: ["Bäckerei Süßes Beispiel\nTee 3,50 €\nSUMME 14,70 €"],
      });
    },
  );

  it("comes page by page, and a page with none keeps its place", () => {
    expect(macTextFrom(printed([piece("Eins", 0, 0, 50)], [], [piece("Drei", 0, 0, 50)]))).toEqual({
      ok: true,
      pages: ["Eins", "", "Drei"],
    });
  });

  it.each([
    ["no-text", printed([], [])],
    ["locked", '{"problem":"locked"}'],
    ["broken", '{"problem":"broken"}'],
    ["failed", "not JSON"],
    ["failed", "null"],
    ["failed", "{}"],
  ])("is unread, %s, when the reader prints %j", (why, answer) => {
    expect(macTextFrom(answer)).toEqual({ ok: false, why });
  });
});

describe("the program", () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "mac-text-"));
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    rmSync(dir, { recursive: true, force: true });
  });

  const port = (options: Partial<MacTextOptions> = {}) =>
    macText({
      codeRoot: join(import.meta.dirname, "fixtures", "mac-text"),
      platform: "darwin",
      program: { file: process.execPath, args: [] },
      ...options,
    });
  const starts = (name: string): number => readFileSync(join(dir, `${name}.starts`), "utf8").length;

  it("is given the file's whole path and nothing else: no address, no token, no environment", async () => {
    vi.stubEnv("GOOGLE_TOKEN", "canary-token");
    vi.stubEnv("HTTPS_PROXY", "http://127.0.0.1:9");
    const path = join(dir, "told.pdf");

    const result = await port().read(relative(process.cwd(), path));

    const told = JSON.parse(result.ok ? result.pages[0]! : "null") as { given: string[]; env: Record<string, string> };
    expect(told.given).toEqual([path]);
    // macOS itself adds this one to every program.
    expect(Object.keys(told.env).filter((name) => name !== "__CF_USER_TEXT_ENCODING")).toEqual([]);
  });

  /** Hangs until it has been started `times` times, then finds a page with no text. A shell is up well inside a limit. */
  const hanging = (times: number) => ({
    program: {
      file: "/bin/sh",
      // $0 is the reader's script, $1 the file.
      args: [
        "-c",
        // Deaf to a polite stop, so only a kill ends it. A locked.pdf is answered at once.
        `trap '' TERM
        printf x >>"$1.starts"
        case "$1" in *locked.pdf) echo '{"problem":"locked"}'; exit ;; esac
        read -r starts <"$1.starts"
        [ "\${#starts}" -ge ${times} ] || exec /bin/sleep 60
        echo '{"pages":[{"lines":[]}]}'`,
      ],
    },
    limitMs: 1000,
  });

  it("is stopped at the limit; the port's first receipt gets a second go, and later ones don't", async () => {
    const reader = port(hanging(99));

    expect(await reader.read(join(dir, "a.pdf"))).toEqual({ ok: false, why: "timed-out" });
    expect(starts("a.pdf")).toBe(2);
    expect(await reader.read(join(dir, "b.pdf"))).toEqual({ ok: false, why: "timed-out" });
    expect(starts("b.pdf")).toBe(1);
  }, 20_000);

  it("answers on the second go, once macOS has prepared its reader", async () => {
    expect(await port(hanging(2)).read(join(dir, "a.pdf"))).toEqual({ ok: false, why: "no-text" });
    expect(starts("a.pdf")).toBe(2);
  }, 20_000);

  it("is the system's osascript, by its full path, with a minute before it's stopped", async () => {
    await port({ program: undefined }).read(join(dir, "told.pdf"));

    expect(vi.mocked(execFile).mock.lastCall?.slice(0, 3)).toEqual([
      "/usr/bin/osascript",
      expect.arrayContaining(["-l", "JavaScript"]),
      expect.objectContaining({ timeout: 60_000 }),
    ]);
  });

  it("keeps the second go when the first receipt was turned away before the reader read anything", async () => {
    const reader = port(hanging(99));

    expect(await reader.read(join(dir, "locked.pdf"))).toEqual({ ok: false, why: "locked" });
    expect(await reader.read(join(dir, "a.pdf"))).toEqual({ ok: false, why: "timed-out" });
    expect(starts("a.pdf")).toBe(2);
  }, 20_000);

  it("never throws, not even at a path no program can be given", async () => {
    expect(await port().read(join(dir, "a\0b.pdf"))).toEqual({ ok: false, why: "failed" });
  });

  it.each(["crashes.pdf", "not-json.pdf", "too-much.pdf"])(
    "leaves the receipt unread, with nothing of what it printed, when it %s",
    async (name) => {
      expect(await port().read(join(dir, name))).toEqual({ ok: false, why: "failed" });
      expect(starts(name)).toBe(1);
    },
  );

  describe("asked for a page's picture", () => {
    const shell = (script: string) => ({ program: { file: "/bin/sh", args: ["-c", script] } });

    it("is given the page's number too, and gives the picture's bytes", async () => {
      // $1 is the file, $2 the page.
      const drawing = shell(
        `printf '{"png":"%s"}' "$(printf '%s, page %s' "$1" "$2" | /usr/bin/base64 | tr -d '\\n')"`,
      );
      const png = await port(drawing).draw("/a.pdf", 3);
      expect(Buffer.from(png!).toString()).toBe("/a.pdf, page 3");
    });

    it("is stopped at the limit, once and for all", async () => {
      const started = performance.now();
      expect(await port({ ...hanging(99), limitMs: 500 }).draw(join(dir, "a.pdf"), 1)).toBeNull();
      expect(starts("a.pdf")).toBe(1);
      expect(performance.now() - started).toBeLessThan(20_000);
    }, 30_000);

    it.each(["crashes.pdf", "not-json.pdf", "too-much.pdf", "a\0b.pdf"])("gives none for %j", async (name) => {
      expect(await port().draw(join(dir, name), 1)).toBeNull();
    });

    it("gives none when the reader drew none, or on another system than macOS", async () => {
      for (const printed of ["{}", '{"png":""}', '{"png":7}', "null"])
        expect(await port(shell(`printf '%s' '${printed}'`)).draw("/a.pdf", 1)).toBeNull();
      expect(await port({ platform: "linux" }).draw(join(dir, "told.pdf"), 1)).toBeNull();
      expect(() => starts("told.pdf")).toThrow(/ENOENT/);
    });
  });

  it("leaves the receipt unread when it isn't there to start", async () => {
    const program = { file: join(dir, "no-such-program"), args: [] };
    expect(await port({ program }).read(join(dir, "told.pdf"))).toEqual({ ok: false, why: "failed" });
  });

  it("isn't started on another system than macOS", async () => {
    expect(await port({ platform: "linux" }).read(join(dir, "told.pdf"))).toEqual({ ok: false, why: "not-a-mac" });
    expect(() => starts("told.pdf")).toThrow(/ENOENT/);
  });
});

describe("the module that starts it", () => {
  it("is reached only by the app's start, for a receipt's page", () => {
    const { edges } = fileEdges();
    expect(edges.filter((e) => e.to === "src/shared/reading/mac-text-program.ts").map((e) => e.from)).toEqual([
      "src/app/server/start.ts",
    ]);
    // The walk sees the folder: the fake's import of the port is there.
    expect(edges.some((e) => e.from === "src/sandbox/fakes/mac-text.ts")).toBe(true);
  });

  it("has its script in launcher/, where the release's checks take it", () => {
    const path = "launcher/read-text.js";
    const read = () => readFileSync(join(import.meta.dirname, "..", path));
    expect(checkArchive([{ path, read }], { publish: false }).filter((f) => f.path === path)).toEqual([]);
  });
});

describe("the fake", () => {
  it("answers what it was told, and that a file it doesn't know has no text", async () => {
    const fake = new FakeMacText({ "/a.pdf": { ok: true, pages: ["Tee 3,50 €"] } });
    expect(await fake.read("/a.pdf")).toEqual({ ok: true, pages: ["Tee 3,50 €"] });
    expect(await fake.read("/b.pdf")).toEqual({ ok: false, why: "no-text" });
    expect(fake.asked).toEqual(["/a.pdf", "/b.pdf"]);
  });
});

it("gives every reason in a sentence", () => {
  for (const words of Object.values(MAC_TEXT_REASONS)) expect(words).toMatch(/^[A-Z].*\.$/);
});

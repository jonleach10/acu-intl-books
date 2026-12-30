// A split with marks: stopped anywhere, the next one carries on, so every page is in the inbox once and the batch is
// marked only after its last page. Through the real write path on the fakes, the log's own calls to Google included.
// The keys are the tests' own; synthetic data only.

import { createHash } from "node:crypto";
import { PDFDocument } from "pdf-lib";
import { describe, expect, it } from "vitest";
import type { DriveFile } from "../src/shared/google/drive";
import { WITHDRAWN } from "../src/shared/undo/handlers";
import { batchPagesName, newBatches } from "../src/tools/receipts-inbox/batches";
import { runSplit, type SplitMarks } from "../src/tools/receipts-inbox/split";
import { DEMO_MARKS } from "./helpers/split-marks";
import { type Gate, INBOX_PATH, pdfOf, SplitWorld, YEAR } from "./helpers/split-world";

const MONTH_PATH = [YEAR, "(11) November 2026 Receipts"];
const DUPLICATES_PATH = [YEAR, "Duplicates"];

const LATE_PATH = [YEAR, "A folder nobody made"];

const MARKS: SplitMarks = { ...DEMO_MARKS, otherFolders: [MONTH_PATH, DUPLICATES_PATH, LATE_PATH] };

const ID = "1AbCdEfGhIjK";
const PAGES_AS = batchPagesName("Scan 1.pdf", ID);
const NAMES = [1, 2, 3, 4].map((n) => `Scan 1 1AbCdEfG-${n}.pdf`);
const OPTS = { name: "Scan 1.pdf", fileId: ID, pagesAs: PAGES_AS, marks: MARKS };

/** A drive with one batch of four pages, 101 to 104 wide. */
async function fourPages(): Promise<SplitWorld> {
  const world = await SplitWorld.make();
  await world.batch("Scan 1.pdf", 4, { id: ID });
  world.fakes.drive.addPath(MONTH_PATH);
  world.fakes.drive.addPath(DUPLICATES_PATH);
  await world.makeLog();
  return world;
}

const inboxFiles = (world: SplitWorld): DriveFile[] =>
  world.fakes.drive.files.filter((f) => f.parents?.[0] === world.inbox);
const batchOf = (world: SplitWorld): DriveFile => world.fakes.drive.files.find((f) => f.id === ID)!;
/** How many pages the batch's mark says it was split into. */
const markOf = (world: SplitWorld): string | undefined =>
  world.fakes.drive.files.find((f) => f.id === ID)?.properties?.["demo.pages"];
const widthsOf = async (world: SplitWorld, files: DriveFile[]): Promise<number[]> =>
  (await Promise.all(files.map((f) => world.width(f.id)))).sort();
/** The width of every file in the inbox, in order: the pages by what is in them, not by name or mark. */
const widths = (world: SplitWorld): Promise<number[]> => widthsOf(world, inboxFiles(world));
/** The same for every page there is, whatever folder it is in. */
const allWidths = (world: SplitWorld): Promise<number[]> =>
  widthsOf(
    world,
    world.fakes.drive.files.filter((f) => f.properties?.["demo.page"] !== undefined),
  );

/** Files every page in the inbox, as `file` does: to a folder, under a name of its own. */
async function fileAll(world: SplitWorld, path: string[] = MONTH_PATH): Promise<void> {
  const to = world.fakes.drive.addPath(path);
  for (const f of inboxFiles(world))
    await world.fakes.drive.moveFile(f.id, { from: world.inbox, to, name: `Demo Shop ${f.id}.pdf` });
}
/** Moves every page in the inbox to another folder, as a person does: the names stay. */
async function moveAll(world: SplitWorld, path: string[]): Promise<void> {
  const to = world.fakes.drive.addPath(path);
  for (const f of inboxFiles(world)) await world.fakes.drive.moveFile(f.id, { from: world.inbox, to, name: f.name });
}
/** Drive's own "replace": the file keeps its ID and its properties, and gets new content, 501 wide and up. */
async function replace(world: SplitWorld, pages: number): Promise<void> {
  const bytes = await pdfOf(pages, 500);
  world.fakes.drive.bytes.set(ID, bytes);
  batchOf(world).md5Checksum = createHash("md5").update(bytes).digest("hex");
}
/** Whether the batch counts as new, as the next run would see it. */
const isNew = (world: SplitWorld): boolean => newBatches([batchOf(world)], MARKS).length === 1;

/** Fails the call with this number: before Google does it, or after, as an answer that got lost does. */
const failAt =
  (at: number, when: "before" | "after"): Gate =>
  async (_call, n, done) => {
    if (n !== at) return done();
    if (when === "after") await done();
    throw new Error("Stopped");
  };
/** Stops a split at its `count`th upload, with that page not uploaded. */
const stopAtUpload = (count: number, when: "before" | "after" = "before"): Gate => {
  let uploads = 0;
  return async (call, _n, done) => {
    if (call !== "drive.upload" || ++uploads !== count) return done();
    if (when === "after") await done();
    throw new Error("Stopped");
  };
};

describe("a split with marks, start to end", () => {
  it("uploads each page with its mark, then marks the batch, each in a Change of its own", async () => {
    const world = await fourPages();

    const run = await world.split(OPTS);

    expect(run.error).toBeUndefined();
    expect(run.result!.pages.map((p) => [p.page, p.name, p.uploaded])).toEqual(NAMES.map((n, i) => [i + 1, n, true]));
    expect(run.result!.alreadyThere).toBe(0);
    const md5 = batchOf(world).md5Checksum!;
    expect(inboxFiles(world).map((f) => [f.name, f.properties])).toEqual(
      NAMES.map((n, i) => [n, { "demo.batch": ID, "demo.md5": md5, "demo.page": String(i + 1) }]),
    );
    expect(batchOf(world).properties).toEqual({ "demo.split": md5, "demo.pages": "4" });
    expect(isNew(world)).toBe(false);
    const rows = (await world.logRows()).slice(2).map((r) => [r.Kind, r.Column, r.Change!.split("-").at(-1), r.Why]);
    expect(rows).toEqual([
      ...[1, 2, 3, 4].flatMap((n) => [
        ["file uploaded", "", String(n), `Page ${n} of Scan 1.pdf`],
        ["file properties", "demo.batch", String(n), `Page ${n} of Scan 1.pdf`],
        ["file properties", "demo.md5", String(n), `Page ${n} of Scan 1.pdf`],
        ["file properties", "demo.page", String(n), `Page ${n} of Scan 1.pdf`],
      ]),
      ["file properties", "demo.split", "5", "Scan 1.pdf split into 4 pages"],
      ["file properties", "demo.pages", "5", "Scan 1.pdf split into 4 pages"],
    ]);
  });

  it("does nothing to a batch that is split already, wherever its pages went", async () => {
    const world = await fourPages();
    await world.split(OPTS);
    world.fakes.drive.files = world.fakes.drive.files.filter((f) => f.parents?.[0] !== world.inbox);

    const again = await world.split(OPTS);

    expect(again.result).toEqual({ pages: [] });
    expect(again.lines).toEqual(["Scan 1.pdf is split already"]);
    expect(again.calls).not.toContain("drive.download");
    expect(inboxFiles(world)).toEqual([]);
  });

  it("reads each folder once in a look: the inbox first, the batch's last", async () => {
    const world = await fourPages();
    const run = await world.split(OPTS);
    // The batch, then a look before each page and one after the last. The third other folder isn't there to be read.
    expect(run.calls.filter((c) => c === "drive.listFiles")).toHaveLength(1 + 5 * 4);
    // Five look-ups for the inbox and the folder above it, and two for each other folder. Only the one that isn't there
    // is looked for again at each look after the first.
    expect(run.calls.filter((c) => c === "drive.findFolder")).toHaveLength(5 + 3 * 2 + 4 * 2);
  });

  it("says in a dry run what it would upload and what is there, and writes nothing", async () => {
    const world = await fourPages();
    await world.split(OPTS, stopAtUpload(3));
    const before = structuredClone(world.fakes.drive.files);
    const rows = (await world.logRows()).length;

    const dry = await world.split({ ...OPTS, dryRun: true });

    expect(dry.result!.pages.map((p) => [p.page, p.uploaded])).toEqual([
      [3, false],
      [4, false],
    ]);
    expect(dry.result!.alreadyThere).toBe(2);
    expect(dry.lines.at(-1)).toBe("\nWould upload 2 pages of Scan 1.pdf, 2 there already");
    expect(world.fakes.drive.files).toEqual(before);
    expect(await world.logRows()).toHaveLength(rows);
  });
});

describe("a split that stopped", () => {
  it("carries on after page 2: pages 3 and 4 uploaded once, pages 1 and 2 untouched", async () => {
    const world = await fourPages();
    const first = await world.split(OPTS, stopAtUpload(3));
    expect(first.error?.message).toBe("Stopped");
    const kept = structuredClone(inboxFiles(world));
    expect(kept.map((f) => f.name)).toEqual(NAMES.slice(0, 2));
    expect(markOf(world)).toBeUndefined();

    const second = await world.split(OPTS);

    expect(second.result!.pages.map((p) => p.page)).toEqual([3, 4]);
    expect(second.result!.alreadyThere).toBe(2);
    expect(second.lines.at(-1)).toBe("\nUploaded 2 pages of Scan 1.pdf, 2 there already");
    expect(inboxFiles(world).slice(0, 2)).toEqual(kept);
    expect(inboxFiles(world).map((f) => f.name)).toEqual(NAMES);
    expect(markOf(world)).toBe("4");
  });

  it("leaves the batch unmarked when the last upload fails", async () => {
    const world = await fourPages();
    await world.split(OPTS, stopAtUpload(4));
    expect(markOf(world)).toBeUndefined();
    expect(world.fakes.drive.propertyWrites.filter((w) => w.fileId === ID)).toEqual([]);
  });

  it("marks the batch and uploads nothing when only the mark was missing", async () => {
    const world = await fourPages();
    await world.split(OPTS, stopAtUpload(4, "after"));
    expect(inboxFiles(world)).toHaveLength(4);
    expect(markOf(world)).toBeUndefined();

    const second = await world.split(OPTS);

    expect(second.result).toEqual({ pages: [], alreadyThere: 4 });
    expect(inboxFiles(world)).toHaveLength(4);
    expect(markOf(world)).toBe("4");
  });

  it.each(["before", "after"] as const)(
    "ends whole, wherever it stopped: each call to Google in turn failed, %s Google did it",
    async (when) => {
      const calls = (await (await fourPages()).split(OPTS)).calls;
      expect(calls.filter((c) => c === "drive.upload")).toHaveLength(4);
      expect(calls.at(-1)).toBe("drive.setProperties");

      for (let at = 1; at <= calls.length; at++) {
        const where = `stopped ${when} call ${at}, ${calls[at - 1]}`;
        const world = await fourPages();
        const first = await world.split(OPTS, failAt(at, when));
        expect(first.error?.message, where).toContain("Stopped");
        const there = inboxFiles(world);
        if (there.length < 4) expect(markOf(world), where).toBeUndefined();
        const kept = structuredClone(there);

        const second = await world.split(OPTS);

        expect(second.error, where).toBeUndefined();
        expect(await widths(world), where).toEqual([101, 102, 103, 104]);
        expect(
          inboxFiles(world).map((f) => f.name),
          where,
        ).toEqual(NAMES);
        expect(inboxFiles(world).slice(0, kept.length), where).toEqual(kept);
        expect(markOf(world), where).toBe("4");
      }
    },
  );

  it("ends whole when every go but the last stops, one upload further each time", async () => {
    const world = await fourPages();
    for (const when of ["before", "after", "after", "before", "after", "after"] as const) {
      await world.split(OPTS, stopAtUpload(1, when));
    }
    expect(markOf(world)).toBeUndefined();
    expect((await world.split(OPTS)).error).toBeUndefined();
    expect(await widths(world)).toEqual([101, 102, 103, 104]);
    expect(markOf(world)).toBe("4");
  });
});

describe("two runs at once, which the run lock lets happen when a Mac slept through its own run, or its clock is wrong", () => {
  it("doubles at most the one page that was on its way up, and nothing once the other run is seen", async () => {
    const calls = (await (await fourPages()).split(OPTS)).calls;
    const doubledAt: string[] = [];
    for (let at = 1; at <= calls.length; at++) {
      const world = await fourPages();
      let other = false;
      const slept = await world.split(OPTS, async (_call, n, done) => {
        if (n === at) {
          other = true;
          expect((await world.split(OPTS)).error).toBeUndefined();
        }
        return done();
      });
      expect(other).toBe(true);
      expect(slept.error, `overtaken at call ${at}, ${calls[at - 1]}`).toBeUndefined();
      const extra = inboxFiles(world).length - 4;
      expect(extra, `overtaken at call ${at}, ${calls[at - 1]}`).toBeLessThanOrEqual(1);
      expect([...new Set(await widths(world))]).toEqual([101, 102, 103, 104]);
      expect(markOf(world)).toBe("4");
      if (extra > 0) doubledAt.push(calls[at - 1]!);
    }
    // Only while a page's own rows are being logged and it goes up: never at a read of the folders or at the mark.
    expect(doubledAt.filter((c) => c === "drive.upload")).toHaveLength(4);
    expect(doubledAt).not.toContain("drive.listFiles");
    expect(doubledAt).not.toContain("drive.download");
    expect(doubledAt).not.toContain("drive.setProperties");
  });

  it.each([6, 7, 8, 9])(
    "stops quietly when the other run finished and its pages were filed since, before folder read %i",
    async (read) => {
      const world = await fourPages();
      let reads = 0;
      const slept = await world.split(OPTS, async (call, _n, done) => {
        // Reads 6 to 9 are the look after page 1: the inbox, the month folder, Duplicates, then the batch.
        if (call === "drive.listFiles" && ++reads === read) {
          expect((await world.split(OPTS)).error).toBeUndefined();
          for (const f of inboxFiles(world)) Object.assign(f, { folderId: "elsewhere", parents: ["elsewhere"] });
        }
        return done();
      });
      expect(slept.error).toBeUndefined();
      expect(inboxFiles(world)).toEqual([]);
      expect(slept.result!.pages.map((p) => p.page)).toEqual([1]);
      // None was there before it: the other three came from the other run while it slept.
      expect(slept.result!.alreadyThere).toBe(0);
      expect(slept.lines.at(-1)).toBe("\nUploaded 1 pages of Scan 1.pdf, 3 by another run meanwhile");
    },
  );

  it.each([MONTH_PATH, LATE_PATH])(
    "doubles nothing when the other run stopped before its mark and its pages were filed, in %s / %s",
    async (...path) => {
      for (const read of [2, 6]) {
        const world = await fourPages();
        let reads = 0;
        const slept = await world.split(OPTS, async (call, _n, done) => {
          if (call === "drive.listFiles" && ++reads === read) {
            await world.split(OPTS, stopAtUpload(read === 2 ? 4 : 3));
            await fileAll(world, path);
          }
          return done();
        });
        expect(slept.error).toBeUndefined();
        expect(await allWidths(world), `overtaken at folder read ${read}`).toEqual([101, 102, 103, 104]);
        expect(markOf(world)).toBe("4");
      }
    },
  );

  it("can double each page that both runs put up in the same moment: a look can't see a page still on its way", async () => {
    const world = await fourPages();
    const slept = await world.split(OPTS, async (call, _n, done) => {
      // The other run, awake at the same time: it puts up the page this one is about to, and gets no further.
      if (call === "drive.upload") await world.split(OPTS, stopAtUpload(1, "after"));
      return done();
    });
    expect(slept.error).toBeUndefined();
    expect(await widths(world)).toEqual([101, 101, 102, 102, 103, 103, 104, 104]);
  });
});

describe("a page filed while a split is going on, with no other run", () => {
  it("is never uploaded twice, whichever call to Google it is filed at", async () => {
    const second = async (at: number) => {
      const world = await fourPages();
      await world.split(OPTS, stopAtUpload(3));
      const run = await world.split(OPTS, async (_call, n, done) => {
        if (n === at) await fileAll(world);
        return done();
      });
      return { world, run };
    };
    const calls = (await second(-1)).run.calls;
    for (let at = 1; at <= calls.length; at++) {
      const { world, run } = await second(at);
      const where = `filed at call ${at}, ${calls[at - 1]}`;
      expect(run.error, where).toBeUndefined();
      expect(await allWidths(world), where).toEqual([101, 102, 103, 104]);
      expect(markOf(world), where).toBe("4");
    }
  });
});

describe("a batch given new content under its own file ID, as Drive's own replace does", () => {
  const TOLD =
    "Scan 1.pdf was replaced by new content, and pages of the old content are still in the inbox or have the names " +
    "of the new pages: ";
  const DO = ". Move them to a folder of their own, then run again.";

  it("after it was split and its pages filed: it is new again, and its new pages go up once", async () => {
    const world = await fourPages();
    await world.split(OPTS);
    await fileAll(world);
    await replace(world, 3);
    expect(isNew(world)).toBe(true);

    const run = await world.split(OPTS);

    expect(run.result!.pages.map((p) => p.page)).toEqual([1, 2, 3]);
    expect(run.result!.alreadyThere).toBe(0);
    expect(await widths(world)).toEqual([501, 502, 503]);
    expect(markOf(world)).toBe("3");
    expect(isNew(world)).toBe(false);
    expect((await world.split(OPTS)).result!.pages).toEqual([]);
  });

  it("while old pages are in the inbox: it stops before an upload, and goes on once they are moved as it says", async () => {
    const world = await fourPages();
    await world.split(OPTS);
    await replace(world, 3);

    for (let go = 1; go <= 2; go++) {
      const run = await world.split(OPTS);
      expect(run.error?.message).toBe(`${TOLD}${NAMES.join(", ")}${DO}`);
      expect(run.calls).not.toContain("drive.upload");
      expect(isNew(world)).toBe(true);
    }

    await moveAll(world, [YEAR, "Old pages"]);
    expect((await world.split(OPTS)).error).toBeUndefined();
    expect(await widths(world)).toEqual([501, 502, 503]);
    expect(isNew(world)).toBe(false);
  });

  it.each([1, 2, 3, 4, 6])("between two goes, with %i pages: old and new pages never mix", async (pages) => {
    const world = await fourPages();
    await world.split(OPTS, stopAtUpload(3));
    await replace(world, pages);

    const run = await world.split(OPTS);

    expect(run.error?.message).toBe(`${TOLD}${NAMES.slice(0, 2).join(", ")}${DO}`);
    expect(run.calls).not.toContain("drive.upload");
    expect(await allWidths(world)).toEqual([101, 102]);
    expect(markOf(world)).toBeUndefined();

    await moveAll(world, [YEAR, "Old pages"]);
    expect((await world.split(OPTS)).error).toBeUndefined();
    expect(await widths(world)).toEqual([501, 502, 503, 504, 505, 506].slice(0, pages));
  });

  it("with an old page renamed in the inbox, or kept in Duplicates under its name, it stops too", async () => {
    const renamed = await fourPages();
    await renamed.split(OPTS, stopAtUpload(2));
    inboxFiles(renamed)[0]!.name = "Bakery.pdf";
    await replace(renamed, 3);
    expect((await renamed.split(OPTS)).error?.message).toBe(`${TOLD}Bakery.pdf${DO}`);

    const kept = await fourPages();
    await kept.split(OPTS);
    await moveAll(kept, DUPLICATES_PATH);
    await replace(kept, 2);
    const run = await kept.split(OPTS);
    expect(run.error?.message).toBe(`${TOLD}${NAMES.slice(0, 2).join(", ")}${DO}`);
    expect(run.calls).not.toContain("drive.upload");
  });

  it("at any one call of its split: never marked as split at content whose pages aren't there", async () => {
    const calls = (await (await fourPages()).split(OPTS)).calls;
    for (let at = 1; at <= calls.length; at++) {
      const world = await fourPages();
      const run = await world.split(OPTS, async (_call, n, done) => {
        if (n === at) await replace(world, 3);
        return done();
      });
      const where = `replaced at call ${at}, ${calls[at - 1]}`;
      // Replaced before the batch was listed, it is simply the new content's split. Later it stops, or after the last
      // look it marks the old content's split.
      if (!isNew(world)) expect(await widths(world), where).toEqual([501, 502, 503]);
      else expect(run.error !== undefined || markOf(world) === "4", where).toBe(true);
    }
  });

  it("between the last look and the mark: the mark says what was split, so the batch is new again", async () => {
    const world = await fourPages();
    const run = await world.split(OPTS, async (call, _n, done) => {
      if (call === "drive.setProperties") await replace(world, 3);
      return done();
    });
    expect(run.error).toBeUndefined();
    expect(markOf(world)).toBe("4");
    expect(isNew(world)).toBe(true);
  });
});

describe("a split whose mark undo took back", () => {
  it("counts as not split: the pages still there are skipped, and the batch is marked again", async () => {
    const world = await fourPages();
    await world.split(OPTS);
    // Undo removes no property, and keeps a page in the inbox.
    await world.fakes.drive.setProperties(ID, { "demo.split": WITHDRAWN, "demo.pages": WITHDRAWN });
    expect(isNew(world)).toBe(true);

    const again = await world.split(OPTS);

    expect(again.result).toEqual({ pages: [], alreadyThere: 4 });
    expect(await widths(world)).toEqual([101, 102, 103, 104]);
    expect(isNew(world)).toBe(false);
  });
});

describe("what a person did between the two goes", () => {
  /** Two pages up, then the person's change, then the second go. */
  async function carriedOn(change: (world: SplitWorld, page1: DriveFile) => unknown) {
    const world = await fourPages();
    await world.split(OPTS, stopAtUpload(3));
    await change(world, inboxFiles(world)[0]!);
    return { world, run: await world.split(OPTS) };
  }
  const moveTo = (path: string[], name?: string) => (world: SplitWorld, page: DriveFile) =>
    world.fakes.drive.moveFile(page.id, {
      from: world.inbox,
      to: world.fakes.drive.addPath(path),
      name: name ?? page.name,
    });

  it("a page renamed is still that page", async () => {
    const { world, run } = await carriedOn((_w, page) => void (page.name = "Bakery.pdf"));
    expect(run.result!.pages.map((p) => p.page)).toEqual([3, 4]);
    expect(await widths(world)).toEqual([101, 102, 103, 104]);
  });

  it("a page filed in a month folder, or put in Duplicates, isn't uploaded a second time", async () => {
    for (const change of [moveTo(MONTH_PATH, "Demo Shop.pdf"), moveTo(DUPLICATES_PATH)]) {
      const { world, run } = await carriedOn(change);
      expect(run.result!.pages.map((p) => p.page)).toEqual([3, 4]);
      expect(await widths(world)).toEqual([102, 103, 104]);
      expect(markOf(world)).toBe("4");
    }
  });

  it("a page deleted, or moved to a folder the split isn't told of, is uploaded again", async () => {
    const gone = (world: SplitWorld, page: DriveFile) =>
      void (world.fakes.drive.files = world.fakes.drive.files.filter((f) => f !== page));
    for (const change of [gone, moveTo([YEAR, "Somewhere"])]) {
      const { world, run } = await carriedOn(change);
      expect(run.result!.pages.map((p) => p.page)).toEqual([1, 3, 4]);
      expect(await widths(world)).toEqual([101, 102, 103, 104]);
    }
  });

  it("another file with a page's name stops it before an upload, in the inbox or another folder", async () => {
    for (const path of [INBOX_PATH, DUPLICATES_PATH]) {
      const { world, run } = await carriedOn((w) =>
        w.fakes.drive.addScan(w.fakes.drive.addPath(path), "other", NAMES[3]!, "m1"),
      );
      expect(run.error?.message).toBe(`Another file has the name already: ${NAMES[3]}`);
      expect(run.calls).not.toContain("drive.upload");
      expect(markOf(world)).toBeUndefined();
    }
  });

  it("the batch replaced by another file of its name: the old split stops, and the new file is split whole", async () => {
    const { world, run } = await carriedOn(async (w) => {
      w.fakes.drive.files = w.fakes.drive.files.filter((f) => f.id !== ID);
      await w.batch("Scan 1.pdf", 2, { id: "1ZyXwVuTsRqP", first: 500 });
    });
    expect(run.error?.message).toBe(`Scan 1.pdf: 0 files in ${YEAR} / Demo scans`);
    expect(await widths(world)).toEqual([101, 102]);

    const fresh = await world.split({
      ...OPTS,
      fileId: "1ZyXwVuTsRqP",
      pagesAs: batchPagesName("Scan 1.pdf", "1ZyXwVuTsRqP"),
    });
    expect(fresh.result!.pages).toHaveLength(2);
    expect(await widths(world)).toEqual([101, 102, 501, 502]);
  });
});

describe("a split that would lose pages in silence stops instead", () => {
  it("the batch replaced, or taken away, while it is being split: it isn't marked", async () => {
    const changes: ((file: DriveFile) => void)[] = [
      (file) => void (file.md5Checksum = "another"),
      (file) => void Object.assign(file, { folderId: "elsewhere" }),
    ];
    for (const change of changes) {
      const world = await fourPages();
      const run = await world.split(OPTS, async (call, _n, done) => {
        const answer = await done();
        if (call === "drive.upload" && inboxFiles(world).length === 4)
          change(world.fakes.drive.files.find((f) => f.id === ID)!);
        return answer;
      });
      expect(run.error?.message).toBe("Scan 1.pdf was replaced or moved while it was being split");
      expect(markOf(world)).toBeUndefined();
    }
  });

  it("a download that isn't the file Drive listed is never split", async () => {
    const world = await fourPages();
    // It opens, with fewer pages.
    world.fakes.drive.bytes.set(ID, await pdfOf(2));
    const run = await world.split(OPTS);
    expect(run.error?.message).toBe("Scan 1.pdf didn't arrive whole");
    expect(run.calls).not.toContain("drive.upload");
    expect(markOf(world)).toBeUndefined();
  });

  it("a batch Drive gives no checksum for is never split", async () => {
    const world = await fourPages();
    batchOf(world).md5Checksum = undefined;
    const run = await world.split(OPTS);
    expect(run.error?.message).toBe("Drive gives no checksum for Scan 1.pdf, so it can't be split safely");
    expect(run.calls).not.toContain("drive.upload");
  });

  it("marks that lose the batch, its checksum or the page number, or mix up a page and a batch, are refused before a page goes up", async () => {
    const without =
      (key: string) =>
      (properties: Record<string, string>): Record<string, string> =>
        Object.fromEntries(Object.entries(properties).filter(([k]) => k !== key));
    const lossy: Partial<SplitMarks>[] = [
      { ofPage: (mark) => without("demo.md5")(MARKS.ofPage(mark)) },
      { ofPage: (mark) => without("demo.batch")(MARKS.ofPage(mark)) },
      { ofPage: (mark) => without("demo.page")(MARKS.ofPage(mark)) },
      { pageOf: (properties) => ({ batchId: ID, md5: "always the same", page: Number(properties["demo.page"]) }) },
      { ofBatch: (mark) => without("demo.split")(MARKS.ofBatch(mark)) },
      { splitAt: (properties) => (properties["demo.split"] === undefined ? null : "split") },
      // Page 12 reads as page 1.
      { pageOf: (properties) => MARKS.pageOf({ ...properties, "demo.page": properties["demo.page"]?.[0] ?? "" }) },
      // One key for both checksums: the batch reads as one of its pages, and a page as a split batch.
      {
        ofBatch: ({ md5 }) => ({ "demo.md5": md5 }),
        splitAt: (properties) => properties["demo.md5"] ?? null,
        pageOf: (properties) =>
          properties["demo.md5"] === undefined
            ? null
            : { batchId: ID, md5: properties["demo.md5"], page: Number(properties["demo.page"]) },
      },
    ];
    for (const over of lossy) {
      const world = await fourPages();
      await replace(world, 12);
      const run = await world.split({ ...OPTS, marks: { ...MARKS, ...over } });
      expect(run.error?.message).toBe("The split's marks don't read back as they were written");
      expect(run.calls).not.toContain("drive.upload");
    }
  });

  it("a PDF with no pages isn't marked as split into none", async () => {
    const world = await SplitWorld.make();
    const empty = await (await PDFDocument.create()).save({ addDefaultPage: false });
    world.fakes.drive.putFile(world.parent, "Empty.pdf", empty);
    const run = await world.split({ name: "Empty.pdf", marks: MARKS });
    expect(run.error?.message).toBe("Empty.pdf has no pages");
    expect(world.fakes.drive.propertyWrites).toEqual([]);
  });

  it("a drive that can't set a mark is refused before anything is read", async () => {
    const refuse = () => Promise.reject(new Error("It called the drive"));
    const drive = {
      driveId: "drive",
      findFolder: refuse,
      createFolder: refuse,
      listFiles: refuse,
      listFileNames: refuse,
      download: refuse,
      upload: refuse,
    };
    const { disk } = (await SplitWorld.make()).fakes;
    await expect(
      runSplit(
        { drive, readFile: disk.readFile, writeFile: disk.writeFile, makeDir: disk.makeDir, log: () => {} },
        { ...OPTS, dryRun: false, inboxPath: INBOX_PATH, localDir: "/demo" },
      ),
    ).rejects.toThrow("A split with marks needs a drive that can set them");
  });
});

describe("two batches whose names and first 8 ID characters are the same", () => {
  const TWIN = `${ID.slice(0, 8)}xxxx`;
  const twin = { ...OPTS, fileId: TWIN };

  /** The first batch split whole, then its twin above the inbox. */
  async function twins(): Promise<SplitWorld> {
    const world = await fourPages();
    await world.split(OPTS);
    await world.batch("Scan 1.pdf", 2, { id: TWIN, first: 500 });
    return world;
  }

  it("the second stops before an upload while a page of the first still has its name", async () => {
    const world = await twins();
    const run = await world.split(twin);
    expect(run.error?.message).toBe(`Another file has the name already: ${NAMES[0]}, ${NAMES[1]}`);
    expect(await widths(world)).toEqual([101, 102, 103, 104]);

    const duplicates = world.fakes.drive.addPath(DUPLICATES_PATH);
    for (const f of inboxFiles(world))
      await world.fakes.drive.moveFile(f.id, { from: world.inbox, to: duplicates, name: f.name });
    expect((await world.split(twin)).error?.message).toContain("Another file has the name already");
  });

  it("the second goes ahead once filing has renamed the first one's pages", async () => {
    const world = await twins();
    const month = world.fakes.drive.addPath(MONTH_PATH);
    for (const [i, f] of inboxFiles(world).entries())
      await world.fakes.drive.moveFile(f.id, { from: world.inbox, to: month, name: `Demo Shop ${i}.pdf` });
    expect((await world.split(twin)).error).toBeUndefined();
    expect(await widths(world)).toEqual([501, 502]);
  });
});

describe("two batches of one name in one run", () => {
  it("keep their pages, their local files and their Changes apart, a slash in the name or not", async () => {
    const world = await SplitWorld.make();
    const name = "Scan 1/2.pdf";
    const oneRun = world.openRun();
    for (const [id, first] of [
      ["1AAAAAAAAAAA", 100],
      ["1BBBBBBBBBBB", 500],
    ] as const) {
      await world.batch(name, 2, { id, first });
      const opts = { name, fileId: id, pagesAs: batchPagesName(name, id), marks: MARKS };
      expect((await world.split(opts, undefined, oneRun)).error).toBeUndefined();
    }
    expect(await widths(world)).toEqual([101, 102, 501, 502]);
    const changes = (await world.logRows()).slice(1).map((r) => [r.Kind, Number(r.Change!.split("-").at(-1))]);
    expect(changes.filter(([kind]) => kind === "file uploaded").map(([, change]) => change)).toEqual([1, 2, 4, 5]);
    expect([...world.fakes.disk.files.keys()].filter((p) => p.includes("Scan"))).toEqual([]);
    expect(world.fakes.disk.files.size).toBe(6);
  });
});

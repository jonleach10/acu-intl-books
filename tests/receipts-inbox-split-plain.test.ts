// What a split says and does with no marks, as the CLI and the sandbox call it: every call to Google in order, the
// uploads, the lines, the errors and the log's rows. Written against the code before a split could carry on, and passed
// there first, so it holds the plain split to what it did. Through the write path on the fakes; synthetic data only.

import { describe, expect, it } from "vitest";
import { SplitWorld } from "./helpers/split-world";

/** The log's rows, by the columns a split can change. */
const rowsOf = async (world: SplitWorld) =>
  (await world.logRows()).map((r) => [r.Kind, r.Change, r.Why, r.What, r.To, r.Column]);

describe("a split with no marks", () => {
  it("makes the calls, the uploads, the files, the lines and the log rows it always made", async () => {
    const world = await SplitWorld.make();
    await world.batch("Scan 1.pdf", 3);

    const run = await world.split({ name: "Scan 1.pdf" });

    expect(run.error).toBeUndefined();
    expect(run.calls.filter((c) => c.startsWith("drive."))).toMatchInlineSnapshot(`
      [
        "drive.findFolder",
        "drive.findFolder",
        "drive.findFolder",
        "drive.findFolder",
        "drive.findFolder",
        "drive.listFiles",
        "drive.download",
        "drive.listFileNames",
        "drive.generateIds",
        "drive.parentOf",
        "drive.findSpreadsheet",
        "drive.createSpreadsheet",
        "drive.upload",
        "drive.generateIds",
        "drive.upload",
        "drive.generateIds",
        "drive.upload",
      ]
    `);
    expect(world.uploads()).toMatchInlineSnapshot(`
      [
        {
          "folderId": "folder6",
          "id": "gen1",
          "localPath": "/demo/scans/split/Scan 1-1.pdf",
          "mimeType": "application/pdf",
          "name": "Scan 1-1.pdf",
        },
        {
          "folderId": "folder6",
          "id": "gen2",
          "localPath": "/demo/scans/split/Scan 1-2.pdf",
          "mimeType": "application/pdf",
          "name": "Scan 1-2.pdf",
        },
        {
          "folderId": "folder6",
          "id": "gen3",
          "localPath": "/demo/scans/split/Scan 1-3.pdf",
          "mimeType": "application/pdf",
          "name": "Scan 1-3.pdf",
        },
      ]
    `);
    expect(run.result!.pages).toMatchInlineSnapshot(`
      [
        {
          "localPath": "/demo/scans/split/Scan 1-1.pdf",
          "name": "Scan 1-1.pdf",
          "page": 1,
          "uploaded": true,
        },
        {
          "localPath": "/demo/scans/split/Scan 1-2.pdf",
          "name": "Scan 1-2.pdf",
          "page": 2,
          "uploaded": true,
        },
        {
          "localPath": "/demo/scans/split/Scan 1-3.pdf",
          "name": "Scan 1-3.pdf",
          "page": 3,
          "uploaded": true,
        },
      ]
    `);
    expect(run.lines).toMatchInlineSnapshot(`
      [
        "page 1 → 2026 Demo Finances / Demo scans / Split / Scan 1-1.pdf",
        "page 2 → 2026 Demo Finances / Demo scans / Split / Scan 1-2.pdf",
        "page 3 → 2026 Demo Finances / Demo scans / Split / Scan 1-3.pdf",
        "
      Uploaded 3 pages of Scan 1.pdf",
      ]
    `);
    expect([...world.fakes.disk.files.keys()]).toMatchInlineSnapshot(`
      [
        "/demo/scans/Scan 1.pdf",
        "/demo/scans/split/Scan 1-1.pdf",
        "/demo/scans/split/Scan 1-2.pdf",
        "/demo/scans/split/Scan 1-3.pdf",
      ]
    `);
    expect(await rowsOf(world)).toMatchInlineSnapshot(`
      [
        [
          "log made",
          "",
          "The first change of 2026 starts its log",
          "Log 2026 (sheet9)",
          "2026 Demo Finances / Demo scans / Split [folder6]",
          "",
        ],
        [
          "file uploaded",
          "20261114-152001-a1b2c3-1",
          "Page 1 of Scan 1.pdf",
          "Scan 1-1.pdf (gen1)",
          "2026 Demo Finances / Demo scans / Split [folder6]",
          "",
        ],
        [
          "file uploaded",
          "20261114-152001-a1b2c3-2",
          "Page 2 of Scan 1.pdf",
          "Scan 1-2.pdf (gen2)",
          "2026 Demo Finances / Demo scans / Split [folder6]",
          "",
        ],
        [
          "file uploaded",
          "20261114-152001-a1b2c3-3",
          "Page 3 of Scan 1.pdf",
          "Scan 1-3.pdf (gen3)",
          "2026 Demo Finances / Demo scans / Split [folder6]",
          "",
        ],
      ]
    `);
    expect(world.fakes.drive.propertyWrites).toEqual([]);
  });

  it("writes nothing in a dry run, and says what it would do", async () => {
    const world = await SplitWorld.make();
    await world.batch("Scan 1.pdf", 2);

    const run = await world.split({ name: "Scan 1.pdf", dryRun: true });

    expect(run.calls).toMatchInlineSnapshot(`
      [
        "drive.findFolder",
        "drive.findFolder",
        "drive.findFolder",
        "drive.findFolder",
        "drive.findFolder",
        "drive.listFiles",
        "drive.download",
        "drive.listFileNames",
      ]
    `);
    expect(run.result!.pages).toMatchInlineSnapshot(`
      [
        {
          "localPath": "/demo/scans/split/Scan 1-1.pdf",
          "name": "Scan 1-1.pdf",
          "page": 1,
          "uploaded": false,
        },
        {
          "localPath": "/demo/scans/split/Scan 1-2.pdf",
          "name": "Scan 1-2.pdf",
          "page": 2,
          "uploaded": false,
        },
      ]
    `);
    expect(run.lines).toMatchInlineSnapshot(`
      [
        "page 1 → 2026 Demo Finances / Demo scans / Split / Scan 1-1.pdf",
        "page 2 → 2026 Demo Finances / Demo scans / Split / Scan 1-2.pdf",
        "
      Would upload 2 pages of Scan 1.pdf",
      ]
    `);
    expect(world.uploads()).toEqual([]);
    expect(await world.logRows()).toEqual([]);
  });

  it("refuses with the same words, and nothing uploaded", async () => {
    const world = await SplitWorld.make();
    await world.batch("Scan 1.pdf", 3);
    await world.batch("Twice.pdf", 1);
    await world.batch("Twice.pdf", 1);
    world.fakes.drive.addScan(world.inbox, "other", "Scan 1-2.pdf", "m1");

    const said = async (opts: Parameters<SplitWorld["split"]>[0]) => (await world.split(opts)).error?.message;
    expect([
      await said({ name: "Scan 1.pdf" }),
      await said({ name: "Gone.pdf" }),
      await said({ name: "Twice.pdf" }),
      await said({ name: "Scan 1.pdf", fileId: "gone" }),
      await said({ name: "Scan 1.pdf", inboxPath: ["2026 Demo Finances", "Demo scans", "None"] }),
      await said({ name: "Scan 1.pdf", inboxPath: ["None", "Split"] }),
    ]).toMatchInlineSnapshot(`
      [
        "Already in the inbox: Scan 1-2.pdf",
        "Gone.pdf: 0 files in 2026 Demo Finances / Demo scans",
        "Twice.pdf: 2 files in 2026 Demo Finances / Demo scans",
        "Scan 1.pdf: 0 files in 2026 Demo Finances / Demo scans",
        "No inbox folder at 2026 Demo Finances / Demo scans / None",
        "No inbox folder at None / Split",
      ]
    `);
    expect(world.uploads()).toEqual([]);
    expect(await world.logRows()).toEqual([]);
  });

  it("still refuses a second go at a split that stopped, and leaves the batch unmarked", async () => {
    const world = await SplitWorld.make();
    await world.batch("Scan 1.pdf", 3);
    let uploads = 0;
    const stopped = await world.split({ name: "Scan 1.pdf" }, async (call, _n, done) => {
      if (call === "drive.upload" && ++uploads === 3) throw new Error("Stopped");
      return done();
    });
    expect(stopped.error?.message).toBe("Stopped");

    const again = await world.split({ name: "Scan 1.pdf" });

    expect(again.error?.message).toMatchInlineSnapshot(`"Already in the inbox: Scan 1-1.pdf, Scan 1-2.pdf"`);
    expect(world.names()).toEqual(["Scan 1-1.pdf", "Scan 1-2.pdf"]);
    expect(world.fakes.drive.propertyWrites).toEqual([]);
  });

  it("puts two batches of one name in one run's Changes, page by page", async () => {
    const world = await SplitWorld.make();
    await world.batch("Scan 1.pdf", 2, { id: "older" });
    await world.batch("Scan 1.pdf", 1, { id: "newer" });

    await world.split({ name: "Scan 1.pdf", fileId: "older" });
    await world.split({ name: "Scan 1.pdf", fileId: "newer", pagesAs: "Scan 1 newer" });

    expect(world.names()).toMatchInlineSnapshot(`
      [
        "Scan 1-1.pdf",
        "Scan 1-2.pdf",
        "Scan 1 newer-1.pdf",
      ]
    `);
    expect(await rowsOf(world)).toMatchInlineSnapshot(`
      [
        [
          "log made",
          "",
          "The first change of 2026 starts its log",
          "Log 2026 (sheet10)",
          "2026 Demo Finances / Demo scans / Split [folder6]",
          "",
        ],
        [
          "file uploaded",
          "20261114-152001-a1b2c3-1",
          "Page 1 of Scan 1.pdf",
          "Scan 1-1.pdf (gen1)",
          "2026 Demo Finances / Demo scans / Split [folder6]",
          "",
        ],
        [
          "file uploaded",
          "20261114-152001-a1b2c3-2",
          "Page 2 of Scan 1.pdf",
          "Scan 1-2.pdf (gen2)",
          "2026 Demo Finances / Demo scans / Split [folder6]",
          "",
        ],
        [
          "file uploaded",
          "20261114-152002-a1b2c3-1",
          "Page 1 of Scan 1.pdf",
          "Scan 1 newer-1.pdf (gen3)",
          "2026 Demo Finances / Demo scans / Split [folder6]",
          "",
        ],
      ]
    `);
  });
});

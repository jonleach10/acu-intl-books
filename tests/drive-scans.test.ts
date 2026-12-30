// What a scan's move or upload carries of what was changed in a load of DriveScanStore, over the fake Drive: what it holds,
// what is refused, and two Macs one after the other. Synthetic data only.

import { inspect } from "node:util";
import { describe, expect, it } from "vitest";
import { ScansChangedError } from "../src/tools/receipts-inbox/drive-scans";
import { validateManifest } from "../src/tools/receipts-inbox/manifest";
import { moveOutOfInbox, PERSONAL_WHY } from "../src/tools/receipts-inbox/move-out";
import type { LoadedScans } from "../src/tools/receipts-inbox/scans";
import {
  changesTo,
  contentMark,
  NOTHING_STORED,
  readStored,
  type ReadingBy,
  type StoredScan,
} from "../src/tools/receipts-inbox/stored-scan";
import {
  change,
  chip,
  decide,
  entryOf,
  md5Of,
  moveTo,
  OCTOBER,
  PATHS,
  READING,
  storeWorld,
  type StoreWorld,
} from "./helpers/scan-store-world";

const notes = (scans: LoadedScans): string[] => scans.notes.map((n) => `${n.fileId}: ${n.kind}`).sort();
const by = (id: string, who: ReadingBy = "text") => new Map([[id, who]]);
const storedOn = (w: StoreWorld, id: string): StoredScan => readStored(w.file(id).properties!).stored;
const put = (w: StoreWorld, ...names: string[]) => names.map((n) => w.put(PATHS.inbox, `${n}.pdf`)) as string[];
const refused = (doing: Promise<unknown>) => expect(doing).rejects.toBeInstanceOf(ScansChangedError);

describe("two Macs", () => {
  it("see the same scans: every decision, reading and note the first one stored", async () => {
    const w = await storeWorld();
    const [a, d, e, f, g] = put(w, "A", "D", "E", "F", "G") as [string, string, string, string, string];
    const [first, second] = [await w.store(), await w.store()];
    await change(
      w,
      first,
      {
        [a]: { read: READING },
        [d]: { duplicateOf: "A.pdf" },
        [e]: { target: { tab: OCTOBER, row: 2 }, read: { unreadable: "Too faint" } },
        [f]: { mdr: true, onSheet: { tab: OCTOBER, row: 4 } },
        [g]: { discarded: "A newsletter" },
      },
      new Map([...by(a, "ocr"), ...by(e, "ai")]),
    );
    const [here, there] = [await first.load(), await second.load()];
    expect({ ...there }).toEqual({ ...here });
    expect(here.notes).toEqual([]);
    expect(validateManifest(structuredClone(here.manifest))).toEqual(here.manifest);
    expect(entryOf(here, a).read).toEqual(READING);
    expect(entryOf(here, d).duplicateOf).toBe("A.pdf");
    expect(entryOf(here, e)).toMatchObject({ target: { row: 2 }, read: { unreadable: "Too faint" } });
    expect(entryOf(here, f)).toMatchObject({ mdr: true, onSheet: { row: 4 } });
    expect(entryOf(here, g).discarded).toBe("A newsletter");
    expect(here.readBy).toEqual(new Map([...by(a, "ocr"), ...by(e, "ai")]));
  });

  it("the later move is refused when the other Mac changed the file, until it is loaded again", async () => {
    const w = await storeWorld();
    const [a, b] = put(w, "Example Bakery_€14.00", "B") as [string, string];
    const second = await w.store();
    const mine = await second.load();
    await change(w, await w.store(), { [a]: { discarded: "Private" } });
    decide(mine, { [a]: { personalCard: "0007" }, [b]: { personalCard: "0007" } });
    const err = await mine.propertiesOf(a, PATHS.personal).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ScansChangedError);
    // The app may log a plain error's text, and Node prints an error with what is on it.
    expect((err as Error).message).toBe(
      "Something changed since the receipts were loaded, so not everything was saved. Load them again, then try again.",
    );
    expect(inspect(err)).not.toContain("Bakery");
    expect(await mine.propertiesOf(b, PATHS.personal)).toMatchObject({ "scan.personalCard": "0007" });

    await refused(mine.propertiesOf(a, PATHS.personal));
    await change(w, second, { [a]: { discarded: undefined, personalCard: "0007" } });
    expect(storedOn(w, a).decisions).toEqual({ personalCard: "0007" });
  });

  it("one load's manifest is never taken for another's, whole or an entry of it", async () => {
    const w = await storeWorld();
    const [a] = put(w, "A", "B") as [string];
    const [mine, click] = [await w.store(), await w.store()];
    const first = await mine.load();
    await change(w, await w.store(), { [a]: { personalCard: "0007" } });
    for (const later of [await mine.load(), await click.load()]) {
      const copy = structuredClone(later.manifest);
      for (const manifest of [first.manifest, { entries: [...first.manifest.entries] }, copy]) {
        later.manifest = manifest;
        await expect(later.propertiesOf(a, PATHS.personal)).rejects.toThrow("aren't the ones that were loaded");
      }
    }
  });

  it("a scan that wasn't loaded is refused", async () => {
    const w = await storeWorld();
    const [a] = put(w, "A") as [string];
    const scans = await (await w.store()).load();
    const [late] = put(w, "Late") as [string];
    await expect(scans.propertiesOf(late, PATHS.personal)).rejects.toThrow("aren't the ones that were loaded");
    // Nor is it taken for an upload, which isn't on Drive yet.
    scans.manifest.entries.push({ ...entryOf(scans, a), fileId: late, driveName: "Late.pdf", md5: md5Of("Late.pdf") });
    await refused(scans.propertiesOf(late, PATHS.personal));
  });

  it("a value the other Mac took back is a change too, and another app's isn't", async () => {
    const w = await storeWorld();
    const [id] = put(w, "Scan") as [string];
    const store = await w.store();
    await change(w, store, { [id]: { discarded: "Private" } });
    const mine = await store.load();
    w.stamp(id, { "other.app": "x" });
    expect(await mine.propertiesOf(id, PATHS.notBusiness)).toEqual({});
    w.stamp(id, { "scan.discarded": "none" });
    await refused(mine.propertiesOf(id, PATHS.notBusiness));
  });

  it("the same decision on both is refused the second time: the file changed since the load", async () => {
    const w = await storeWorld();
    const [id] = put(w, "Scan") as [string];
    const mine = await (await w.store()).load();
    await change(w, await w.store(), { [id]: { discarded: "Private" } });
    decide(mine, { [id]: { discarded: "Private" } });
    await refused(mine.propertiesOf(id, PATHS.notBusiness));
  });

  it("a file replaced, moved, put in the trash or deleted since the load is refused", async () => {
    const spoil: ((w: StoreWorld, id: string) => unknown)[] = [
      (w, id) => (w.file(id).md5Checksum = md5Of("Another receipt")),
      (w, id) => (w.file(id).trashed = true),
      (w, id) => (w.fakes.drive.files = w.fakes.drive.files.filter((f) => f.id !== id)),
      // Filed by the other Mac, which had nothing new to store on it.
      (w, id) => (chip(w, 2, id), moveTo(w, id, PATHS.month(10))),
    ];
    for (const change of spoil) {
      const w = await storeWorld();
      const [id] = put(w, "Scan") as [string];
      const scans = await (await w.store()).load();
      decide(scans, { [id]: { discarded: "Private" } });
      await change(w, id);
      await refused(scans.propertiesOf(id, PATHS.notBusiness));
    }
  });

  it("each saying that the other's scan is the one to keep leaves one of them open", async () => {
    const w = await storeWorld();
    const [a, b] = put(w, "A", "B") as [string, string];
    const theirs = await (await w.store()).load();
    await change(w, await w.store(), { [a]: { duplicateOf: "B.pdf" } });
    decide(theirs, { [b]: { duplicateOf: "A.pdf" } });
    await refused(theirs.propertiesOf(b, PATHS.duplicates));
  });
});

describe("propertiesOf", () => {
  it("puts a decision in its move, and what is new after the move in the next", async () => {
    const w = await storeWorld();
    const [id] = put(w, "Scan") as [string];
    const store = await w.store();
    const scans = await store.load();
    decide(scans, { [id]: { personalCard: "0007" } });
    const properties = await scans.propertiesOf(id, PATHS.personal);
    expect(properties).toEqual({ "scan.v": "1", "scan.is": "scan", "scan.personalCard": "0007" });
    const moved = await moveOutOfInbox(w.fakes.drive, {
      inboxId: w.fakes.drive.addPath(PATHS.inbox),
      path: PATHS.personal,
      scans: [{ fileId: id, name: "Scan.pdf", properties }],
      why: PERSONAL_WHY,
      keys: { assign: () => {}, under: (_key, _why, body) => body(() => "") },
      dryRun: false,
      taken: new Map(),
    });
    expect(moved.error).toBeNull();
    // It finds the file as the move left it.
    expect(await scans.propertiesOf(id, PATHS.personal)).toEqual({});
    decide(scans, { [id]: { personalCard: undefined } });
    const back = await scans.propertiesOf(id, PATHS.inbox);
    expect(back).toEqual({ "scan.personalCard": "none" });
    // Asked twice, as filing does: before the line is written, and again before the move.
    expect(await scans.propertiesOf(id, PATHS.inbox)).toEqual(back);
    await moveTo(w, id, PATHS.inbox, back);
    expect(entryOf(await store.load(), id)).not.toHaveProperty("personalCard");
  });

  it("gives the same when it's asked twice before the move, or the first time for another folder", async () => {
    const w = await storeWorld();
    const [id] = put(w, "Scan") as [string];
    const scans = await (await w.store()).load();
    decide(scans, { [id]: { personalCard: "0007" } });
    const first = await scans.propertiesOf(id, PATHS.inbox);
    expect(await scans.propertiesOf(id, PATHS.personal)).toEqual(first);
    // Stored where it lies, as a click does, there is nothing left for the move.
    w.stamp(id, first);
    expect(await scans.propertiesOf(id, PATHS.personal)).toEqual({});
  });

  it("only the folder it was asked for is the load's own move", async () => {
    const w = await storeWorld();
    const [id] = put(w, "Scan") as [string];
    await change(w, await w.store(), { [id]: { read: READING } }, by(id));
    const scans = await (await w.store()).load();
    expect(await scans.propertiesOf(id, PATHS.personal)).toEqual({});
    // The other Mac files it meanwhile, with nothing new to store on it either.
    chip(w, 2, id);
    await moveTo(w, id, PATHS.month(10));
    await refused(scans.propertiesOf(id, PATHS.personal));
  });

  it("marks a scan nothing was decided about, so a month folder can tell what it is", async () => {
    const w = await storeWorld();
    const [id] = put(w, "Scan") as [string];
    const scans = await (await w.store()).load();
    expect(await scans.propertiesOf(id, PATHS.month(10))).toEqual({ "scan.v": "1", "scan.is": "scan" });
  });

  it("changes only what the caller changed: a value the manifest has no place for stays", async () => {
    const w = await storeWorld();
    const [id] = put(w, "Scan") as [string];
    const date = { year: 2026, month: 10, day: 30 };
    const content = contentMark(md5Of("Scan.pdf"));
    const more: StoredScan = {
      ...NOTHING_STORED,
      is: "scan",
      page: { batchId: "batch-1", md5: md5Of("batch"), page: 3 },
      email: { gmailMessageId: "0a1b", part: 1 },
      decisions: {
        programExpense: true,
        difference: { kind: "tip" },
        record: "order-record",
        partOf: { fileId: "gone-1", place: 3 },
        target: { type: "row", tab: OCTOBER, date, cents: 100, place: 1 },
      },
      tries: { runs: 2, content },
    };
    w.stamp(id, changesTo(more, {}));
    const store = await w.store();
    expect(notes(await store.load())).toEqual([`${id}: line-gone`, `${id}: page-unlinked`]);
    // A note is stored nowhere: it may hold an address.
    await change(w, store, { [id]: { read: { ...READING, note: "Paid at the counter" } } }, by(id, "admin"));
    expect(storedOn(w, id)).toEqual({ ...more, reading: { read: READING, by: "admin", content } });
  });

  it("carries what was decided beside the manifest, and takes it back", async () => {
    const w = await storeWorld();
    const [a, b] = put(w, "A", "B") as [string, string];
    const store = await w.store();
    const beside = { difference: { kind: "tip" }, notLines: ["abcdefg"] } as const;
    const scans = await store.load();
    expect(scans.beside).toEqual(new Map());
    scans.beside.set(a, beside);
    w.stamp(a, await scans.propertiesOf(a, PATHS.inbox));
    expect(storedOn(w, a).decisions).toEqual(beside);

    const next = await store.load();
    expect(next.beside).toEqual(new Map([[a, beside]]));
    // Changed in place, as an entry is.
    delete (next.beside.get(a) as { difference?: unknown }).difference;
    expect(await next.propertiesOf(a, PATHS.inbox)).toEqual({ "scan.difference": "none" });
    next.beside.set(b, { difference: { kind: "tip" } });
    expect(await next.propertiesOf(b, PATHS.month(10))).toMatchObject({ "scan.difference": "tip" });
    next.beside.delete(b);
    expect(await next.propertiesOf(b, PATHS.month(10))).toEqual({ "scan.v": "1", "scan.is": "scan" });
  });

  it("wants to know who made a new reading, and takes a new reader of an old one", async () => {
    const w = await storeWorld();
    const [id] = put(w, "Scan") as [string];
    const store = await w.store();
    const scans = await store.load();
    decide(scans, { [id]: { read: READING } });
    await expect(scans.propertiesOf(id, PATHS.inbox)).rejects.toThrow("who made it");
    w.stamp(id, await scans.propertiesOf(id, PATHS.inbox, by(id, "ai")));
    await change(w, store, { [id]: {} }, by(id, "admin"));
    expect(storedOn(w, id).reading!.by).toBe("admin");
  });

  it("refuses a bank line it can't name", async () => {
    const w = await storeWorld();
    const [id] = put(w, "Scan") as [string];
    const scans = await (await w.store()).load();
    for (const row of [1, 40]) {
      decide(scans, { [id]: { target: { tab: OCTOBER, row } } });
      await expect(scans.propertiesOf(id, PATHS.inbox)).rejects.toThrow("can't be put with that bank line");
    }
  });

  it("refuses decisions that don't fit together with no name in the message", async () => {
    const w = await storeWorld();
    const [a] = put(w, "Example Bakery_€14.00") as [string];
    const scans = await (await w.store()).load();
    decide(scans, { [a]: { discarded: "Private", personalCard: "0007" } });
    const err = await scans.propertiesOf(a, PATHS.personal).catch((e: unknown) => e);
    expect((err as Error).message).toContain("doesn't fit together");
    expect(inspect(err)).not.toMatch(/Bakery|14\.00/);
  });

  it("gives a file that isn't uploaded yet all of its values, and knows it once it's there", async () => {
    const w = await storeWorld();
    put(w, "Scan");
    const store = await w.store();
    const scans = await store.load();
    scans.manifest.entries.push({
      fileId: "gen-form",
      driveName: "Form_MDR.pdf",
      md5: md5Of("form"),
      localPath: "/mac/form.pdf",
      status: "new",
      read: READING,
      mdr: true,
      source: { gmailMessageId: "0a1b", part: 1 },
    });
    const ask = () => scans.propertiesOf("gen-form", PATHS.inbox, by("gen-form", "admin"));
    const properties = await ask();
    expect(readStored(properties).stored).toMatchObject({
      is: "scan",
      email: { gmailMessageId: "0a1b", part: 1 },
      decisions: { record: "missing-receipt-form" },
      reading: { read: READING, by: "admin" },
    });
    // The upload failed, and is tried again.
    expect(await ask()).toEqual(properties);
    await w.fakes.drive.upload({
      id: "gen-form",
      folderId: w.fakes.drive.addPath(PATHS.inbox),
      name: "Form_MDR.pdf",
      bytes: Buffer.from("form"),
      mimeType: "application/pdf",
      properties,
    });
    expect(await ask()).toEqual({});
    expect(entryOf(await store.load(), "gen-form")).toMatchObject({ mdr: true, read: READING });
  });
});

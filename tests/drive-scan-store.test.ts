// DriveScanStore over the fake Drive and sheet: what a load reads, the scans' PDFs on this Mac, and how often Google is
// asked. What a scan's move carries is in drive-scans.test.ts. Synthetic data only.

import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { memoryScanDisk } from "../src/sandbox/fakes/scan-disk";
import { SameFolderNameError } from "../src/shared/google-errors";
import { macScanDisk } from "../src/tools/receipts-inbox/scan-disk";
import type { DriveScanStore } from "../src/tools/receipts-inbox/drive-scan-store";
import { countNotes, type KeptScan, type LoadedScans } from "../src/tools/receipts-inbox/scans";
import {
  changesTo,
  contentMark,
  LATER_VERSION,
  NOTHING_STORED,
  readStored,
  type StoredScan,
} from "../src/tools/receipts-inbox/stored-scan";
import {
  CACHE,
  change,
  chip,
  decide,
  entryOf,
  md5Of,
  moveTo,
  OCTOBER,
  october,
  PATHS,
  READING,
  storeWorld,
  type StoreWorld,
} from "./helpers/scan-store-world";

const notes = (scans: LoadedScans): string[] => scans.notes.map((n) => `${n.fileId}: ${n.kind}`).sort();
const by = (id: string) => new Map([[id, "text" as const]]);
const storedOn = (w: StoreWorld, id: string): StoredScan => readStored(w.file(id).properties!).stored;

describe("load", () => {
  it("lists every receipt folder by the program's names, and takes one that isn't there as empty", async () => {
    const w = await storeWorld();
    const store = await w.store();
    const { manifest, notes: none } = await store.load();
    expect({ manifest, none }).toEqual({ manifest: { entries: [] }, none: [] });
    expect(w.fakes.drive.folders.map((f) => f.name)).not.toContain("Personal cards");

    const waiting = w.put(PATHS.inbox, "Scan 1.pdf");
    const filed = w.put(PATHS.month(10), "Filed.pdf", { appProperties: { receiptMd5: "x" } });
    chip(w, 2, filed);
    const copy = w.put(PATHS.duplicates, "Copy.pdf");
    const own = w.put(PATHS.personal, "Own.pdf");
    const not = w.put(PATHS.notBusiness, "Not.pdf");
    w.stamp(copy, { "scan.v": "1", "scan.onSheet": `06.10.2026|20.00|1|${OCTOBER}` });
    w.stamp(own, { "scan.v": "1", "scan.personalCard": "0007" });
    w.stamp(not, { "scan.v": "1", "scan.discarded": "Private" });
    const scans = await store.load();
    expect(scans.notes).toEqual([]);
    expect(entryOf(scans, waiting)).toEqual({
      fileId: waiting,
      driveName: "Scan 1.pdf",
      md5: md5Of("Scan 1.pdf"),
      localPath: `${CACHE}/${waiting}.pdf`,
      status: "new",
      read: null,
    });
    expect(entryOf(scans, filed)).toMatchObject({
      status: "filed",
      filed: { tab: OCTOBER, row: 2, name: "Filed.pdf" },
    });
    expect(entryOf(scans, copy).onSheet).toEqual({ tab: OCTOBER, row: 3 });
    expect(entryOf(scans, own).personalCard).toBe("0007");
    expect(entryOf(scans, not).discarded).toBe("Private");
  });

  it("reads both folders of a month that has two, also one made since, and knows a move into the older as its own (#683)", async () => {
    const w = await storeWorld();
    const { drive } = w.fakes;
    const filed = w.put(PATHS.month(10), "Filed.pdf", { appProperties: { receiptMd5: "x" } });
    const waiting = w.put(PATHS.inbox, "Scan 1.pdf");
    const store = await w.store();
    await store.load();
    const { parentId, name } = drive.folders.find((f) => f.id === w.file(filed).parents![0])!;
    const newer = await drive.createFolder(parentId, name);
    const { id: later } = drive.putFile(newer, "Later.pdf", Buffer.from("Later"));
    w.file(later).appProperties = { receiptMd5: "y" };
    chip(w, 2, filed);
    chip(w, 3, later);

    const scans = await store.load();
    expect(scans.notes).toEqual([]);
    expect([filed, later].map((id) => entryOf(scans, id).filed?.row)).toEqual([2, 3]);
    decide(scans, { [waiting]: { read: READING } });
    await moveTo(w, waiting, PATHS.month(10), await scans.propertiesOf(waiting, PATHS.month(10), by(waiting)));
    expect(await scans.propertiesOf(waiting, PATHS.month(10), by(waiting))).toEqual({});
  });

  it.each([
    ["Duplicates", PATHS.duplicates],
    ["Personal cards", PATHS.personal],
    ["Not business", PATHS.notBusiness],
  ])("reads both folders when %s is there twice, and a second one since a click found it", async (_, path) => {
    const w = await storeWorld();
    const { drive } = w.fakes;
    w.put(PATHS.inbox, "Scan 1.pdf");
    const older = w.put(path, "Older.pdf");
    const store = await w.store();
    await store.load();
    const { parentId, name } = drive.folders.find((f) => f.id === w.file(older).parents![0])!;
    const { id: newer } = drive.putFile(await drive.createFolder(parentId, name), "Newer.pdf", Buffer.from("Newer"));
    // Another look goes by what was found, as it did. A click looks for itself, and the next look goes by that.
    expect((await store.load()).files.has(newer)).toBe(false);
    await store.forClick({ drive, sheets: w.fakes.sheet("demo-test-copy"), disk: memoryScanDisk(w.fakes.disk) }).load();
    const { files } = await store.load();
    expect([older, newer].map((id) => files.has(id))).toEqual([true, true]);
    expect((await (await w.store()).load()).files.has(newer)).toBe(true);
  });

  it.each([
    ["the inbox", PATHS.inbox],
    ["the year's folder", PATHS.inbox.slice(0, 1)],
  ])("fails when %s is there twice (#683)", async (_, path) => {
    const w = await storeWorld();
    w.put(PATHS.inbox, "Scan 1.pdf");
    const one = w.fakes.drive.addPath(path);
    const { parentId, name } = w.fakes.drive.folders.find((f) => f.id === one)!;
    await w.fakes.drive.createFolder(parentId, name);
    await expect((await w.store()).load()).rejects.toThrow(SameFolderNameError);
  });

  it("takes the day a scan arrived for the order, and the tags the command line put on it", async () => {
    const w = await storeWorld();
    const late = w.put(PATHS.inbox, "A.pdf", { createdTime: "2026-10-09T23:59:00.000Z" });
    const early = w.put(PATHS.inbox, "B.pdf", { createdTime: "2026-10-08T00:01:00.000Z" });
    const unknown = w.put(PATHS.inbox, "0.pdf", { createdTime: undefined });
    w.file(late).appProperties = { gmailMessageId: "0a1b", part: "2" };
    const { manifest, arrived } = await (await w.store()).load();
    expect(manifest.entries.map((e) => e.fileId)).toEqual([early, late, unknown]);
    expect([...arrived].sort(([a], [b]) => (a < b ? -1 : 1))).toEqual(
      [
        [late, { year: 2026, month: 10, day: 9 }],
        [early, { year: 2026, month: 10, day: 8 }],
      ].sort(([a], [b]) => (a! < b! ? -1 : 1)),
    );
    expect(manifest.entries[1]!.source).toEqual({ gmailMessageId: "0a1b", part: 2 });
  });

  it("knows a scan in a month folder by its own mark too, and a combined file from a scan", async () => {
    const w = await storeWorld();
    const marked = w.put(PATHS.month(10), "Marked.pdf");
    w.stamp(marked, { "scan.v": "1", "scan.is": "scan" });
    const combined = w.put(PATHS.month(10), "Whole.pdf", { appProperties: { receiptMd5: "x" } });
    w.stamp(combined, { "scan.v": "1", "scan.is": "combined", "scan.mergedFrom": "gone-1" });
    const invoice = w.put(PATHS.month(10), "Invoice.pdf");
    [marked, combined, invoice].forEach((id, i) => chip(w, i + 2, id));
    const scans = await (await w.store()).load();
    expect(scans.manifest.entries.map((e) => e.fileId)).toEqual([marked]);
    expect(scans.notes).toEqual([]);
  });

  it("holds back a file a newer version changed, by name, and loads the rest", async () => {
    const w = await storeWorld();
    const newer = w.put(PATHS.inbox, "Newer.pdf");
    w.stamp(newer, { "scan.v": "1", "scan.is": "scan", "scan.notOnLine": "x" });
    const other = w.put(PATHS.inbox, "Other.pdf");
    const scans = await (await w.store()).load();
    expect(scans.manifest.entries.map((e) => e.fileId)).toEqual([other]);
    expect(scans.notes).toEqual([{ kind: "later-version", fileId: newer, name: "Newer.pdf" }]);
    expect(countNotes(scans.notes)).toEqual([[LATER_VERSION, 1]]);

    // Nor does a move of it carry anything, whoever asks.
    const entry = { ...entryOf(scans, other), fileId: newer, driveName: "Newer.pdf", md5: md5Of("Newer.pdf") };
    scans.manifest.entries.push({ ...entry, discarded: "Private" });
    await expect(scans.propertiesOf(newer, PATHS.personal)).rejects.toThrow("aren't the ones that were loaded");
  });

  it("takes a reading of other content as none, and keeps the decisions", async () => {
    const w = await storeWorld();
    const id = w.put(PATHS.inbox, "Scan.pdf");
    const content = contentMark(md5Of("Scan.pdf"));
    const stored: StoredScan = {
      ...NOTHING_STORED,
      is: "scan",
      decisions: { personalCard: "0007" },
      reading: { read: READING, by: "text", content },
    };
    w.stamp(id, changesTo(stored, {}));
    const store = await w.store();
    const before = await store.load();
    expect(entryOf(before, id)).toMatchObject({ read: READING, personalCard: "0007" });
    expect(before.readBy).toEqual(by(id));

    w.file(id).md5Checksum = md5Of("A better scan");
    const after = await store.load();
    expect(entryOf(after, id)).toMatchObject({ read: null, personalCard: "0007" });
    expect(after.readBy).toEqual(new Map());
    // The old one is still on the file, and a move leaves it there.
    expect(await after.propertiesOf(id, PATHS.personal)).toEqual({});
    // The same words again are a reading of the new content.
    await change(w, store, { [id]: { read: READING } }, by(id));
    expect(entryOf(await store.load(), id).read).toEqual(READING);
  });

  it("finds a decision's bank line again after a row was added above it, on the Cash tab too", async () => {
    const w = await storeWorld();
    const [a, b, c] = ["A.pdf", "B.pdf", "C.pdf"].map((name) => w.put(PATHS.inbox, name)) as [string, string, string];
    await change(w, await w.store(), {
      [a]: { target: { tab: OCTOBER, row: 6 } },
      [b]: { onSheet: { tab: OCTOBER, row: 3 } },
      [c]: { onSheet: { tab: "Cash", row: 2 } },
    });
    // The second of two equal lines, both times.
    expect(w.file(a).properties!["scan.target"]).toBe(`08.10.2026|3.00|2|${OCTOBER}`);
    expect(w.file(c).properties!["scan.onSheet"]).toBe("09.10.2026|5.00|2|Cash");
    october(w).splice(1, 0, []);
    const scans = await (await w.store()).load();
    expect(entryOf(scans, a).target).toEqual({ tab: OCTOBER, row: 7 });
    expect(entryOf(scans, b).onSheet).toEqual({ tab: OCTOBER, row: 4 });
    expect(entryOf(scans, c).onSheet).toEqual({ tab: "Cash", row: 2 });
  });

  it("keeps a copy out when its bank line is gone, and a move leaves what is stored about it", async () => {
    const w = await storeWorld();
    const id = w.put(PATHS.inbox, "Copy.pdf");
    const store = await w.store();
    await change(w, store, { [id]: { onSheet: { tab: OCTOBER, row: 3 } } });
    october(w).splice(2, 1);
    const scans = await store.load();
    expect(entryOf(scans, id).discarded).toContain("isn't on the sheet");
    expect(notes(scans)).toEqual([`${id}: line-gone`]);
    expect(await scans.propertiesOf(id, PATHS.duplicates)).toEqual({});
    // Decided anew, the old one is over.
    decide(scans, { [id]: { discarded: undefined, personalCard: "0007" } });
    w.stamp(id, await scans.propertiesOf(id, PATHS.personal));
    expect(storedOn(w, id).decisions).toEqual({ personalCard: "0007" });
  });

  it("misses no scan that is filed while it reads: it has its row by then, or is noted as seen twice", async () => {
    for (const when of ["before the inbox is listed", "after it"] as const) {
      const w = await storeWorld();
      const id = w.put(PATHS.inbox, "Scan.pdf");
      const october = w.fakes.drive.addPath(PATHS.month(10));
      const inbox = w.fakes.drive.addPath(PATHS.inbox);
      const file = async () => {
        chip(w, 2, id);
        const appProperties = { receiptMd5: "x" };
        await w.fakes.drive.moveFile(id, { from: inbox, to: october, name: "Filed.pdf", appProperties });
      };
      const store = await w.store((drive) => ({
        listFiles: async (folderId) => {
          if (folderId === inbox && when === "before the inbox is listed") await file();
          const files = await drive.listFiles(folderId);
          if (folderId === inbox && when === "after it") await file();
          return files;
        },
      }));
      const scans = await store.load();
      expect(new Set(notes(scans))).toEqual(new Set(when === "after it" ? [`${id}: listed-twice`] : []));
      expect(scans.manifest.entries.map((e) => e.status)).toEqual(when === "after it" ? [] : ["filed"]);
    }
  });

  it("loadInbox lists the inbox only, and what a scan of it carries leaves the links it can't see", async () => {
    const w = await storeWorld();
    const kept = w.put(PATHS.month(10), "Kept.pdf", { appProperties: { receiptMd5: "x" } });
    chip(w, 2, kept);
    const copy = w.put(PATHS.inbox, "Copy.pdf");
    const store = await w.store();
    await change(w, store, { [copy]: { duplicateOf: "Kept.pdf" } });
    w.calls();
    const inbox = await store.loadInbox();
    expect(w.calls()["drive.listFiles"]).toBe(1);
    expect(inbox.manifest.entries.map((e) => e.fileId)).toEqual([copy]);
    entryOf(inbox, copy).read = READING;
    w.stamp(copy, await inbox.propertiesOf(copy, PATHS.inbox, by(copy)));
    expect(storedOn(w, copy)).toMatchObject({ decisions: { duplicateOf: kept }, reading: { read: READING } });
    expect(entryOf(await store.load(), copy).duplicateOf).toBe("Kept.pdf");
  });
});

describe("fileOutside", () => {
  /** A PDF in a folder of a year that is over, which no load lists. */
  async function lastYears() {
    const w = await storeWorld();
    const id = w.put(["2025 Demo Finances", "Demo test", "(12) December 2025 Receipts"], "Last year.pdf");
    const store = await w.store();
    expect((await store.load()).files.has(id)).toBe(false);
    w.calls();
    return { w, id, store };
  }
  /** The file, which a copy can name. */
  async function there(store: DriveScanStore, id: string): Promise<KeptScan> {
    const found = await store.fileOutside(id);
    if (typeof found === "string") throw new Error(`It can't be named: ${found}`);
    return found;
  }

  it("gives a file that no load lists, with one read of it, and says that it is as it was until it is gone", async () => {
    const { w, id, store } = await lastYears();
    const before = structuredClone(w.file(id));
    const kept = await there(store, id);
    expect([kept.fileId, w.calls()]).toEqual([id, { "drive.getFile": 1 }]);
    expect(await kept.in.isAsLoaded(id)).toBe(true);
    expect(w.file(id)).toEqual(before);
    w.fakes.drive.trash.add(id);
    expect([await kept.in.isAsLoaded(id), await store.fileOutside(id)]).toEqual([false, "gone"]);
  });

  it.each([
    ["a later version saved", { "scan.v": "2" }, "later-version"],
    ["was set aside as a copy", { "scan.v": "1", "scan.duplicateOf": "another-file" }, "set-aside"],
    ["was set aside for another reason", { "scan.v": "1", "scan.discarded": "Not a receipt" }, "set-aside"],
  ])("gives none that %s, also when that was since it was given", async (_, properties, why) => {
    const { w, id, store } = await lastYears();
    const kept = await there(store, id);
    Object.assign(w.file(id), { properties });
    expect([await kept.in.isAsLoaded(id), await store.fileOutside(id)]).toEqual([false, why]);
  });

  it("says that one with other content isn't as it was, and that one somebody moved or renamed is", async () => {
    const { w, id, store } = await lastYears();
    const kept = await there(store, id);
    const folderId = w.fakes.drive.addPath(["Somewhere"]);
    Object.assign(w.file(id), { name: "Renamed.pdf", folderId, parents: [folderId] });
    expect(await kept.in.isAsLoaded(id)).toBe(true);
    w.file(id).md5Checksum = md5Of("Another receipt");
    expect(await kept.in.isAsLoaded(id)).toBe(false);
  });

  it("gives none for a file that isn't there, and takes Google's silence for no answer", async () => {
    const { w, id, store } = await lastYears();
    expect(await store.fileOutside("no-such-file")).toBe("gone");
    const down = await w.store(() => ({ getFile: () => Promise.reject(new Error("Google is down")) }));
    await expect(down.fileOutside(id)).rejects.toThrow("Google is down");
  });
});

describe("localFile", () => {
  const roots: string[] = [];
  afterEach(() => {
    for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
  });

  it("downloads a scan once, under its file ID, and again when its content changed", async () => {
    const w = await storeWorld();
    const id = w.put(PATHS.inbox, "Scan.pdf", {}, "first");
    const store = await w.store();
    const [entry] = (await store.load()).manifest.entries;
    w.calls();
    const path = await store.localFile(entry!);
    expect(path).toBe(`${CACHE}/${id}.pdf`);
    expect(path).toBe(entry!.localPath);
    await store.localFile(entry!);
    await (await w.store()).localFile(entry!);
    expect(w.calls()["drive.download"]).toBe(1);

    w.fakes.drive.bytes.set(id, Buffer.from("second"));
    w.file(id).md5Checksum = md5Of("second");
    // The entry of the load before is of a receipt that isn't there any more, but its copy still is.
    await store.localFile(entry!);
    const [now] = (await store.load()).manifest.entries;
    await store.localFile(now!);
    expect(w.calls()["drive.download"]).toBe(1);
    expect(Buffer.from(await w.fakes.disk.readFile(path)).toString()).toBe("second");
    expect([...w.fakes.disk.files.keys()]).toEqual([path]);
  });

  it("never gives a download that was cut short or stopped, keeps the copy there was, and tries again", async () => {
    const w = await storeWorld();
    const id = w.put(PATHS.inbox, "Scan.pdf", {}, "first");
    let how: "whole" | "cut" | "stopped" = "whole";
    const store = await w.store((drive) => ({
      download: async (fileId, path) => {
        if (how === "whole") return drive.download(fileId, path);
        await w.fakes.disk.writeFile(path, Buffer.from("sec"));
        if (how === "stopped") throw new Error("The connection was lost");
      },
    }));
    const [first] = (await store.load()).manifest.entries;
    const path = await store.localFile(first!);
    w.fakes.drive.bytes.set(id, Buffer.from("second"));
    w.file(id).md5Checksum = md5Of("second");
    const [second] = (await store.load()).manifest.entries;
    how = "cut";
    await expect(store.localFile(second!)).rejects.toThrow("didn't arrive whole");
    how = "stopped";
    await expect(store.localFile(second!)).rejects.toThrow("connection was lost");
    expect(Buffer.from(await w.fakes.disk.readFile(path)).toString()).toBe("first");
    expect([...w.fakes.disk.files.keys()]).toEqual([path]);
    how = "whole";
    expect(await store.localFile(second!)).toBe(path);
  });

  it("asked twice at once downloads once, and two stores never give out a file that is still arriving", async () => {
    const w = await storeWorld();
    w.put(PATHS.inbox, "Scan.pdf");
    const pause = () => new Promise((resolve) => setTimeout(resolve, 2));
    let turn = 0;
    // As the wrapper does: the file is opened empty, then the bytes arrive.
    const slow = () =>
      w.store((drive) => ({
        download: async (fileId, path) => {
          const waits = turn++ === 0 ? 1 : 4;
          for (let i = 0; i < waits; i++) await pause();
          await w.fakes.disk.writeFile(path, new Uint8Array());
          for (let i = 0; i < waits; i++) await pause();
          await drive.download(fileId, path);
        },
      }));
    const [one, two] = [await slow(), await slow()];
    const [entry] = (await one.load()).manifest.entries;
    w.calls();
    const asked = [one.localFile(entry!), one.localFile(entry!), two.localFile(entry!)];
    const path = await Promise.race(asked);
    let done = false;
    const all = Promise.all(asked).then(() => (done = true));
    while (!done) {
      expect((await w.fakes.disk.readFile(path)).length).toBe("Scan.pdf".length);
      await pause();
    }
    await all;
    expect(w.calls()["drive.download"]).toBe(2);
    // Asked again later, it is looked at again.
    await one.localFile(entry!);
    expect(w.calls()).toEqual({});
  });

  it("keeps the PDFs for this user only, on the real disk, and tightens a folder that is open to others", async () => {
    const root = mkdtempSync(join(tmpdir(), "scan-disk-"));
    roots.push(root);
    const w = await storeWorld();
    const bytes = Buffer.from("Scan.pdf");
    const id = w.put(PATHS.inbox, "Scan.pdf");
    const [entry] = (await (await w.store()).load()).manifest.entries;
    const mode = (path: string) => (statSync(path).mode & 0o777).toString(8);
    const onMac = (localDir: string) =>
      w.store((drive) => ({ ...drive, download: async (_id, path) => writeFile(path, bytes) }), {
        disk: macScanDisk,
        localDir,
      });

    const made = join(root, "new", "receipts");
    const path = await (await onMac(made)).localFile(entry!);
    expect([path, mode(made), mode(path)]).toEqual([join(made, `${id}.pdf`), "700", "600"]);
    expect(readdirSync(made)).toEqual([`${id}.pdf`]);

    const open = join(root, "open");
    mkdirSync(open);
    chmodSync(open, 0o755);
    await (await onMac(open)).localFile(entry!);
    expect(mode(open)).toBe("700");

    // Through a link the receipts would go somewhere else.
    symlinkSync(root, join(root, "link"));
    await expect((await onMac(join(root, "link"))).localFile(entry!)).rejects.toThrow("ENOTDIR");
    expect(existsSync(join(root, `${id}.pdf`))).toBe(false);

    // A copy that is there is closed again too, with its folder.
    chmodSync(made, 0o755);
    chmodSync(path, 0o644);
    await (await onMac(made)).localFile(entry!);
    expect([mode(made), mode(path)]).toEqual(["700", "600"]);
  });

  it("replaces a link in the copy's place, and leaves a folder there as it is", async () => {
    const root = mkdtempSync(join(tmpdir(), "scan-disk-"));
    roots.push(root);
    const outside = join(root, "outside.pdf");
    writeFileSync(outside, "the same");
    for (const put of [(path: string) => symlinkSync(outside, path), (path: string) => mkdirSync(path, 0o755)]) {
      const dir = mkdtempSync(join(root, "receipts-"));
      const path = join(dir, "a.pdf");
      put(path);
      expect(await macScanDisk.read(path)).toBeNull();
      const part = await macScanDisk.make(path);
      writeFileSync(part, "arrived");
      if (statSync(path).isDirectory()) {
        await expect(macScanDisk.rename(part, path)).rejects.toThrow();
        expect(statSync(path).mode & 0o777).toBe(0o755);
      } else {
        await macScanDisk.rename(part, path);
        expect(Buffer.from((await macScanDisk.read(path))!).toString()).toBe("arrived");
      }
      await macScanDisk.remove(part);
    }
    expect(readFileSync(outside, "utf8")).toBe("the same");
  });

  it("removes what a crash left of a download at the next one, and nothing that is still arriving", async () => {
    const dir = mkdtempSync(join(tmpdir(), "scan-disk-"));
    roots.push(dir);
    const arriving = await macScanDisk.make(join(dir, "a.pdf"));
    /** As one is named that this process, or another, was filling. */
    const partOf = (pid: number) => `.b.pdf.${pid}-0123456789ab.part`;
    // No process has the highest number there can be. The first one always runs.
    const names = { crashed: partOf(process.pid), gone: partOf(2 ** 31 - 1), running: partOf(1), other: "notes.part" };
    for (const name of Object.values(names)) writeFileSync(join(dir, name), "x");
    const next = await macScanDisk.make(join(dir, "c.pdf"));
    expect(readdirSync(dir).sort()).toEqual(
      [arriving, next, names.running, names.other].map((p) => basename(p)).sort(),
    );
    await macScanDisk.remove(arriving);
    await macScanDisk.remove(next);
  });
});

describe("how often Google is asked, with 12 month folders and 300 files", () => {
  it("a load lists each folder once, whatever is in it, and a move asks only about its own file", async () => {
    const w = await storeWorld();
    for (let i = 0; i < 300; i++) w.put(i < 30 ? PATHS.inbox : PATHS.month((i % 12) + 1), `Scan ${i}.pdf`);
    for (const path of [PATHS.duplicates, PATHS.personal, PATHS.notBusiness]) w.fakes.drive.addPath(path);
    const store = await w.store();
    w.calls();
    await store.load();
    // The year's folder, the test folder and 16 folders in it, each found once.
    const each = { "drive.findFolders": 12, "drive.listFiles": 16, "sheet.listTabs": 1, "sheet.readTabs": 1 };
    expect(w.calls()).toEqual({ ...each, "drive.findFolder": 3, "drive.findFolders": 12 + 3 });
    // Another Mac may have made a month's second folder since, so those are looked for again (#683).
    const scans = await store.load();
    expect(w.calls()).toEqual(each);

    const [first] = scans.manifest.entries.filter((e) => e.status === "new");
    first!.discarded = "Private";
    await scans.propertiesOf(first!.fileId, PATHS.notBusiness);
    expect(w.calls()).toEqual({ "drive.getFile": 1 });
  });

  it("the inbox is listed by itself, and then the other 15 folders side by side", async () => {
    const w = await storeWorld();
    for (let i = 1; i <= 12; i++) w.put(PATHS.month(i), `Scan ${i}.pdf`);
    for (const path of [PATHS.inbox, PATHS.duplicates, PATHS.personal, PATHS.notBusiness]) w.fakes.drive.addPath(path);
    let now = 0;
    const together: number[] = [];
    const store = await w.store((drive) => ({
      listFiles: async (id) => {
        together.push(++now);
        await new Promise((resolve) => setTimeout(resolve, 5));
        now--;
        return drive.listFiles(id);
      },
    }));
    await store.load();
    expect(together).toEqual([1, ...Array.from({ length: 15 }, (_, i) => i + 1)]);
  });
});

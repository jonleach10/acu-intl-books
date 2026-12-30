// The fake Drive's files (#59 P0 review, Spec 1 and Bugs 2). The plan's fakes bullet for #59 P0 lists, for `FakeInboxDrive`: "`properties` on
// every file; ... `findAnywhereByAppProperty`; `parents`". The wrapper asks Drive for both (`FILE_FIELDS`) and
// `toDriveFile` returns `properties` on every file (empty when it has none) and `parents` when Drive gives them.
// A drive-wide find is only useful when each hit says which folder it is in, so the fake's files must say so too.
// Synthetic data only.

import { describe, expect, it } from "vitest";
import { MemoryDisk } from "../src/sandbox/fakes/disk";
import { FakeInboxDrive } from "../src/sandbox/fakes/drive";

describe("the fake Drive's files carry parents and properties, as the wrapper's do", () => {
  it("a file found anywhere in the drive names its folder in parents", async () => {
    const drive = new FakeInboxDrive();
    const inbox = drive.addPath(["2026 Demo Finances", "Demo scans"]);
    const june = drive.addPath(["2026 Demo Finances", "(6) June 2026 Receipts"]);
    drive.addFile(inbox, "Example Shop email.pdf", { gmailMessageId: "m-1", part: "1" });
    drive.addFile(june, "Example Shop_€12.50_02.06.2026.pdf", { gmailMessageId: "m-2", part: "1" });

    const [found] = await drive.findAnywhereByAppProperty("gmailMessageId", "m-2");

    expect(found!.name).toBe("Example Shop_€12.50_02.06.2026.pdf");
    expect(found!.parents).toEqual([june]);
  });

  it("a moved file's parents follow it to the new folder", async () => {
    const drive = new FakeInboxDrive();
    const inbox = drive.addPath(["2026 Demo Finances", "Demo scans"]);
    const dupes = drive.addPath(["2026 Demo Finances", "Duplicates"]);
    drive.addScan(inbox, "scan-1", "Scan 0001.pdf", "m1");

    const moved = await drive.moveFile("scan-1", { from: inbox, to: dupes, name: "Scan 0001.pdf" });

    expect(moved.parents).toEqual([dupes]);
    expect((await drive.getFile("scan-1")).parents).toEqual([dupes]);
  });

  it("an uploaded file's parents are the folder it was uploaded to", async () => {
    const disk = new MemoryDisk();
    disk.writeFileSync("/demo/scan.pdf", new TextEncoder().encode("%PDF-1.4 demo"));
    const drive = new FakeInboxDrive(disk);
    const inbox = drive.addPath(["2026 Demo Finances", "Demo scans"]);

    const file = await drive.upload({
      folderId: inbox,
      name: "Scan 0002.pdf",
      localPath: "/demo/scan.pdf",
      mimeType: "application/pdf",
    });

    expect(file.parents).toEqual([inbox]);
  });

  it("a scan nobody set a property on holds empty properties, as a file the wrapper returns does", async () => {
    const drive = new FakeInboxDrive();
    const inbox = drive.addPath(["2026 Demo Finances", "Demo scans"]);
    drive.addScan(inbox, "scan-1", "Scan 0001.pdf", "m1");

    expect((await drive.getFile("scan-1")).properties).toEqual({});
    expect((await drive.listFiles(inbox))[0]!.properties).toEqual({});
  });
});

// The Google stand-in's files.list evaluates Drive's query over these (#252).
describe("entries: everything the fake Drive holds, as Drive lists it", () => {
  it("lists folders first with the folder type and their parent, then files with their folder", () => {
    const drive = new FakeInboxDrive();
    const year = drive.addPath(["2026 Demo Finances"]);
    const inbox = drive.addPath(["2026 Demo Finances", "Demo scans"]);
    drive.addScan(inbox, "scan-1", "Scan 0001.pdf", "m1");

    expect(drive.entries()).toEqual([
      expect.objectContaining({ id: year, name: "2026 Demo Finances", parents: [drive.driveId], mimeType: FOLDER }),
      expect.objectContaining({ id: inbox, name: "Demo scans", parents: [year], mimeType: FOLDER }),
      expect.objectContaining({ id: "scan-1", parents: [inbox], md5Checksum: "m1", mimeType: "application/pdf" }),
    ]);
    expect(drive.entries()[2]).not.toHaveProperty("folderId");
  });

  it("gives copies, so a change to what it lists changes nothing the fake holds", () => {
    const drive = new FakeInboxDrive();
    const inbox = drive.addPath(["Demo scans"]);
    drive.addFile(inbox, "a.pdf", { receiptMd5: "m1" });

    const listed = drive.entries()[1]!;
    listed.name = "changed.pdf";
    listed.appProperties.receiptMd5 = "changed";
    listed.properties!.x = "1";

    expect(drive.files[0]).toMatchObject({ name: "a.pdf", appProperties: { receiptMd5: "m1" }, properties: {} });
  });

  it("a new spreadsheet's one tab has no dropdown, as Google's hasn't", async () => {
    const drive = new FakeInboxDrive();
    const id = await drive.createSpreadsheet(drive.driveId, "Demo finances");
    const sheet = drive.spreadsheets.sheet(id);

    expect(sheet.titles()).toEqual(["Sheet1"]);
    expect(await sheet.readValidation("Sheet1")).toEqual({ options: [], ranges: [] });
  });
});

const FOLDER = "application/vnd.google-apps.folder";

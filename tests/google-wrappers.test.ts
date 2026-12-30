// The real Google wrappers (src/shared/google/) run against the Google stand-in: their queries, fields, paging,
// uploads, downloads, chip batching and 429 retries go through googleapis to a loopback server over the fakes, and the
// test network guard refuses anything that would leave. Each wrapper method runs here at least once. The stand-in's
// page limit is 2, so every list pages. Synthetic data only.

import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { OAuth2Client } from "google-auth-library";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { cell } from "../src/sandbox/fakes/sheets";
import { IdTakenError } from "../src/shared/google-errors";
import { googleClients } from "../src/shared/google/clients";
import { SharedDrive, signedInAs } from "../src/shared/google/drive";
import { Gmail } from "../src/shared/google/gmail";
import { Sheets } from "../src/shared/google/sheets";
import { startGoogleStandIn, type GoogleStandIn } from "./google-stand-in";

const FOLDER = "application/vnd.google-apps.folder";
const SPREADSHEET = "application/vnd.google-apps.spreadsheet";

let standIn: GoogleStandIn;
let auth: OAuth2Client;
beforeEach(async () => {
  standIn = await startGoogleStandIn({ driveName: "Demo drive", pageLimit: 2 });
  auth = new OAuth2Client({ clientId: "stand-in", clientSecret: "stand-in" });
  auth.setCredentials({ access_token: "stand-in-token", expiry_date: Date.now() + 3_600_000 });
});
afterEach(async () => {
  expect(standIn.refused, "the stand-in refused a call").toEqual([]);
  await standIn.stop();
});

const tmp = () => mkdtempSync(join(tmpdir(), "google-wrappers-"));

describe("SharedDrive and signedInAs on the stand-in", () => {
  const open = () => SharedDrive.open(auth, "Demo drive", standIn.target);

  it("signedInAs names the account from Drive's about", async () => {
    expect(await signedInAs(auth, standIn.target)).toBe("Demo admin (admin@example.org)");
  });

  it("open finds the shared drive by its exact name, and refuses one it can't see", async () => {
    const drive = await open();
    expect([drive.driveId, drive.name]).toEqual([standIn.drive.driveId, "Demo drive"]);
    await expect(SharedDrive.open(auth, "Other drive", standIn.target)).rejects.toThrow(
      'No shared drive named "Other drive" is visible to this account',
    );
  });

  it("resolveFolderPath walks and makes folders; findFolder and createFolder with a given ID", async () => {
    const drive = await open();
    standIn.drive.addPath(["2026 Demo Finances"]);
    const month = await drive.resolveFolderPath(["2026 Demo Finances", "(1) January 2026 Receipts"], { create: true });
    expect(standIn.drive.folders.find((f) => f.id === month)?.name).toBe("(1) January 2026 Receipts");
    await expect(drive.resolveFolderPath(["2026 Demo Finances", "Missing"])).rejects.toThrow(
      'Folder "Missing" not found',
    );

    const [id] = await drive.generateIds(1);
    expect(await drive.createFolder(month, "Duplicates", id)).toBe(id);
    // Told from any other 409, for a folder and for a file.
    await expect(drive.createFolder(month, "Duplicates", id)).rejects.toThrow(IdTakenError);
    const file = { id: "gen-twice", folderId: month, name: "a.txt", mimeType: "text/plain", bytes: Buffer.from("a") };
    await drive.upload(file);
    await expect(drive.upload(file)).rejects.toThrow(IdTakenError);
    expect(await drive.findFolder(month, "Duplicates")).toBe(id);
    expect(await drive.findFolder(month, "Nothing here")).toBeNull();
  });

  it("findFolders gives every folder of a name in a parent, the oldest first, and by ID when made at once", async () => {
    const drive = await open();
    const parent = standIn.drive.addPath(["Demo tool"]);
    const made = (id: string, time: string, name = "Problem reports", parentId = parent) =>
      standIn.drive.folders.push({ id, parentId, name, createdTime: `2026-11-01T10:00:${time}Z` });
    made("newest", "02.000");
    made("b-same", "01.000");
    made("a-same", "01.000");
    made("oldest", "00.999");
    made("other-name", "00.000", "Old reports");
    made("other-parent", "00.000", "Problem reports", standIn.drive.driveId);

    expect(await drive.findFolders(parent, "Problem reports")).toEqual(["oldest", "a-same", "b-same", "newest"]);
    expect(await drive.findFolders(parent, "Nothing here")).toEqual([]);
    // The stand-in answers every field, and Google only those asked for.
    const asked = new URLSearchParams(standIn.requests.at(-1)!.query).get("fields")!;
    expect(asked.match(/\bcreatedTime\b/g)).toHaveLength(1);
  });

  it("generateIds gives as many IDs as asked", async () => {
    expect(await (await open()).generateIds(3)).toEqual(["gen1", "gen2", "gen3"]);
  });

  it("createSpreadsheet, findSpreadsheet and parentOf", async () => {
    const drive = await open();
    const tool = standIn.drive.addPath(["Demo tool"]);
    const id = await drive.createSpreadsheet(tool, "Demo log 2026");
    expect(await drive.findSpreadsheet(tool, "Demo log 2026")).toBe(id);
    expect(await drive.findSpreadsheet(tool, "Other log")).toBeNull();
    expect(await drive.parentOf(id)).toBe(tool);
    // Google gives a new spreadsheet one tab; so does the fake.
    expect(standIn.spreadsheets.sheet(id).titles()).toEqual(["Sheet1"]);
  });

  it("driveOf asks for a file's shared drive, and is null for a file in a My Drive", async () => {
    const drive = await open();
    const id = await drive.createSpreadsheet(standIn.drive.addPath(["Demo tool"]), "Demo settings");
    expect(await drive.driveOf(id)).toBe(standIn.drive.driveId);
    expect(standIn.requests.at(-1)).toMatchObject({
      method: "GET",
      path: `/drive/v3/files/${id}`,
      query: "supportsAllDrives=true&fields=driveId",
    });

    const mine = await startGoogleStandIn({ space: "my-drive" });
    try {
      const file = await mine.drive.createSpreadsheet(mine.drive.addPath(["Demo finances"]), "Demo settings");
      const top = await SharedDrive.openMyDriveFolder(auth, "Demo finances", mine.target);
      expect(await top.driveOf(file)).toBeNull();
    } finally {
      await mine.stop();
    }
  });

  it("listFileNames and listFiles page through a folder; listFiles leaves folders out", async () => {
    const drive = await open();
    const inbox = standIn.drive.addPath(["Demo scans"]);
    standIn.drive.addPath(["Demo scans", "Old"]);
    for (const n of [1, 2, 3]) standIn.drive.addScan(inbox, `scan-${n}`, `Scan 000${n}.pdf`, `md5-${n}`);

    expect(await drive.listFileNames(inbox)).toEqual(["Old", "Scan 0001.pdf", "Scan 0002.pdf", "Scan 0003.pdf"]);
    const files = await drive.listFiles(inbox);
    expect(files.map((f) => [f.id, f.md5Checksum, f.mimeType, f.parents])).toEqual([
      ["scan-1", "md5-1", "application/pdf", [inbox]],
      ["scan-2", "md5-2", "application/pdf", [inbox]],
      ["scan-3", "md5-3", "application/pdf", [inbox]],
    ]);
    const listed = standIn.requests.filter((r) => r.path === "/drive/v3/files" && r.method === "GET");
    expect(listed.length).toBeGreaterThanOrEqual(4); // two pages each
  });

  it("asks Drive when each file arrived, in a listing and by its ID, and a move keeps the time", async () => {
    const drive = await open();
    const inbox = standIn.drive.addPath(["Demo scans"]);
    const month = standIn.drive.addPath(["(1) January 2026 Receipts"]);
    standIn.drive.now = () => new Date("2026-01-05T23:30:00.000Z");
    standIn.drive.addScan(inbox, "scan-1", "Scan 0001.pdf", "md5-1");

    const [listed] = await drive.listFiles(inbox);
    const moved = await drive.moveFile("scan-1", { from: inbox, to: month, name: "Scan 0001.pdf" });
    for (const file of [listed!, moved, await drive.getFile("scan-1")])
      expect(file.createdTime).toBe("2026-01-05T23:30:00.000Z");
    // The stand-in answers every field, and Google only those asked for.
    const fields = standIn.requests
      .filter((r) => r.path.startsWith("/drive/v3/files"))
      .map((r) => new URLSearchParams(r.query).get("fields")!);
    expect(fields).toHaveLength(3);
    for (const asked of fields) expect(asked).toMatch(/\bcreatedTime\b/);
  });

  it("upload sends a file's bytes to the stand-in with its given ID and properties; download brings them back", async () => {
    const drive = await open();
    const month = standIn.drive.addPath(["(1) January 2026 Receipts"]);
    const dir = tmp();
    const local = join(dir, "receipt.pdf");
    const bytes = Buffer.from("%PDF-1.4 demo receipt\n");
    writeFileSync(local, bytes);

    const uploaded = await drive.upload({
      id: "gen-upload",
      folderId: month,
      name: "Demo Shop_€12.50_02.01.2026.pdf",
      localPath: local,
      mimeType: "application/pdf",
      appProperties: { receiptMd5: "demo" },
      properties: { decision: "none" },
    });

    expect(uploaded).toMatchObject({
      id: "gen-upload",
      name: "Demo Shop_€12.50_02.01.2026.pdf",
      appProperties: { receiptMd5: "demo" },
      properties: { decision: "none" },
      parents: [month],
      md5Checksum: createHash("md5").update(bytes).digest("hex"),
      mimeType: "application/pdf",
    });
    expect(standIn.requests.some((r) => r.path === "/upload/drive/v3/files")).toBe(true);

    const back = join(dir, "back.pdf");
    await drive.download("gen-upload", back);
    expect(readFileSync(back)).toEqual(bytes);
  });

  it("upload of a local file that isn't there fails as an ordinary error, before Google is asked anything", async () => {
    const drive = await open();
    const month = standIn.drive.addPath(["(1) January 2026 Receipts"]);
    const asked = standIn.requests.length;
    const gone = { folderId: month, name: "a.pdf", localPath: join(tmp(), "gone.pdf"), mimeType: "application/pdf" };
    await expect(drive.upload(gone)).rejects.toThrow(/ENOENT/);
    expect(standIn.requests).toHaveLength(asked);
    expect(standIn.drive.files).toEqual([]);
  });

  it("moveFile moves and renames in one update, keeping the ID; setProperties merges", async () => {
    const drive = await open();
    const inbox = standIn.drive.addPath(["Demo scans"]);
    const month = standIn.drive.addPath(["(1) January 2026 Receipts"]);
    standIn.drive.addScan(inbox, "scan-1", "Scan 0001.pdf", "md5-1");

    const moved = await drive.moveFile("scan-1", {
      from: inbox,
      to: month,
      name: "Demo Shop_€13.00_05.01.2026.pdf",
      appProperties: { receiptMd5: "md5-1" },
      properties: { filedBy: "demo" },
    });
    expect(moved).toMatchObject({ id: "scan-1", name: "Demo Shop_€13.00_05.01.2026.pdf", parents: [month] });
    expect(standIn.drive.moves).toHaveLength(1);

    const set = await drive.setProperties("scan-1", { decision: "keep" });
    expect(set.properties).toEqual({ filedBy: "demo", decision: "keep" });
  });

  it("gives a file's properties whole, in whatever order Drive has them that time: the next look has another", async () => {
    const drive = await open();
    const { id } = standIn.drive.addFile(standIn.drive.addPath(["A"]), "one.pdf", { a: "1", b: "2", c: "3" });
    await drive.setProperties(id, { x: "1", y: "2", z: "3" });
    const looks = await Promise.all(Array.from({ length: 8 }, () => drive.getFile(id)));
    const orders = (of: "properties" | "appProperties") => new Set(looks.map((f) => Object.keys(f[of]!).join()));
    for (const of of ["properties", "appProperties"] as const) {
      expect(orders(of).size).toBeGreaterThan(1);
      for (const look of looks) expect(look[of]).toEqual(looks[0]![of]);
    }
  });

  it("findByAppProperty, findAnywhereByAppProperty, findAnyByMimeType and getFile", async () => {
    const drive = await open();
    const a = standIn.drive.addPath(["A"]);
    const b = standIn.drive.addPath(["B"]);
    standIn.drive.addFile(a, "one.pdf", { gmailMessageId: "m-1" });
    standIn.drive.addFile(b, "two.pdf", { gmailMessageId: "m-1" });
    standIn.drive.addFile(b, "three.pdf", { gmailMessageId: "m-2" });
    standIn.drive.addScan(b, "scan-9", "Scan 0009.pdf", "md5-9");

    expect((await drive.findByAppProperty(b, "gmailMessageId", "m-1")).map((f) => f.name)).toEqual(["two.pdf"]);
    expect((await drive.findAnywhereByAppProperty("gmailMessageId", "m-1")).map((f) => f.name)).toEqual([
      "one.pdf",
      "two.pdf",
    ]);
    expect((await drive.findAnyByMimeType("application/pdf"))?.id).toBe("scan-9");
    expect(await drive.findAnyByMimeType(SPREADSHEET)).toBeNull();
    expect(await drive.getFile("scan-9")).toMatchObject({ name: "Scan 0009.pdf", parents: [b] });
    expect((await drive.getFile(a)).mimeType).toBe(FOLDER);
    await expect(drive.getFile("missing")).rejects.toThrow("File not found: missing.");
  });

  it("listPermissions pages through the grants, direct and inherited", async () => {
    const drive = await open();
    const folder = standIn.drive.addPath(["Shared folder"]);
    const grant = (id: string, email: string) => ({
      id,
      type: "user",
      role: "reader",
      deleted: false,
      inherited: false,
      emailAddress: email,
    });
    standIn.drive.permissions.set(standIn.drive.driveId, [
      grant("p1", "admin@example.org"),
      grant("p2", "support@example.org"),
    ]);
    standIn.drive.permissions.set(folder, [grant("p3", "finance@example.org")]);

    const listed = await drive.listPermissions(folder);
    expect(listed.map((p) => [p.id, p.emailAddress, p.inherited])).toEqual([
      ["p1", "admin@example.org", true],
      ["p2", "support@example.org", true],
      ["p3", "finance@example.org", false],
    ]);
  });
});

describe("Sheets on the stand-in", () => {
  const open = (id = "demo-sheet", waits: number[] = []) =>
    new Sheets(auth, id, googleClients(auth, standIn.target).sheets, async (ms) => void waits.push(ms));

  beforeEach(async () => {
    const sheet = standIn.spreadsheets.add("demo-sheet");
    await sheet.addMonth("(1) January 2026", [
      [cell("05.01.2026"), cell("Demo Bank"), cell("€4.40", 4.4), cell("Bank Fees"), cell(""), cell("")],
      [
        cell("06.01.2026"),
        cell("Demo Books"),
        cell("€13.00", 13),
        cell(""),
        cell(""),
        cell("x", { links: ["https://example.org/r"] }),
      ],
    ]);
    await sheet.addTab("Hidden notes", [[cell("note")]], { hidden: true });
  });

  it("listTabs and getTab", async () => {
    const sheets = open();
    expect((await sheets.listTabs()).map((t) => [t.title, t.hidden])).toEqual([
      ["(1) January 2026", false],
      ["Hidden notes", true],
    ]);
    expect((await sheets.getTab("Hidden notes")).index).toBe(1);
    await expect(sheets.getTab("Nope")).rejects.toThrow('No tab named "Nope"');
  });

  it("readCells reads a whole tab and an A1 range, with numbers and links", async () => {
    const sheets = open();
    const whole = await sheets.readCells("(1) January 2026");
    expect(whole[1]!.map((c) => c.text)).toEqual(["05.01.2026", "Demo Bank", "€4.40", "Bank Fees", "", "", ""]);
    expect(whole[1]![2]!.numberValue).toBe(4.4);
    expect(whole[2]![5]!.links).toEqual(["https://example.org/r"]);
    const range = await sheets.readCells("(1) January 2026", "B2:C3");
    expect(range.map((r) => r.map((c) => c.text))).toEqual([
      ["Demo Bank", "€4.40"],
      ["Demo Books", "€13.00"],
    ]);
  });

  it("contents reads every tab's text, a range of one tab, and none for a tab that isn't there", async () => {
    const sheets = open();
    const whole = await sheets.contents();
    expect(whole.map((t) => [t.tab.title, t.tab.hidden, t.unseen])).toEqual([
      ["(1) January 2026", false, false],
      ["Hidden notes", true, false],
    ]);
    expect(whole[0]!.rows[1]).toEqual(["05.01.2026", "Demo Bank", "€4.40", "Bank Fees", "", "", ""]);
    expect(whole[1]!.rows).toEqual([["note"]]);

    const [top, ...rest] = await sheets.contents({ title: "(1) January 2026", a1Range: "1:2" });
    expect(rest).toEqual([]);
    expect(top!.tab).toEqual((await sheets.listTabs())[0]);
    expect(top!.rows.map((r) => r[1])).toEqual(["Vendor", "Demo Bank"]);

    const before = standIn.requests.length;
    expect(await sheets.contents({ title: "Nope", a1Range: "1:2" })).toEqual([]);
    expect(standIn.requests).toHaveLength(before + 1);
  });

  it("contents passes on any other failure, so a spreadsheet that can't be read is never taken for an empty one", async () => {
    await expect(open("not-there").contents({ title: "Log", a1Range: "1:2" })).rejects.toMatchObject({ status: 404 });
    await expect(open("not-there").contents()).rejects.toMatchObject({ status: 404 });
  });

  it("readValidation reads a column's dropdown", async () => {
    const v = await open().readValidation("(1) January 2026", 3);
    expect(v.options).toContain("Bank Fees");
    expect(v.ranges).toEqual([{ startRow: 1, endRow: 1000 }]);
  });

  it("writeCells writes text, numbers, links and chips, splitting more than 10 chips into batches Google takes", async () => {
    const sheets = open();
    const tab = await sheets.getTab("(1) January 2026");
    const chips = Array.from({ length: 12 }, (_, i) => ({
      row: 3 + i,
      col: 5,
      value: { kind: "fileChip" as const, uri: `https://drive.google.com/file/d/demo-${i}/view` },
    }));
    await sheets.writeCells(tab.sheetId, [
      { row: 2, col: 3, value: { kind: "text", text: "Books" } },
      { row: 2, col: 4, value: { kind: "hyperlink", url: "https://example.org/d", label: "details" } },
      ...chips,
    ]);

    const fake = standIn.spreadsheets.sheet("demo-sheet");
    expect(fake.batches).toHaveLength(2); // 10 chips, then 2: the stand-in refuses an 11th in one batch
    expect(fake.cellAt("(1) January 2026", 2, 3).text).toBe("Books");
    expect(fake.cellAt("(1) January 2026", 2, 4)).toMatchObject({ text: "details", links: ["https://example.org/d"] });
    expect(fake.cellAt("(1) January 2026", 14, 5).chipUris).toEqual(["https://drive.google.com/file/d/demo-11/view"]);
    const read = await sheets.readCells("(1) January 2026");
    expect(read[3]![5]!.chipUris).toEqual(["https://drive.google.com/file/d/demo-0/view"]);
  });

  it("addTab gets its sheet ID from the stand-in, batchUpdate applies raw requests, deleteTab removes a tab", async () => {
    const sheets = open();
    const added = await sheets.addTab("(2) February 2026");
    expect(added).toMatchObject({ title: "(2) February 2026", index: 2 });
    await sheets.batchUpdate([
      { updateSheetProperties: { properties: { sheetId: added.sheetId, hidden: true }, fields: "hidden" } },
    ]);
    expect((await sheets.getTab("(2) February 2026")).hidden).toBe(true);
    await sheets.deleteTab(added.sheetId);
    expect((await sheets.listTabs()).map((t) => t.title)).toEqual(["(1) January 2026", "Hidden notes"]);
  });

  // A write is a POST, which gaxios never retries, so the wrapper's own waits are the only ones.
  it("retries a write Google refused for its per-minute limit, waiting 2 s then 4 s, and sends it once more", async () => {
    const waits: number[] = [];
    const sheets = open("demo-sheet", waits);
    const tab = await sheets.getTab("(1) January 2026");
    standIn.failNext(429, 2);
    await sheets.writeCells(tab.sheetId, [{ row: 2, col: 3, value: { kind: "text", text: "Books" } }]);
    expect(waits).toEqual([2000, 4000]);
    expect(standIn.requests.filter((r) => r.path === "/v4/spreadsheets/demo-sheet:batchUpdate")).toHaveLength(3);
    expect(standIn.spreadsheets.sheet("demo-sheet").cellAt("(1) January 2026", 2, 3).text).toBe("Books");
  });

  it("gives up on a write after five retries, naming the limit, having written nothing", async () => {
    const sheets = open("demo-sheet", []);
    standIn.failNext(429, 6);
    await expect(sheets.batchUpdate([{ deleteSheet: { sheetId: 2 } }])).rejects.toThrow(
      /per-minute limit 6 times over 62 s.*429 Quota exceeded/,
    );
    expect(standIn.spreadsheets.sheet("demo-sheet").titles()).toContain("Hidden notes");
  });

  // Measured here (#252): googleapis turns on gaxios' retry, which sends a refused GET again up to 3 times (after
  // 0.1, 0.5 and 1.5 s) before the wrapper sees the 429. So a read's own waits start only after those.
  it("lets gaxios retry a refused read itself first: the wrapper never waits when gaxios' retries get through", async () => {
    const waits: number[] = [];
    const sheets = open("demo-sheet", waits);
    standIn.failNext(429, 2);
    expect(await sheets.listTabs()).toHaveLength(2);
    expect(waits).toEqual([]);
    expect(standIn.requests.filter((r) => r.path === "/v4/spreadsheets/demo-sheet")).toHaveLength(3);
  });

  // The other six kinds the tools' plans build (the four above are addSheet, deleteSheet, updateCells and
  // updateSheetProperties), in one batch, applied in order.
  it("batchUpdate applies the row, paste and duplicate requests the tools' plans build", async () => {
    const sheets = open();
    const jan = (await sheets.getTab("(1) January 2026")).sheetId;
    const cells = (r0: number, c0: number) => ({
      sheetId: jan,
      startRowIndex: r0,
      endRowIndex: r0 + 1,
      startColumnIndex: c0,
      endColumnIndex: c0 + 1,
    });
    await sheets.batchUpdate([
      { insertDimension: { range: { sheetId: jan, dimension: "ROWS", startIndex: 1, endIndex: 2 } } },
      { deleteDimension: { range: { sheetId: jan, dimension: "ROWS", startIndex: 1, endIndex: 2 } } },
      {
        appendCells: {
          sheetId: jan,
          rows: [{ values: [{ userEnteredValue: { stringValue: "07.01.2026" } }] }],
          fields: "userEnteredValue",
        },
      },
      { copyPaste: { source: cells(1, 1), destination: cells(3, 1), pasteType: "PASTE_VALUES" } },
      { cutPaste: { source: cells(3, 0), destination: { sheetId: jan, rowIndex: 4, columnIndex: 0 } } },
      { duplicateSheet: { sourceSheetId: jan, newSheetName: "(1) January 2026 copy" } },
    ]);

    const fake = standIn.spreadsheets.sheet("demo-sheet");
    expect(fake.cellAt("(1) January 2026", 1, 1).text).toBe("Demo Bank");
    expect(fake.cellAt("(1) January 2026", 3, 1).text).toBe("Demo Bank");
    expect(fake.cellAt("(1) January 2026", 3, 0).text).toBe("");
    expect(fake.cellAt("(1) January 2026", 4, 0).text).toBe("07.01.2026");
    const tabs = await sheets.listTabs();
    expect(tabs.map((t) => t.title)).toEqual(["(1) January 2026", "Hidden notes", "(1) January 2026 copy"]);
    expect(new Set(tabs.map((t) => t.sheetId)).size).toBe(3);
  });
});

// Calls made with googleClients itself, past the wrappers.
describe("calls on the stand-in without a wrapper", () => {
  it("files.copy copies a spreadsheet beside it under a new name", async () => {
    const folder = standIn.drive.addPath(["2026 Demo Finances"]);
    await standIn.spreadsheets.add("demo-finance").addMonth("(1) January 2026");
    standIn.drive.placeSpreadsheet(folder, "demo-finance", "Demo finances");
    const { drive } = googleClients(auth, standIn.target);

    const { data } = await drive.files.copy({
      fileId: "demo-finance",
      supportsAllDrives: true,
      requestBody: { name: "REBUILD 2026-12-06 – Demo finances" },
      fields: "id,name,webViewLink",
    });

    expect(data).toMatchObject({ name: "REBUILD 2026-12-06 – Demo finances", parents: [folder] });
    expect(data.webViewLink).toBe(`https://docs.google.com/spreadsheets/d/${data.id}/edit?usp=drivesdk`);
    const copy = standIn.spreadsheets.sheet(data.id!);
    expect(copy.titles()).toEqual(["(1) January 2026"]);
    await copy.addTab("Only in the copy");
    expect(standIn.spreadsheets.sheet("demo-finance").titles()).toEqual(["(1) January 2026"]);
  });

  it("about.get names the account, as the sign-in script asks", async () => {
    const { data } = await googleClients(auth, standIn.target).drive.about.get({ fields: "user(emailAddress)" });
    expect(data.user?.emailAddress).toBe("admin@example.org");
  });
});

describe("Gmail on the stand-in", () => {
  const gmail = () => new Gmail(auth, standIn.target);

  beforeEach(() => {
    const fake = standIn.gmail;
    for (const id of ["m1", "m2", "m3"]) {
      fake.messages.set(id, {
        payload: { mimeType: "text/plain", headers: [{ name: "Subject", value: `Demo ${id}` }] },
        attachments: { a1: `%PDF-${id}` },
      });
    }
    fake.labels.set("Receipts", ["m1", "m2", "m3"]);
    fake.inbox = new Set(["m1", "m3"]);
    fake.unread = new Set(["m2"]);
  });

  it("labelId finds a label by name; ensureLabel makes one only when it's missing", async () => {
    const g = gmail();
    expect(await g.labelId("Receipts")).toBe("label:Receipts");
    expect(await g.labelId("Processed/Filed")).toBeNull();
    expect(await g.ensureLabel("Processed/Filed")).toBe("label:Processed/Filed");
    expect(await g.ensureLabel("Processed/Filed")).toBe("label:Processed/Filed");
    expect(standIn.gmail.created).toEqual(["Processed/Filed"]);
  });

  it("listMessageIds pages through a label alone, and reads in:inbox and is:unread inside it", async () => {
    const g = gmail();
    expect(await g.listMessageIds({ labelId: "label:Receipts" })).toEqual(["m1", "m2", "m3"]);
    expect(await g.listMessageIds({ labelId: "label:Receipts", query: "in:inbox" })).toEqual(["m1", "m3"]);
    expect(await g.listMessageIds({ labelId: "label:Receipts", query: "is:unread" })).toEqual(["m2"]);
  });

  it("refuses a free-text search: the stand-in answers 400 naming it", async () => {
    await expect(gmail().listMessageIds({ query: "has:attachment invoice" })).rejects.toThrow(
      'The Google stand-in doesn\'t support the Gmail search "has:attachment invoice" with no label',
    );
    standIn.refused.length = 0; // the refusal is this test's point
  });

  it("getLabelIds, getMessage and getAttachment", async () => {
    const g = gmail();
    expect(await g.getLabelIds("m1")).toEqual(["label:Receipts", "INBOX"]);
    expect(await g.getMessage("m2")).toMatchObject({ headers: [{ name: "Subject", value: "Demo m2" }] });
    expect((await g.getAttachment("m3", "a1")).toString()).toBe("%PDF-m3");
  });

  it("modifyLabels adds and removes labels, the Inbox too", async () => {
    const g = gmail();
    const filed = await g.ensureLabel("Processed/Filed");
    await g.modifyLabels("m1", { add: [filed], remove: ["INBOX", "UNREAD"] });
    expect(await g.getLabelIds("m1")).toEqual(["label:Receipts", "label:Processed/Filed"]);
    expect(standIn.gmail.modified).toEqual([
      { messageId: "m1", add: ["label:Processed/Filed"], remove: ["INBOX", "UNREAD"] },
    ]);
  });
});

// The two ways the Drive wrapper opens its root (#337), on the Google stand-in: a shared drive found by name
// (production's), and a folder at the top of the signed-in account's My Drive found by name (the demo
// environment only). Shared-drive mode is pinned to the exact requests it sent before My Drive mode existed.
// Synthetic data only.

import { OAuth2Client } from "google-auth-library";
import { afterEach, describe, expect, it } from "vitest";
import { ProgramSource } from "../src/app/server/program-source";
import { fakePorts } from "../src/sandbox/fakes/ports";
import { parseConfig } from "../src/shared/config";
import { SharedDrive } from "../src/shared/google/drive";
import { programFromConfig } from "../src/shared/program";
import { realPorts } from "../src/shared/real-ports";
import { runToolSetup } from "../src/tools/tool-setup/run";
import { startGoogleStandIn, type GoogleStandIn, type StandInOptions } from "./google-stand-in";
import { TEST_PROGRAM } from "./helpers/program";
import { fillSettings } from "./helpers/settings";

let standIn: GoogleStandIn | null = null;
const auth = new OAuth2Client({ clientId: "stand-in", clientSecret: "stand-in" });
auth.setCredentials({ access_token: "stand-in-token", expiry_date: Date.now() + 3_600_000 });

async function start(opts: StandInOptions): Promise<GoogleStandIn> {
  standIn = await startGoogleStandIn(opts);
  return standIn;
}

afterEach(async () => {
  if (standIn === null) return;
  expect(standIn.refused, "the stand-in refused a call").toEqual([]);
  await standIn.stop();
  standIn = null;
});

/** The Drive API requests a step sent, as method, path and query string. */
async function sent(s: GoogleStandIn, step: () => Promise<unknown>): Promise<string[]> {
  const before = s.requests.length;
  await step();
  return s.requests.slice(before).map((r) => `${r.method} ${r.path}?${r.query}`);
}

describe("shared-drive mode sends what it sent before My Drive mode (criterion 1)", () => {
  it("open, list and findAnyByMimeType send the same parameters, byte for byte", async () => {
    const s = await start({ driveName: "Demo drive" });
    const inbox = s.drive.addPath(["Demo scans"]);

    let drive: SharedDrive | null = null;
    expect(await sent(s, async () => (drive = await SharedDrive.open(auth, "Demo drive", s.target)))).toEqual([
      "GET /drive/v3/drives?q=name%20%3D%20%27Demo%20drive%27&pageSize=10",
    ]);
    expect(await sent(s, () => drive!.listFiles(inbox))).toEqual([
      "GET /drive/v3/files?q=%27folder1%27%20in%20parents%20and%20mimeType%20%21%3D%20%27application%2Fvnd.google-apps.folder%27%20and%20trashed%20%3D%20false&corpora=drive&driveId=drive&includeItemsFromAllDrives=true&supportsAllDrives=true&pageSize=1000&fields=nextPageToken%2Cfiles%28id%2Cname%2CwebViewLink%2CappProperties%2Cproperties%2Cparents%2Cmd5Checksum%2CmimeType%2Ctrashed%2CcreatedTime%2CmodifiedTime%29",
    ]);
    expect(await sent(s, () => drive!.findAnyByMimeType("application/pdf"))).toEqual([
      "GET /drive/v3/files?q=mimeType%20%3D%20%27application%2Fpdf%27%20and%20trashed%20%3D%20false&corpora=drive&driveId=drive&includeItemsFromAllDrives=true&supportsAllDrives=true&pageSize=1&fields=files%28id%2Cname%2CwebViewLink%2CappProperties%2Cproperties%2Cparents%2Cmd5Checksum%2CmimeType%2Ctrashed%2CcreatedTime%2CmodifiedTime%29",
    ]);
  });
});

describe("My Drive mode (#337)", () => {
  const openMyDrive = (s: GoogleStandIn, name = "Demo finances") => SharedDrive.openMyDriveFolder(auth, name, s.target);

  it("open finds the one top-level folder by its name, and takes it as the root (criterion 2)", async () => {
    const s = await start({ space: "my-drive" });
    const top = s.drive.addPath(["Demo finances"]);
    // A folder of the same name lower down isn't at the top, so it isn't the drive.
    s.drive.addPath(["Elsewhere", "Demo finances"]);

    const drive = await openMyDrive(s);
    expect([drive.driveId, drive.name]).toEqual([top, "Demo finances"]);
  });

  it("open asks Drive for a top-level folder of the user's corpora, with no shared drive in the call", async () => {
    const s = await start({ space: "my-drive" });
    s.drive.addPath(["Demo finances"]);
    expect(await sent(s, () => openMyDrive(s))).toEqual([
      "GET /drive/v3/files?q=%27root%27%20in%20parents%20and%20name%20%3D%20%27Demo%20finances%27%20and%20mimeType%20%3D%20%27application%2Fvnd.google-apps.folder%27%20and%20trashed%20%3D%20false&corpora=user&supportsAllDrives=true&pageSize=10&fields=files%28id%2Cname%29",
    ]);
  });

  it("open throws on no such folder and on two, naming the folder (criterion 2)", async () => {
    const s = await start({ space: "my-drive" });
    await expect(openMyDrive(s)).rejects.toThrow(
      'No folder named "Demo finances" is at the top of this account\'s My Drive',
    );
    s.drive.addPath(["Demo finances"]);
    await s.drive.createFolder(s.drive.driveId, "Demo finances");
    await expect(openMyDrive(s)).rejects.toThrow(
      'More than one folder named "Demo finances" is at the top of this account\'s My Drive',
    );
  });

  it("an account outside the org sees no shared drive: the shared-drive opener fails loudly there", async () => {
    const s = await start({ space: "my-drive" });
    await expect(SharedDrive.open(auth, "Demo drive", s.target)).rejects.toThrow(
      'No shared drive named "Demo drive" is visible to this account',
    );
  });

  it("list and findAnyByMimeType send corpora user, without driveId", async () => {
    const s = await start({ space: "my-drive" });
    const top = s.drive.addPath(["Demo finances"]);
    const inbox = s.drive.addPath(["Demo finances", "Demo scans"]);
    s.drive.addScan(inbox, "scan-1", "Scan 0001.pdf", "md5-1");
    const drive = await openMyDrive(s);

    expect(await sent(s, () => drive.listFiles(inbox))).toEqual([
      `GET /drive/v3/files?q=%27${inbox}%27%20in%20parents%20and%20mimeType%20%21%3D%20%27application%2Fvnd.google-apps.folder%27%20and%20trashed%20%3D%20false&corpora=user&supportsAllDrives=true&pageSize=1000&fields=nextPageToken%2Cfiles%28id%2Cname%2CwebViewLink%2CappProperties%2Cproperties%2Cparents%2Cmd5Checksum%2CmimeType%2Ctrashed%2CcreatedTime%2CmodifiedTime%29`,
    ]);
    expect((await drive.listFiles(inbox)).map((f) => f.id)).toEqual(["scan-1"]);
    expect(await sent(s, () => drive.findAnyByMimeType("application/pdf"))).toEqual([
      "GET /drive/v3/files?q=mimeType%20%3D%20%27application%2Fpdf%27%20and%20trashed%20%3D%20false&corpora=user&supportsAllDrives=true&pageSize=1&fields=files%28id%2Cname%2CwebViewLink%2CappProperties%2Cproperties%2Cparents%2Cmd5Checksum%2CmimeType%2Ctrashed%2CcreatedTime%2CmodifiedTime%29",
    ]);
    expect((await drive.findAnyByMimeType("application/pdf"))?.id).toBe("scan-1");
    expect(top).not.toBe(s.drive.driveId);
  });

  it("resolveFolderPath with create builds the year and month folders under the folder, and a later run finds them (criterion 3)", async () => {
    const s = await start({ space: "my-drive" });
    const top = s.drive.addPath(["Demo finances"]);
    const path = ["2026 Demo Finances", "(1) January 2026 Receipts"];

    const month = await (await openMyDrive(s)).resolveFolderPath(path, { create: true });
    const year = s.drive.folders.find((f) => f.name === "2026 Demo Finances");
    expect(year?.parentId).toBe(top);
    expect(s.drive.folders.find((f) => f.id === month)).toEqual({ id: month, parentId: year!.id, name: path[1] });

    const later = await openMyDrive(s);
    expect(await later.resolveFolderPath(path)).toBe(month);
    expect(s.drive.folders.filter((f) => path.includes(f.name))).toHaveLength(2);
  });
});

describe("realPorts' openDrive picks the mode from the program's config", () => {
  // As parseConfig gives a My Drive config: an empty sharedDriveName.
  const MY_DRIVE_PROGRAM = { ...TEST_PROGRAM, sharedDriveName: "", myDriveFolderName: "Demo finances" };
  const ports = (program: typeof TEST_PROGRAM, s: GoogleStandIn) =>
    realPorts(program, async () => auth, { google: s.target });

  it("a program with sharedDriveName opens the shared drive by name", async () => {
    const s = await start({ driveName: "Test drive" });
    const drive = await ports(TEST_PROGRAM, s).openDrive();
    expect(drive.driveId).toBe(s.drive.driveId);
    expect(s.requests.map((r) => r.path)).toEqual(["/drive/v3/drives"]);
  });

  it("a program with myDriveFolderName opens that folder at the top of My Drive", async () => {
    const s = await start({ space: "my-drive" });
    const top = s.drive.addPath(["Demo finances"]);
    const drive = await ports(MY_DRIVE_PROGRAM, s).openDrive();
    expect(drive.driveId).toBe(top);
    expect(s.requests.map((r) => r.path)).toEqual(["/drive/v3/files"]);
  });
});

describe("a missing folder's message names where it looked, in either mode (#337)", () => {
  it("resolveFolderPath names its root by name, the shared drive's or the My Drive folder's, as on main", async () => {
    const shared = await start({ driveName: "Demo drive" });
    shared.drive.addPath(["2026 Demo Finances"]);
    const inShared = await SharedDrive.open(auth, "Demo drive", shared.target);
    await expect(inShared.resolveFolderPath(["2026 Demo Finances", "Missing"])).rejects.toThrow(
      /^Folder "Missing" not found in Demo drive\/2026 Demo Finances$/,
    );
    expect(shared.refused, "the stand-in refused a call").toEqual([]);
    await shared.stop();
    standIn = null;

    const mine = await start({ space: "my-drive" });
    mine.drive.addPath(["Demo finances"]);
    const inMine = await SharedDrive.openMyDriveFolder(auth, "Demo finances", mine.target);
    await expect(inMine.resolveFolderPath(["2026 Demo Finances"])).rejects.toThrow(
      /^Folder "2026 Demo Finances" not found in Demo finances\/$/,
    );
  });

  it("tool-setup, run where the year folder isn't made yet, names the My Drive folder, not a shared drive", async () => {
    const s = await start({ space: "my-drive" });
    s.drive.addPath(["Demo finances"]);
    const drive = await SharedDrive.openMyDriveFolder(auth, "Demo finances", s.target);
    const run = runToolSetup(
      { drive, openSheets: async () => Promise.reject(new Error("no sheet is opened")) },
      {
        dryRun: true,
        production: false,
        folderName: "Finance tool",
        parentPath: ["2026 Demo Finances", "Demo test"],
        fromConfig: null,
        knownId: null,
        driveRoot: { sharedDriveName: "", myDriveFolderName: "Demo finances" },
      },
    );
    await expect(run).rejects.toThrow(
      'Folder "2026 Demo Finances" not found in the My Drive folder "Demo finances". Make it, then run again.',
    );
  });
});

describe("the app in My Drive mode: Settings set up --from-config, then a run's Drive (#337)", () => {
  const MY_DRIVE_CONFIG = parseConfig({
    spreadsheetId: "demo-finance-sheet",
    testSpreadsheetId: "demo-test-copy",
    toolSpreadsheetId: "demo-tool",
    testToolSpreadsheetId: "demo-tool-test",
    myDriveFolderName: "Demo finances",
    testDriveFolder: "Demo test",
    yearFolderTemplate: "{year} Demo Finances",
    monthFolderTemplate: "({n}) {month} {year} Receipts",
    vendorName: "Amazon",
    reportsDir: "/demo/reports",
  });

  it("reads the Settings with no setting to fix, and the run's Drive opens the My Drive folder", async () => {
    const launch = programFromConfig(MY_DRIVE_CONFIG);
    const fakes = fakePorts(launch);
    // As tool-setup --from-config fills them, and support the rest: the Shared drive row stays blank.
    await fillSettings(fakes, "demo-tool-test", launch);
    const source = new ProgramSource({
      launch,
      production: false,
      open: async (t) => fakes.sheet(t.id),
      // Settings name no drive here, so there is none to check.
      sharedDriveToFix: () => Promise.reject(new Error("The Shared drive was checked in My Drive mode")),
    });

    const read = await source.read({ fresh: true });
    expect(read.problem).toBeNull();
    expect(read.program).toMatchObject({ sharedDriveName: "", myDriveFolderName: "Demo finances" });

    const s = await start({ space: "my-drive" });
    const top = s.drive.addPath(["Demo finances"]);
    expect((await realPorts(read.program, async () => auth, { google: s.target }).openDrive()).driveId).toBe(top);
  });
});

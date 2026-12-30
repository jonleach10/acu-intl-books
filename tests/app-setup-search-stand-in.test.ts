// First run's Drive search (searchToolSpreadsheets, setup.ts) through googleClients against the Google stand-in, as
// main.ts builds it: one files.list across all drives for spreadsheets with "settings" at a word's start, then one
// files.get for each parent folder's name. Synthetic data only.

import { OAuth2Client } from "google-auth-library";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { searchToolSpreadsheets } from "../src/app/server/setup";
import { googleClients } from "../src/shared/google/clients";
import { startGoogleStandIn, type GoogleStandIn } from "./google-stand-in";

let standIn: GoogleStandIn;
beforeEach(async () => {
  standIn = await startGoogleStandIn({ driveName: "Demo drive" });
});
afterEach(async () => {
  expect(standIn.refused, "the stand-in refused a call").toEqual([]);
  await standIn.stop();
});

describe("searchToolSpreadsheets on the stand-in", () => {
  it("finds the spreadsheets named with settings, across all drives, each with its folder's name", async () => {
    const drive = standIn.drive;
    const tool = drive.addPath(["2026 Demo Finances", "Demo tool"]);
    const testTool = drive.addPath(["2026 Demo Finances", "Demo test", "Demo tool (test copy)"]);
    drive.placeSpreadsheet(tool, "demo-tool", "Demo tool – settings and state");
    drive.placeSpreadsheet(testTool, "demo-tool-test", "Demo tool (test copy) – settings and state");
    drive.placeSpreadsheet(tool, "demo-budget", "Demo budget");
    drive.placeSpreadsheet(tool, "demo-mysettings", "Mysettings sheet");
    drive.addFile(tool, "settings notes.pdf");
    const auth = new OAuth2Client({ clientId: "stand-in", clientSecret: "stand-in" });
    auth.setCredentials({ access_token: "stand-in-token", expiry_date: Date.now() + 3_600_000 });

    const found = await searchToolSpreadsheets(googleClients(auth, standIn.target).drive.files);

    expect(found).toEqual([
      { id: "demo-tool", name: "Demo tool – settings and state", folder: "Demo tool" },
      { id: "demo-tool-test", name: "Demo tool (test copy) – settings and state", folder: "Demo tool (test copy)" },
    ]);
    expect(standIn.requests.map((r) => `${r.method} ${r.path}`)).toEqual([
      "GET /drive/v3/files",
      `GET /drive/v3/files/${tool}`,
      `GET /drive/v3/files/${testTool}`,
    ]);
    expect(new URLSearchParams(standIn.requests[0]!.query).get("corpora")).toBe("allDrives");
  });

  it("gives an empty folder name when Drive can't name the folder", async () => {
    standIn.drive.files.push({
      id: "demo-orphan",
      name: "Orphan – settings and state",
      webViewLink: "",
      appProperties: {},
      properties: {},
      mimeType: "application/vnd.google-apps.spreadsheet",
      parents: ["gone-folder"],
      folderId: "gone-folder",
    });
    const auth = new OAuth2Client({ clientId: "stand-in", clientSecret: "stand-in" });
    auth.setCredentials({ access_token: "stand-in-token", expiry_date: Date.now() + 3_600_000 });

    const found = await searchToolSpreadsheets(googleClients(auth, standIn.target).drive.files);

    expect(found).toEqual([{ id: "demo-orphan", name: "Orphan – settings and state", folder: "" }]);
  });
});

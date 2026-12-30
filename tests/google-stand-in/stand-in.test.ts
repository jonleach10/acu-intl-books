// The Google stand-in's own rules: what it answers, how it reads Drive's query over the fake's files, and the 400 it
// gives for anything it doesn't support, so a test that strays fails rather than passing on a guess. Raw HTTP here,
// so each rule is checked at the REST face itself; the wrappers' own tests are tests/google-wrappers.test.ts.
// Synthetic data only.

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { cell } from "../../src/sandbox/fakes/sheets";
import { startGoogleStandIn, type GoogleStandIn } from "./index";

let standIn: GoogleStandIn;
beforeEach(async () => {
  standIn = await startGoogleStandIn({ driveName: "Demo drive", pageLimit: 2 });
});
afterEach(() => standIn.stop());

const BEARER = { authorization: "Bearer stand-in-token" };
/** What drive.ts sends with every list on a shared drive. */
const SHARED = { includeItemsFromAllDrives: "true", supportsAllDrives: "true" };

/** One call to the stand-in: the status and the parsed JSON answer. */
async function call(
  method: string,
  path: string,
  opts: { query?: Record<string, string | string[]>; body?: unknown; headers?: Record<string, string> } = {},
): Promise<{ status: number; body: Record<string, unknown> }> {
  const url = new URL(path.replace(/^\//, ""), standIn.target.rootUrl);
  for (const [k, v] of Object.entries(opts.query ?? {})) {
    for (const one of Array.isArray(v) ? v : [v]) url.searchParams.append(k, one);
  }
  const res = await fetch(url, {
    method,
    headers: { ...BEARER, "content-type": "application/json", ...opts.headers },
    ...(opts.body === undefined ? {} : { body: JSON.stringify(opts.body) }),
  });
  const text = await res.text();
  return { status: res.status, body: text === "" ? {} : (JSON.parse(text) as Record<string, unknown>) };
}

const errorOf = (body: Record<string, unknown>): string => (body.error as { message: string }).message;
const names = (body: Record<string, unknown>): string[] =>
  ((body.files ?? []) as { name: string }[]).map((f) => f.name);

/** A drive with a year folder, a folder in it, and three files with app properties. */
function seedDrive() {
  const drive = standIn.drive;
  const year = drive.addPath(["2026 Demo Finances"]);
  const inbox = drive.addPath(["2026 Demo Finances", "Demo scans"]);
  drive.addFile(inbox, "Example Shop email.pdf", { gmailMessageId: "m-1" });
  drive.addFile(inbox, "O'Brien's receipt.pdf", { gmailMessageId: "m-2" });
  drive.addScan(inbox, "scan-1", "Scan 0001.pdf", "md5-1");
  return { year, inbox };
}

/** Every page of a files.list, following nextPageToken. */
async function listAll(query: Record<string, string>): Promise<string[]> {
  const all: string[] = [];
  let pageToken: string | undefined;
  do {
    const { status, body } = await call("GET", "/drive/v3/files", {
      query: {
        ...SHARED,
        corpora: "drive",
        driveId: standIn.drive.driveId,
        ...query,
        ...(pageToken ? { pageToken } : {}),
      },
    });
    expect(status, JSON.stringify(body)).toBe(200);
    all.push(...names(body));
    pageToken = body.nextPageToken as string | undefined;
  } while (pageToken);
  return all;
}

describe("the stand-in's address and sign-in", () => {
  it("listens on 127.0.0.1 and gives its API root and its token URL", () => {
    expect(standIn.target.rootUrl).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/$/);
    expect(standIn.target.tokenUrl).toBe(`${standIn.target.rootUrl}token`);
  });

  it("answers a refresh at its token endpoint with a new access token, and counts it", async () => {
    const res = await fetch(standIn.target.tokenUrl!, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: "grant_type=refresh_token&refresh_token=stand-in-refresh&client_id=c&client_secret=s",
    });
    const body = (await res.json()) as { access_token: string; token_type: string; expires_in: number };
    expect(res.status).toBe(200);
    expect(body).toMatchObject({ token_type: "Bearer", expires_in: 3599 });
    expect(standIn.tokensIssued).toEqual([body.access_token]);
  });

  it("refuses a refresh as Google refuses a revoked token, when a test asks it to", async () => {
    standIn.refuseRefresh = true;
    const res = await fetch(standIn.target.tokenUrl!, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: "grant_type=refresh_token&refresh_token=stand-in-refresh",
    });
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ error: "invalid_grant" });
  });

  it("answers 401 to an API call with no access token, as Google does", async () => {
    const { status } = await call("GET", "/drive/v3/about", { headers: { authorization: "" } });
    expect(status).toBe(401);
  });

  it("keeps every request it is sent, with the access token it carried", async () => {
    await call("GET", "/drive/v3/about", { query: { fields: "user" } });
    expect(standIn.requests).toEqual([
      { method: "GET", path: "/drive/v3/about", query: "fields=user", token: "stand-in-token" },
    ]);
  });
});

describe("anything it doesn't support gets a 400 naming it", () => {
  it("an endpoint", async () => {
    const { status, body } = await call("DELETE", "/drive/v3/files/scan-1");
    expect(status).toBe(400);
    expect(errorOf(body)).toBe("The Google stand-in doesn't support DELETE /drive/v3/files/scan-1");
    expect(standIn.refused).toEqual(["The Google stand-in doesn't support DELETE /drive/v3/files/scan-1"]);
  });

  it("a parameter of an endpoint it supports", async () => {
    const { status, body } = await call("GET", "/drive/v3/files", {
      query: { ...SHARED, corpora: "drive", driveId: "drive", q: "trashed = false", orderBy: "name" },
    });
    expect(status).toBe(400);
    expect(errorOf(body)).toBe("The Google stand-in doesn't support the parameter orderBy on GET /drive/v3/files");
  });

  it("a Drive query clause", async () => {
    const { status, body } = await call("GET", "/drive/v3/files", {
      query: { ...SHARED, corpora: "drive", driveId: "drive", q: "trashed = false and modifiedTime > '2026-01-01'" },
    });
    expect(status).toBe(400);
    expect(errorOf(body)).toBe(
      "The Google stand-in doesn't support the Drive query clause starting at \"modifiedTime > '2026-01-01'\"",
    );
  });

  it("a Gmail search, a free-text one too", async () => {
    standIn.gmail.labels.set("Receipts", []);
    for (const q of ["from:shop@example.org", "has:attachment in:inbox"]) {
      const { status, body } = await call("GET", "/gmail/v1/users/me/messages", {
        query: { labelIds: "label:Receipts", q },
      });
      expect(status).toBe(400);
      expect(errorOf(body)).toBe(`The Google stand-in doesn't support the Gmail search "${q}"`);
    }
    const { status, body } = await call("GET", "/gmail/v1/users/me/messages", { query: { q: "invoice" } });
    expect(status).toBe(400);
    expect(errorOf(body)).toBe('The Google stand-in doesn\'t support the Gmail search "invoice" with no label');
  });

  it("a batchUpdate request kind", async () => {
    await standIn.spreadsheets.add("demo-sheet").addTab("Sheet1");
    const { status, body } = await call("POST", "/v4/spreadsheets/demo-sheet:batchUpdate", {
      body: { requests: [{ addSheet: { properties: { title: "New" } } }, { mergeCells: { mergeType: "MERGE_ALL" } }] },
    });
    expect(status).toBe(400);
    expect(errorOf(body)).toBe("The Google stand-in doesn't support the batchUpdate request kind mergeCells");
    expect(standIn.spreadsheets.sheet("demo-sheet").titles()).toEqual(["Sheet1"]);
  });
});

describe("Drive's query, evaluated over the fake's files", () => {
  it("reads 'in parents', name =, mimeType = and != and trashed = false, joined by and", async () => {
    const { year, inbox } = seedDrive();
    const folder = "application/vnd.google-apps.folder";
    expect(await listAll({ q: `'${year}' in parents and trashed = false` })).toEqual(["Demo scans"]);
    expect(
      await listAll({
        q: `'${year}' in parents and name = 'Demo scans' and mimeType = '${folder}' and trashed = false`,
      }),
    ).toEqual(["Demo scans"]);
    expect(await listAll({ q: `'${inbox}' in parents and mimeType != '${folder}' and trashed = false` })).toEqual([
      "Example Shop email.pdf",
      "O'Brien's receipt.pdf",
      "Scan 0001.pdf",
    ]);
    expect(await listAll({ q: `mimeType = 'application/pdf' and trashed = false` })).toEqual(["Scan 0001.pdf"]);
  });

  it("reads an escaped quote in a value, and name contains as a word's start", async () => {
    seedDrive();
    expect(await listAll({ q: "name = 'O\\'Brien\\'s receipt.pdf'" })).toEqual(["O'Brien's receipt.pdf"]);
    expect(await listAll({ q: "name contains 'shop'" })).toEqual(["Example Shop email.pdf"]);
    expect(await listAll({ q: "name contains 'hop'" })).toEqual([]);
  });

  it("reads appProperties has { key and value }", async () => {
    const { inbox } = seedDrive();
    expect(
      await listAll({
        q: `'${inbox}' in parents and trashed = false and appProperties has { key='gmailMessageId' and value='m-2' }`,
      }),
    ).toEqual(["O'Brien's receipt.pdf"]);
  });

  it("gives one page at a time, at most the stand-in's page limit, with a token for the next", async () => {
    const { inbox } = seedDrive();
    const first = await call("GET", "/drive/v3/files", {
      query: {
        ...SHARED,
        corpora: "drive",
        driveId: standIn.drive.driveId,
        q: `'${inbox}' in parents`,
        pageSize: "1000",
      },
    });
    expect(names(first.body)).toHaveLength(2);
    expect(first.body.nextPageToken).toEqual(expect.any(String));
  });

  it("lists across all drives, and answers 404 for another shared drive", async () => {
    seedDrive();
    const all = await call("GET", "/drive/v3/files", {
      query: { ...SHARED, corpora: "allDrives", q: "name contains 'scan'" },
    });
    expect(names(all.body)).toEqual(["Demo scans", "Scan 0001.pdf"]);
    const other = await call("GET", "/drive/v3/files", {
      query: { ...SHARED, corpora: "drive", driveId: "other", q: "trashed = false" },
    });
    expect(other.status).toBe(404);
  });
});

describe("a My Drive, for My Drive mode (#337)", () => {
  const myDrive = async () => {
    await standIn.stop();
    standIn = await startGoogleStandIn({ space: "my-drive", pageLimit: 2 });
  };

  it("on a shared drive, corpora user stays a 400 naming it", async () => {
    const { status, body } = await call("GET", "/drive/v3/files", { query: { corpora: "user", q: "trashed = false" } });
    expect(status).toBe(400);
    expect(errorOf(body)).toBe("The Google stand-in doesn't support files.list with corpora user on a shared-drive");
  });

  it("lists the user's corpora, reading 'root' as the My Drive root; on a shared drive 'root' is no folder's parent", async () => {
    const before = await call("GET", "/drive/v3/files", {
      query: { ...SHARED, corpora: "drive", driveId: "drive", q: "'root' in parents" },
    });
    expect(names(before.body)).toEqual([]);

    await myDrive();
    standIn.drive.addPath(["Demo finances", "2026 Demo Finances"]);
    const top = await call("GET", "/drive/v3/files", { query: { corpora: "user", q: "'root' in parents" } });
    expect(top.status, JSON.stringify(top.body)).toBe(200);
    expect(names(top.body)).toEqual(["Demo finances"]);
  });

  it("shows no shared drive: drives.list is empty, corpora drive is a 404, and driveId with corpora user a 400", async () => {
    await myDrive();
    expect((await call("GET", "/drive/v3/drives")).body.drives).toEqual([]);
    const drive = await call("GET", "/drive/v3/files", {
      query: { ...SHARED, corpora: "drive", driveId: standIn.drive.driveId, q: "trashed = false" },
    });
    expect(drive.status).toBe(404);
    const both = await call("GET", "/drive/v3/files", {
      query: { corpora: "user", driveId: standIn.drive.driveId, q: "trashed = false" },
    });
    expect([both.status, errorOf(both.body)]).toEqual([400, "driveId can't be given with corpora user"]);
  });
});

describe("Sheets' rules found on real runs", () => {
  /** An updateCells request writing `chips` Drive chips, one a row. */
  const chipWrite = (sheetId: number, chips: number) => ({
    updateCells: {
      start: { sheetId, rowIndex: 1, columnIndex: 0 },
      fields: "userEnteredValue,chipRuns",
      rows: Array.from({ length: chips }, (_, i) => ({
        values: [
          {
            userEnteredValue: { stringValue: "@" },
            chipRuns: [
              { startIndex: 0, chip: { richLinkProperties: { uri: `https://drive.google.com/file/d/f${i}/view` } } },
            ],
          },
        ],
      })),
    },
  });

  it("refuses a batch with more than 10 Drive chips with Google's 400, writing nothing", async () => {
    const tab = await standIn.spreadsheets.add("demo-sheet").addTab("Receipts", [[cell("Receipt")]]);
    const ten = await call("POST", "/v4/spreadsheets/demo-sheet:batchUpdate", {
      body: { requests: [chipWrite(tab.sheetId, 10)] },
    });
    expect(ten.status).toBe(200);
    const eleven = await call("POST", "/v4/spreadsheets/demo-sheet:batchUpdate", {
      body: { requests: [chipWrite(tab.sheetId, 4), chipWrite(tab.sheetId, 7)] },
    });
    expect(eleven.status).toBe(400);
    expect(errorOf(eleven.body)).toBe(
      "Invalid requests[1].updateCells: The number of drive chip requests exceeds the limit of 10.",
    );
    expect(standIn.spreadsheets.sheet("demo-sheet").batches).toHaveLength(1);
  });

  it("takes setDataValidation for a list rule on one column, as demo:setup sends it, and gives any other rule a 400 writing nothing", async () => {
    const tab = await standIn.spreadsheets.add("demo-sheet").addTab("Demo month", [[cell("Category")]]);
    const listRule = (sheetId: number, endColumnIndex: number) => ({
      setDataValidation: {
        range: { sheetId, startRowIndex: 1, endRowIndex: 5, startColumnIndex: 0, endColumnIndex },
        rule: {
          condition: { type: "ONE_OF_LIST", values: [{ userEnteredValue: "Food" }, { userEnteredValue: "Travel" }] },
          strict: true,
          showCustomUi: true,
        },
      },
    });

    const list = await call("POST", "/v4/spreadsheets/demo-sheet:batchUpdate", {
      body: { requests: [listRule(tab.sheetId, 1)] },
    });
    expect(list.status, JSON.stringify(list.body)).toBe(200);
    expect(await standIn.spreadsheets.sheet("demo-sheet").readValidation("Demo month")).toEqual({
      options: ["Food", "Travel"],
      ranges: [{ startRow: 1, endRow: 5 }],
    });

    const wide = await call("POST", "/v4/spreadsheets/demo-sheet:batchUpdate", {
      body: { requests: [listRule(tab.sheetId, 2)] },
    });
    const number = await call("POST", "/v4/spreadsheets/demo-sheet:batchUpdate", {
      body: {
        requests: [
          { setDataValidation: { range: { sheetId: tab.sheetId }, rule: { condition: { type: "NUMBER_GREATER" } } } },
        ],
      },
    });
    expect([wide.status, errorOf(wide.body)]).toEqual([400, "The fake sheet sets a dropdown on one column only"]);
    expect([number.status, errorOf(number.body)]).toEqual([
      400,
      "The fake sheet doesn't take setDataValidation with a NUMBER_GREATER condition",
    ]);
    expect(await standIn.spreadsheets.sheet("demo-sheet").readValidation("Demo month")).toEqual({
      options: ["Food", "Travel"],
      ranges: [{ startRow: 1, endRow: 5 }],
    });
  });

  it("answers the next call 429, as Google's per-minute quota does, when a test asks it to", async () => {
    await standIn.spreadsheets.add("demo-sheet").addTab("Sheet1");
    standIn.failNext(429);
    const first = await call("GET", "/v4/spreadsheets/demo-sheet");
    const second = await call("GET", "/v4/spreadsheets/demo-sheet");
    expect(first.status).toBe(429);
    expect(errorOf(first.body)).toContain("Quota exceeded");
    expect(second.status).toBe(200);
  });

  it("answers several ranges sheet by sheet in the spreadsheet's order, each with a grid for every range on it", async () => {
    const sheet = standIn.spreadsheets.add("demo-sheet");
    await sheet.addTab("First", [[cell("a"), cell("b")]]);
    await sheet.addTab("Not asked for", [[cell("c")]]);
    await sheet.addTab("Last", [[cell("d")]]);
    const read = (ranges: string[], fields: string) =>
      call("GET", "/v4/spreadsheets/demo-sheet", { query: { ranges, includeGridData: "true", fields } });

    const named = await read(["'Last'", "'First'", "'First'!B1"], "sheets(properties.title,data(rowData))");
    const sheets = named.body.sheets as { properties?: { title: string }; data: { startColumn: number }[] }[];
    expect(sheets.map((s) => [s.properties?.title, s.data.map((d) => d.startColumn)])).toEqual([
      ["First", [0, 1]],
      ["Last", [0]],
    ]);

    // A read that forgets to ask for the titles doesn't get them.
    const unnamed = await read(["'Last'", "'First'"], "sheets.data(rowData)");
    expect((unnamed.body.sheets as object[]).map((s) => Object.keys(s))).toEqual([["data"], ["data"]]);

    const missing = await read(["'First'", "'Gone'"], "sheets.data(rowData)");
    expect([missing.status, errorOf(missing.body)]).toEqual([400, "Unable to parse range: 'Gone'"]);
  });

  it("answers 404 for a spreadsheet the fakes don't hold", async () => {
    const { status } = await call("GET", "/v4/spreadsheets/missing");
    expect(status).toBe(404);
  });
});

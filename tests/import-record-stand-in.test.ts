// The import with its record in the tool spreadsheet (#453), through the real Sheets wrapper and googleapis to the Google
// stand-in: two spreadsheets, each written by its own ID, and what the real client's errors say of a failed write.
// Synthetic data only.

import { OAuth2Client } from "google-auth-library";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type FakePorts, fakePorts } from "../src/sandbox/fakes/ports";
import { cell, headerRow } from "../src/sandbox/fakes/sheets";
import type { SpreadsheetTarget } from "../src/shared/config";
import { googleClients } from "../src/shared/google/clients";
import { Sheets } from "../src/shared/google/sheets";
import { parseLog } from "../src/shared/log/read";
import { LogStore } from "../src/shared/log/store";
import { withLog } from "../src/shared/write-path/run";
import { COMMERZBANK_HEADER } from "../src/tools/import-bank-statement/formats/commerzbank";
import { LEDGER_HEADER, LEDGER_TAB } from "../src/tools/import-bank-statement/ledger";
import { runImport } from "../src/tools/import-bank-statement/run";
import { type GoogleStandIn, startGoogleStandIn } from "./google-stand-in";
import { GoogleError } from "./google-stand-in/http";
import { DEMO_PERSON, DEMO_PROGRAM, demoContext, toolSpreadsheetIn } from "./helpers/log-rows";
import { TEST_PROGRAM } from "./helpers/program";

const ACCOUNT = "DE00123456780000000000";
const DEC = "(12) December 2026";
const FINANCE: SpreadsheetTarget = { id: "finance-2026", isProduction: false, label: "the test copy" };
const NOW = new Date("2026-12-31T09:00:00.000Z");
const TEXT = [
  COMMERZBANK_HEADER,
  ...["KIOSK", "BAKER"].map(
    (shop) =>
      `30.12.2026;30.12.2026;Debit;${shop}, MUSTERSTADT  DE Karte Nr. 1234 56XX XXXX 0000 Kartenzahlung Mastercard Debit 2026-12-28 09:12:05;-5,00;EUR;${ACCOUNT};;;${shop};`,
  ),
].join("\r\n");

let standIn: GoogleStandIn;
let fakes: FakePorts;
let tool: SpreadsheetTarget;
let open: (target: SpreadsheetTarget) => Sheets;

beforeEach(async () => {
  fakes = fakePorts(DEMO_PROGRAM, { now: NOW, person: DEMO_PERSON });
  ({ tool } = await toolSpreadsheetIn(fakes));
  await fakes.sheet(FINANCE.id).addMonth(DEC);
  const headers = ["Date", "Vendor", "Amount", "Category", "Tag", "Details", "Receipt", "Reference"];
  await fakes.sheet(FINANCE.id).addTab("Template", [headerRow(headers)], { hidden: true });
  await fakes
    .sheet(tool.id)
    .addTab(LEDGER_TAB, [
      [cell("Imports start"), cell("01.12.2026")],
      [cell("Account"), cell("…0000")],
      [],
      LEDGER_HEADER.map((h) => cell(h)),
    ]);
  standIn = await startGoogleStandIn({ driveName: "Demo drive", drive: fakes.drive });
  const auth = new OAuth2Client({ clientId: "stand-in", clientSecret: "stand-in" });
  auth.setCredentials({ access_token: "stand-in-token", expiry_date: Date.now() + 3_600_000 });
  open = (target) => new Sheets(auth, target.id, googleClients(auth, standIn.target).sheets, async () => {});
});
afterEach(async () => {
  expect(standIn.refused, "the stand-in refused a call").toEqual([]);
  await standIn.stop();
});

async function run() {
  const logged = withLog(
    { ...fakes, openSheets: async (target) => open(target) },
    demoContext(tool, { via: "app", why: "Import bank lines", summarise: [LEDGER_TAB] }),
  );
  await logged.start();
  const store = new LogStore({ drive: fakes.drive, openSpreadsheet: async (id) => fakes.sheet(id) }, tool.id);
  return runImport(
    {
      sheets: await logged.openSheets(FINANCE),
      log: () => {},
      keys: logged,
      recordPlace: {
        sheets: await logged.openSheets(tool),
        otherFinanceSheets: [],
        readLogs: async () =>
          new Map([
            [2025, null],
            [2026, parseLog(await (await store.find(2026))!.read(), 2026)],
          ]),
      },
    },
    {
      fileName: `${ACCOUNT}.csv`,
      text: TEXT,
      aliases: { vendors: [], credits: [], creditDefault: "PAYMENT" },
      program: TEST_PROGRAM,
      start: null,
      year: 2026,
      dryRun: false,
      target: FINANCE,
      now: NOW,
    },
  );
}

const rowsIn = () => fakes.sheet(FINANCE.id).tab(DEC).grid.length - 1;
const linesIn = () => fakes.sheet(tool.id).tab(LEDGER_TAB).grid.length - 4;

/** Google applies this spreadsheet's next write, then answers with an error: the client can't tell. */
function answerAfterApplying(id: string, status: number): void {
  const sheet = fakes.sheet(id);
  sheet.afterWrite = () => {
    sheet.afterWrite = null;
    const listTabs = sheet.listTabs.bind(sheet);
    sheet.listTabs = async () => {
      sheet.listTabs = listTabs;
      throw new GoogleError(status, "The service is currently unavailable.");
    };
  };
}

describe("the two writes over the real Sheets wrapper, on the Google stand-in", () => {
  it("writes the rows to the finance sheet, then their lines to the tool spreadsheet, and checks both", async () => {
    const result = await run();
    expect([result.fatal, result.problems, result.writes]).toEqual([null, [], { rows: "applied", record: "applied" }]);
    const writes = standIn.requests.filter((r) => r.method === "POST").map((r) => r.path);
    expect(writes.filter((p) => p.includes(FINANCE.id) || p.includes(tool.id))).toEqual([
      `/v4/spreadsheets/${FINANCE.id}:batchUpdate`,
      `/v4/spreadsheets/${tool.id}:batchUpdate`,
    ]);
    expect([rowsIn(), linesIn()]).toEqual([2, 2]);
  });

  it("a 503 after the rows were applied: not known, and the rows are in", async () => {
    answerAfterApplying(FINANCE.id, 503);
    const result = await run();
    expect(result.writes).toEqual({ rows: "not known", record: "not applied" });
    expect(result.fatal).not.toContain("nothing was applied");
    expect([rowsIn(), linesIn()]).toEqual([2, 0]);
  });

  it("a 503 after the record was applied: not known, and the lines are in", async () => {
    answerAfterApplying(tool.id, 503);
    expect((await run()).writes).toEqual({ rows: "applied", record: "not known" });
    expect([rowsIn(), linesIn()]).toEqual([2, 2]);
  });

  it("a 400: not applied, and nothing is in", async () => {
    fakes.sheet(FINANCE.id).throwOnBatch = new Error("Invalid requests[0].appendCells");
    const result = await run();
    expect(result.writes).toEqual({ rows: "not applied", record: "not applied" });
    expect(result.fatal).toMatch(/^The write failed and nothing was applied: Invalid requests/);
    expect([rowsIn(), linesIn()]).toEqual([0, 0]);
  });

  it("the per-minute limit, six times over: the record isn't applied, and says so", async () => {
    // Refused from the record's own write on: the rows' write arms it.
    fakes.sheet(FINANCE.id).afterWrite = () => {
      const log = fakes.spreadsheets.sheet(fakes.spreadsheets.ids().find((id) => id !== FINANCE.id && id !== tool.id)!);
      log.afterWrite = () => standIn.failNext(429, 6);
    };
    const result = await run();
    expect(result.writes).toEqual({ rows: "applied", record: "not applied" });
    expect(result.fatal).toMatch(
      /^The 2 rows are in the finance sheet, but their lines couldn't be added.*per-minute limit 6 times/,
    );
    expect([rowsIn(), linesIn()]).toEqual([2, 0]);
  });
});

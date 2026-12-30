// `unlessNoTab`: a tab is read without looking for it first, and the tabs are listed only to say why that failed. By itself,
// and for those who read so, through the real Sheets wrapper to the Google stand-in. Made-up data.

import { OAuth2Client } from "google-auth-library";
import type { sheets_v4 } from "googleapis/build/src/apis/sheets/v4";
import { afterEach, describe, expect, it } from "vitest";
import { cell } from "../src/sandbox/fakes/sheets";
import { unlessNoTab } from "../src/shared/google-errors";
import { googleClients } from "../src/shared/google/clients";
import { Sheets } from "../src/shared/google/sheets";
import { ITEM_COLUMNS, ITEMS_TAB } from "../src/shared/items/line";
import { ItemReader, NoItemsTab } from "../src/shared/items/store";
import { readRuleCells } from "../src/shared/rules/load";
import { readLockRecord } from "../src/shared/run-lock/lock";
import { FREE_RECORD, RUN_LOCK_HEADERS, RUN_LOCK_TAB } from "../src/shared/run-lock/record";
import { startGoogleStandIn } from "./google-stand-in";

const RULE_TABS = ["Vendors", "Credits", "Tags", "Categories"];

describe("a read of a tab that may not be there", () => {
  const listing = (titles: string[]) => {
    const calls = { listed: 0 };
    const listTabs = async () => (calls.listed++, titles.map((title) => ({ title })));
    return { calls, sheets: { listTabs } };
  };
  const failing = (over: object) => () => Promise.reject(Object.assign(new Error("Made up"), over));

  it("costs no look at the tabs when it works", async () => {
    const { calls, sheets } = listing([]);
    expect(await unlessNoTab(sheets, ["One"], async () => "read")).toBe("read");
    expect(calls.listed).toBe(0);
  });

  it.each([{ status: 400 }, { code: 400 }, { code: "400" }])(
    "is null when it fails with %j and a tab isn't there, and fails when they all are",
    async (over) => {
      expect(await unlessNoTab(listing(["One"]).sheets, ["One", "Two"], failing(over))).toBeNull();
      await expect(unlessNoTab(listing(["One", "Two"]).sheets, ["One", "Two"], failing(over))).rejects.toThrow(
        "Made up",
      );
    },
  );

  it.each([{ status: 429 }, { status: 503 }, { code: "ECONNRESET" }, { status: 404 }, {}])(
    "fails as it did, and asks nothing more, when Google said %j",
    async (over) => {
      const { calls, sheets } = listing([]);
      await expect(unlessNoTab(sheets, ["One"], failing(over))).rejects.toThrow("Made up");
      expect(calls.listed).toBe(0);
    },
  );
});

describe("on the stand-in", () => {
  let stop: (() => Promise<void>) | null = null;
  afterEach(async () => {
    await stop?.();
    stop = null;
  });
  const start = async () => {
    const standIn = await startGoogleStandIn();
    ({ stop } = standIn);
    const auth = new OAuth2Client();
    auth.setCredentials({ access_token: "made-up" });
    const fake = standIn.spreadsheets.sheet("demo-tool");
    await fake.addTab("Other", [[cell("Made up")]]);
    return { standIn, fake, sheets: new Sheets(auth, "demo-tool", googleClients(auth, standIn.target).sheets) };
  };

  it("a missing tab is no lock record, no rules and no items' tab", async () => {
    const { sheets } = await start();
    expect(await readLockRecord(sheets)).toBeNull();
    expect(await readRuleCells(sheets)).toBeNull();
    await expect(new ItemReader(sheets).read()).rejects.toThrow(NoItemsTab);
  });

  it("one that is there takes one request", async () => {
    const { standIn, fake, sheets } = await start();
    await fake.addTab(RUN_LOCK_TAB, [RUN_LOCK_HEADERS.map((h) => cell(h))]);
    await fake.addTab(ITEMS_TAB, [ITEM_COLUMNS.map((c) => cell(c))]);
    for (const tab of RULE_TABS) await fake.addTab(tab, [[cell(tab)]]);
    standIn.requests.length = 0;
    expect(await readLockRecord(sheets)).toEqual(FREE_RECORD);
    expect(await new ItemReader(sheets).read()).toEqual([]);
    const rules = await readRuleCells(sheets);
    expect(Object.values(rules!.tabs).map((grid) => grid[0]![0]!.text)).toEqual(["Vendors", "Credits", "Tags"]);
    expect(standIn.requests).toHaveLength(3);
  });
});

describe("on answers the stand-in doesn't give", () => {
  type Get = (asked: { ranges?: string[] }) => Promise<{ data: sheets_v4.Schema$Spreadsheet }>;
  const wrapper = (get: Get) => {
    const waits: number[] = [];
    const api = { spreadsheets: { get } } as unknown as sheets_v4.Sheets;
    return { waits, sheets: new Sheets(new OAuth2Client(), "demo-tool", api, async (ms) => void waits.push(ms)) };
  };

  it.each<[string, (sheets: Sheets) => Promise<unknown>]>([
    ["the rule tabs", readRuleCells],
    ["the lock's record", readLockRecord],
    ["the items' tab", (sheets) => new ItemReader(sheets).read()],
  ])("%s: a limit that is spent is waited for once, and the tabs aren't asked for on top of it", async (_, read) => {
    let asked = 0;
    const { sheets, waits } = wrapper(async () => {
      asked++;
      throw Object.assign(new Error("Quota exceeded for quota metric 'Read requests'"), { status: 429 });
    });
    // What the wrapper gives up with has no status of its own.
    await expect(read(sheets)).rejects.toThrow(/its per-minute limit 6 times over 62 s/);
    expect([asked, waits]).toEqual([6, [2000, 4000, 8000, 16000, 32000]]);
  });

  it("a rule tab whose name differs in its capitals is none, if Google answers for it all the same", async () => {
    const own = ["Vendors", "Credits", "tags", "Categories"];
    const { sheets } = wrapper(async ({ ranges }) => ({
      data: { sheets: own.map((title) => ({ properties: { title }, ...(ranges ? { data: [{}] } : {}) })) },
    }));
    await expect(sheets.readTabs(RULE_TABS)).rejects.toThrow('no tab named "Tags"');
    expect(await readRuleCells(sheets)).toBeNull();
  });
});

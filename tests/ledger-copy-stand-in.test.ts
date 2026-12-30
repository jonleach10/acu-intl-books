// ledger-copy through the real Sheets wrapper and googleapis to the Google stand-in: what the real client reads of a
// record's cells is what it writes, and what its errors say of a failed write. Synthetic data only.

import { OAuth2Client } from "google-auth-library";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { googleClients } from "../src/shared/google/clients";
import { Sheets } from "../src/shared/google/sheets";
import type { Ports } from "../src/shared/ports";
import { LEDGER_TAB } from "../src/tools/ledger-copy/run";
import { type GoogleStandIn, startGoogleStandIn } from "./google-stand-in";
import { copy, FINANCE, newNames, OLD_2026, OLD_2027, type World, world } from "./helpers/ledger-copy";

let standIn: GoogleStandIn;
let w: World;
let ports: Ports;

beforeEach(async () => {
  w = await world();
  standIn = await startGoogleStandIn({ driveName: "Demo drive", drive: w.fakes.drive });
  const auth = new OAuth2Client({ clientId: "stand-in", clientSecret: "stand-in" });
  auth.setCredentials({ access_token: "stand-in-token", expiry_date: Date.now() + 3_600_000 });
  const openSheets = async ({ id }: { id: string }) =>
    new Sheets(auth, id, googleClients(auth, standIn.target).sheets, async () => {});
  ports = { ...w.fakes, openSheets };
});
afterEach(async () => {
  expect(standIn.refused, "the stand-in refused a call").toEqual([]);
  await standIn.stop();
});

describe("ledger-copy over the real Sheets wrapper, on the Google stand-in", () => {
  it("copies both records in one write to the tool spreadsheet, and finds them the same", async () => {
    expect(await copy(w, { ports })).toMatchObject({ outcome: "copied", problems: [] });
    expect(w.toolSheet.tab(LEDGER_TAB).grid.slice(4)).toEqual([...OLD_2026().slice(4), ...OLD_2027().slice(4)]);
    const writes = standIn.requests.filter((r) => r.method === "POST").map((r) => r.path);
    expect(writes.filter((p) => p.includes(w.tool.id))).toEqual([`/v4/spreadsheets/${w.tool.id}:batchUpdate`]);
    expect(writes.filter((p) => p.includes(FINANCE[2026]) || p.includes(FINANCE[2027]))).toEqual([]);
    expect(await copy(w, { ports })).toMatchObject({ outcome: "nothing to copy", problems: [] });
  });

  it("a 400: not copied, with none of Google's words", async () => {
    w.toolSheet.throwOnBatch = new Error("Invalid requests[2].appendCells: Musterladen Geheim");
    const result = await copy(w, { ports });
    expect(result.outcome).toBe("not copied");
    expect(result.problems.join()).toMatch(/^The write was refused \(Google answered 400\)/);
    expect(result.problems.join()).not.toContain("Musterladen");
    w.toolSheet.throwOnBatch = null;
    expect(await copy(w, { ports })).toMatchObject({ outcome: "copied", problems: [] });
    expect(newNames(w)).toEqual(["f1", "f2", "f3"]);
  });
});

// cash-balance through the real Sheets wrapper on the Google stand-in, on a Cash tab with every kind of line and its
// balances as formulas, which the sheet works out. Synthetic data only.

import { OAuth2Client } from "google-auth-library";
import { expect, it } from "vitest";
import { sheetRow } from "../src/sandbox/fakes/sheets";
import { googleClients } from "../src/shared/google/clients";
import { Sheets } from "../src/shared/google/sheets";
import { runCashBalance } from "../src/tools/cash-balance/run";
import { startGoogleStandIn } from "./google-stand-in";
import { type Typed, typeLineOn } from "./helpers/cash-world";

const LINES: Typed[] = [
  { kind: "withdrawal", date: "01.01.2027", vendor: "", amount: 2220, category: "", details: "CASH CARRIED OVER" },
  { kind: "withdrawal", date: "05.01.2027", vendor: "Example Bank", amount: 11100, receipt: "N/A" },
  { kind: "fee", date: "05.01.2027", vendor: "Example Bank", amount: 444, receipt: "N/A" },
  { kind: "payment", date: "08.01.2027", vendor: "Example Kiosk", amount: 4440, receipt: "Paper" },
];

it("agrees with the sheet's own balance: 22.20 and 111.00 less 4.44 and 44.40 is 84.36", async () => {
  const standIn = await startGoogleStandIn({ driveName: "Demo drive" });
  try {
    const auth = new OAuth2Client({ clientId: "stand-in", clientSecret: "stand-in" });
    auth.setCredentials({ access_token: "stand-in-token", expiry_date: Date.now() + 3_600_000 });
    const held = standIn.spreadsheets.add("demo-sheet");
    const bank = { date: "05.01.2027", vendor: "Example Bank", amount: "€111.00", category: "CASH WITHDRAW" };
    await held.addMonth("(1) January 2027", [sheetRow(bank)]);
    await held.addTab("Cash");
    for (const line of LINES) await typeLineOn(held, line);

    const sheets = new Sheets(auth, "demo-sheet", googleClients(auth, standIn.target).sheets);
    const { balance } = await runCashBalance(
      { sheets, loadManifest: () => ({ entries: [] }) },
      { sheetLabel: "Test copy", today: "2027-01-12" },
    );
    expect((await sheets.readCells("Cash")).map((r) => r[5]!.text)).toEqual(["€22.20", "€133.20", "€128.76", "€84.36"]);
    expect(balance.totals.unaccountedCents).toBe(8436);
    expect([balance.balanceMismatches, balance.missingOnCashTab, balance.missingOnMonthTabs]).toEqual([[], [], []]);
    expect(standIn.refused).toEqual([]);
  } finally {
    await standIn.stop();
  }
});

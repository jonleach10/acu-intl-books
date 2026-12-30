// A receipt of two pages whose filing the log has no move of, for the undo scenes: the admin filed it on a bank line as
// Google stopped answering, so its pages stayed in the inbox, and the next run moved them to October's folder as a change of
// its own. Both go through the write path, as the app's own do. Made up on the demo's data.

import {
  monthFolderPath,
  receiptsInboxPath,
  resolveDriveTarget,
  resolveSpreadsheet,
  type SpreadsheetTarget,
} from "../../shared/config";
import { newRunId } from "../../shared/run-lock/record";
import { findHeader } from "../../shared/sheet-cells";
import { VERSION } from "../../shared/version";
import { withLog } from "../../shared/write-path/run";
import { V } from "../demo-data/bookings";
import { DEMO_ADMIN_EMAIL } from "../demo-data/sharing";
import type { FinishedDemo } from "../run";

const OCTOBER = "(10) October 2026";
const BOOKED = "08.10.2026";

export async function plantLateMove({ fakes, ports, program, toolSpreadsheetId }: FinishedDemo): Promise<void> {
  const target = resolveDriveTarget(program, {});
  const from = fakes.drive.addPath(receiptsInboxPath(program, target, 2026));
  const to = fakes.drive.addPath(monthFolderPath(program, target, 2026, 10));
  const pages = [1, 2].map((n) => fakes.drive.putFile(from, `Scan page ${n}.pdf`, Buffer.from(`A made-up page ${n}`)));

  const toolSpreadsheet: SpreadsheetTarget = {
    ...{ id: toolSpreadsheetId, isProduction: false },
    label: "the demo tool spreadsheet",
  };
  const logged = (why: string, holdsLock: boolean, end: string) =>
    withLog(ports, {
      ...{ run: newRunId(ports.now(), 0, end), person: `The admin (${DEMO_ADMIN_EMAIL})`, via: "app" },
      ...{ version: VERSION, why, holdsLock, toolSpreadsheet },
    });

  const finance = resolveSpreadsheet(program, {});
  const october = ports.sheet(finance.id).tab(OCTOBER);
  const { columns } = findHeader(
    october.grid.map((r) => r.map((c) => c.text)),
    ["Date", "Vendor", "Amount", "Receipt"],
  );
  const row = october.grid.findIndex(
    (r) => r[columns.Date!]?.text === BOOKED && r[columns.Vendor!]?.text === V.chemist.name,
  );
  if (row < 0) throw new Error("The demo's October has no line to file the receipt on");
  // The combined file is the first of its name, and the pages come after it.
  const amount = october.grid[row]![columns.Amount!]!.text;
  const nameOf = (n: number) => `${V.chemist.name}_${amount}_${BOOKED}(${n}).pdf`;

  const click = logged("Filed by the admin", false, "7a37c1");
  const sheets = await click.openSheets(finance);
  const { sheetId } = (await sheets.listTabs()).find((t) => t.title === OCTOBER)!;
  const drive = await click.openDrive();
  const combined = await click.under("filing", "Filed by the admin", async () => {
    const bytes = Buffer.from("Both made-up pages");
    const { id } = await drive.upload({ folderId: to, name: nameOf(1), bytes, mimeType: "application/pdf" });
    const uri = `https://drive.google.com/file/d/${id}/view`;
    await sheets.writeCells(sheetId, [{ row, col: columns.Receipt!, value: { kind: "fileChip", uri } }]);
    return id;
  });

  const run = logged("Bring in receipts", true, "7a37c2");
  await run.start();
  await run.under("scan", "Filed: its row had it already, and its scan was still in the inbox", async () => {
    const moving = await run.openDrive();
    for (const [i, { id }] of pages.entries())
      await moving.moveFile(id, { from, to, name: nameOf(i + 2), appProperties: { mergedInto: combined } });
  });
  await run.finish("1 receipt on a bank line moved out of the inbox");
}

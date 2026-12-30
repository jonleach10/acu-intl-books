// What the Missing Receipt Form's scenes start from, beside the demo's own lines with no receipt: two October payments in
// the finance sheet, one over the form's limit, and one with a long name that neither the bank's export nor the import record
// has, so the admin has to say that it was a payment, and how. The export is kept in Drive, as an import by the app keeps
// it, so the form of any other line says that itself. The blank form is an empty page and the signature a picture of one
// pixel. Made up.

import { bankStatementsPath, resolveDriveTarget } from "../../shared/config";
import { formatMoney } from "../../shared/money";
import type { Program } from "../../shared/program";
import { limitOf, putBlankForm } from "../app-steps/forms";
import type { BankExport } from "../demo-data/bank-csv";
import type { FakePorts } from "../fakes/ports";
import { cell, type FakeSheets } from "../fakes/sheets";

const OCTOBER = "(10) October 2026";

/** The first is a little over the limit that the demo's Settings have. */
const paymentsOf = (program: Program): readonly Record<string, string>[] => [
  {
    ...{ Date: "23.10.2026", Vendor: "Fiktiv Klavierbau", Amount: formatMoney(limitOf(program) + 4500) },
    Category: "House Items",
  },
  {
    ...{ Date: "24.10.2026", Vendor: "Musterstadtbuchhandelsgesellschaft am Musterplatz", Amount: "€12.80" },
    Category: "Office Supplies",
  },
];

export async function plantForms(
  finance: FakeSheets,
  drive: FakePorts["drive"],
  { program, bank }: { program: Program; bank: BankExport },
): Promise<void> {
  const { grid } = finance.tab(OCTOBER);
  const columns = grid[0]!.map((c) => c.text);
  for (const payment of paymentsOf(program)) grid.push(columns.map((column) => cell(payment[column] ?? "")));
  const target = resolveDriveTarget(program, {});
  const exports = drive.addPath(bankStatementsPath(program, target, 2026, program.bankStatementsFolder!));
  drive.putFile(exports, bank.fileName, new TextEncoder().encode(bank.text), "text/csv");
  await putBlankForm(drive, program);
}

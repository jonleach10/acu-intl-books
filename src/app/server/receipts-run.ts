// The run that brings in receipts: from email and from the receipts inbox, onto the needs-attention list. What it does is
// bring-in.ts's; here it gets what the app has for it.

import { join } from "node:path";
import { PlainError } from "../../shared/plain-error";
import { bringInSteps } from "../../tools/receipts-inbox/bring-in";
import { plural } from "./month-words";
import { rulesIn } from "./rules-in";
import type { RunKindDef } from "./runs";

export const NO_READER = "The app can't read receipts on this Mac. Call support.";

export const BRING_IN_RECEIPTS: RunKindDef = {
  what: "Bring in receipts",
  usesAmazon: false,
  steps: async ({ ports, runId, lockLost, program, targets, receiptsOnThisMac, workFolder }) => {
    if (receiptsOnThisMac === null) throw new PlainError(NO_READER);
    const { financeSheets, tool, drive } = targets;
    return bringInSteps({
      ports,
      runId,
      lockLost,
      program,
      financeSheets,
      tool,
      target: drive(),
      rules: async () => (await rulesIn(await ports.openSheets(tool))).vendors,
      onMac: receiptsOnThisMac,
      localDir: join(workFolder, "receipts"),
    });
  },
  finished: ({ emailed = 0, read = 0, added = 0, labelled = 0 }) =>
    [
      ...(emailed > 0 ? [`Brought in ${plural(emailed, "receipt")} from email`] : []),
      `${emailed > 0 ? "read" : "Read"} ${read}`,
      `${added} new on the list`,
      ...(labelled > 0 ? [`labelled ${plural(labelled, "email")}`] : []),
    ].join("; "),
};

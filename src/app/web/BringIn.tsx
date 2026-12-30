// The New Receipts card on the Months page: Bring In Receipts, followed step by step and receipt by receipt, with Stop
// between them. It draws what run-panel.ts says and decides nothing itself.

import { BRING_IN_RUN } from "./run-panel";
import { RunCard } from "./RunPanel";
import type { StuckPanelLinks } from "./StuckPanel";
import type { Runs } from "./useRuns";

export function BringIn({ runs, links }: { runs: Runs; links: StuckPanelLinks }) {
  return (
    <RunCard
      id="bring-in"
      title="New Receipts"
      view={runs.receipts}
      onStart={() => runs.start(BRING_IN_RUN)}
      onStop={runs.stop}
      done="Steps done"
      above={runs.view.stuck?.problemId}
      links={links}
    >
      Gets receipts from email and from the receipts inbox, reads them on this Mac and looks for each one's bank line.
      Nothing is filed until you confirm it. If you stop it, it stops after the receipt or step it's on and keeps what
      it did.
    </RunCard>
  );
}

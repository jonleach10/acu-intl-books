// Part of step 12: the admin imports the bank's next file in the app.

import type { ImportPreview, ImportRefused } from "../../app/api";
import type { Program } from "../../shared/program";
import { MarkdownReport } from "../../shared/report";
import { type BankExport, fromAnotherAccount, NEW_ROWS, nextFile } from "../demo-data/bank-csv";
import type { FakePorts } from "../fakes/ports";
import { copyOf, HOST, readEvents, sandboxApp, TOKEN } from "./app";

export interface AppImportSeam {
  /** What was done, and what came of it. */
  steps: { did: string; result: string }[];
  /** True when every part came out as it should. */
  ok: boolean;
  report: MarkdownReport;
}

/**
 * On a copy of the demo as step 12 leaves it, so nothing here shows in a later step or a scene. The next file holds all of
 * step 3's rows and two new ones: its preview says so, and importing it keeps the file in Drive, adds the two rows, in a
 * new month tab, and marks the one that needs no receipt. Step 3's own file is only kept. The same file again has nothing
 * to do, and another account's file is refused.
 */
export async function driveAppImport(
  withTool: Program & { testToolSpreadsheetId: string },
  from: FakePorts,
  bank: BankExport,
  opts: { today: string; log: (line: string) => void },
): Promise<AppImportSeam> {
  const ports = copyOf(withTool, from);
  const { send, preview, run } = await bankFiles(sandboxApp(withTool, ports, opts.log), bank.fileName);

  const steps: AppImportSeam["steps"] = [];
  let ok = true;
  const told = (did: string, result: string, good: boolean): void => {
    steps.push({ did, result });
    ok &&= good;
  };

  const next = nextFile(bank, from.now());
  const shown = await preview(next);
  const counts = shown.state === "ready" ? shown.counts : { new: 0, alreadyIn: 0, pending: 0, beforeStart: 0 };
  told(
    "Preview the bank's next file, which holds step 3's rows too",
    `${counts.new} new, ${counts.alreadyIn} already in, ${counts.pending} pending`,
    counts.new === NEW_ROWS.length && counts.alreadyIn > 0,
  );

  /** The files in Bank statements, and whether each is one of these byte for byte. */
  const inDrive = (...texts: string[]) => {
    const { drive } = ports;
    const folder = drive.folders.find((f) => f.name === withTool.bankStatementsFolder);
    const files = drive.files.filter((f) => f.folderId === folder?.id);
    const same = files.every((f) => texts.some((t) => Buffer.from(t).equals(drive.bytes.get(f.id)!)));
    return `${files.length} in Bank statements, the same bytes: ${same ? "yes" : "NO"}`;
  };

  const digest = shown.state === "ready" ? shown.digest : "";
  const end = `${await run(next, digest)}; ${inDrive(next)}`;
  told(
    "Import it",
    end,
    end ===
      `finished, 1 kept, ${NEW_ROWS.length} imported, 1 months, 1 marked; 1 in Bank statements, the same bytes: yes`,
  );

  // Step 3 imported it from the command line, which keeps no file.
  const earlier = await preview(bank.text);
  const kept = `${await run(bank.text, earlier.state === "ready" ? earlier.digest : "")}; ${inDrive(next, bank.text)}`;
  told(
    "Import step 3's file, which has no new rows and isn't kept yet",
    kept,
    kept === "finished, 1 kept, 0 imported, 0 months, 0 marked; 2 in Bank statements, the same bytes: yes",
  );

  const again = await preview(next);
  const same = await send("/api/import", next, again.state === "ready" ? again.digest : "");
  const { error } = (await same.json()) as ImportRefused;
  told(
    "Import the same file again",
    `refused (${same.status}): ${error}`,
    same.status === 409 && again.state === "ready" && again.counts.new === 0,
  );

  const other = fromAnotherAccount(bank, next);
  const otherShown = await preview(other);
  const otherSent = await send("/api/import", other, digest);
  const { error: why } = (await otherSent.json()) as ImportRefused;
  told(
    "Import a file from another account",
    `refused (${otherSent.status}): ${why}`,
    otherSent.status === 409 && otherShown.state === "refused" && otherShown.kind === "other-account",
  );

  const report = new MarkdownReport()
    .heading(1, "Sandbox: a bank import in the app")
    .paragraph(
      `${opts.today}. The app, on a copy of the demo as it is after step 12's run, so the rest of the cycle doesn't see it (Seam 1).`,
    )
    .table(
      ["What", "Result"],
      steps.map((s) => [s.did, s.result]),
    )
    .paragraph(`Imported as it should be: ${ok ? "yes" : "NO"}.`);
  return { steps, ok, report };
}

/** What the admin does with a bank file in the app: `run` imports it, and says how the run ended. */
export async function bankFiles(app: ReturnType<typeof sandboxApp>, fileName: string) {
  const launch = await app.request(`/?token=${TOKEN}`, { headers: { host: HOST } });
  const headers = {
    host: HOST,
    origin: `http://${HOST}`,
    cookie: (launch.headers.get("set-cookie") ?? "").split(";")[0]!,
  };
  const send = (path: string, text: string, digest?: string) => {
    const body = new FormData();
    body.set("file", new File([text], fileName, { type: "text/csv" }));
    if (digest !== undefined) body.set("digest", digest);
    return app.request(path, { method: "POST", headers, body });
  };
  const preview = async (text: string) => (await (await send("/api/import/preview", text)).json()) as ImportPreview;
  const run = async (text: string, digest: string): Promise<string> => {
    const started = await send("/api/import", text, digest);
    if (started.status !== 202) return `refused (${started.status})`;
    const { runId } = (await started.json()) as { runId: string };
    const events = readEvents(await (await app.request(`/api/runs/${runId}/events`, { headers })).text());
    const done = events.find((e) => e.type === "done");
    if (done?.type !== "done") return `refused (${started.status})`;
    const { kept = 0, imported = 0, months = 0, marked = 0 } = done.counts;
    return `${done.outcome}, ${kept} kept, ${imported} imported, ${months} months, ${marked} marked`;
  };
  return { send, preview, run };
}

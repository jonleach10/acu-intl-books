// Part of step 12: the admin reports a problem in the app. Google Drive is out of reach at first, so the report stays
// on this Mac, and Send Again saves it in Google Drive.

import type { Refused, ReportPreview, ReportSent, SupportView } from "../../app/api";
import { REPORTS_FOLDER } from "../../app/server/report-drive";
import { LOG_COLUMNS, LOG_TAB, logName } from "../../shared/log/format";
import type { Ports } from "../../shared/ports";
import type { Program } from "../../shared/program";
import { MarkdownReport } from "../../shared/report";
import { googleDown } from "../fakes/google-down";
import type { FakePorts } from "../fakes/ports";
import { copyOf, HOST, sandboxApp, TOKEN } from "./app";

export interface AppReportSeam {
  /** What was done, and what came of it. No report's name: a part of it is drawn anew each time. */
  steps: { did: string; result: string }[];
  /** True when every part came out as it should. */
  ok: boolean;
  report: MarkdownReport;
}

/** The network's own words in the error, which only the second file may hold. */
const ERRORS_WORDS = "getaddrinfo";

/**
 * On a copy of the demo as undo finds it, so nothing here shows in a later step or a scene. The months can't be read, the
 * admin sends the report of that problem, and presses Send Again twice: once Drive can be reached, and once more.
 */
export async function driveAppReport(
  withTool: Program & { testToolSpreadsheetId: string },
  from: FakePorts,
  finance: { id: string; toolFolder: string },
  opts: { today: string },
): Promise<AppReportSeam> {
  const fakes = copyOf(withTool, from);
  const ports: Ports = {
    ...fakes,
    openSheets: async (target) => {
      if (target.id === finance.id) throw googleDown(finance.id);
      return fakes.openSheets(target);
    },
  };
  // Not in the run's log: a problem's ID is drawn anew each time, and a line of code moves.
  const served: string[] = [];
  const app = sandboxApp(withTool, ports, (line) => void served.push(line));
  const launch = await app.request(`/?token=${TOKEN}`, { headers: { host: HOST } });
  const cookie = (launch.headers.get("set-cookie") ?? "").split(";")[0]!;
  const get = async <T>(path: string): Promise<T> =>
    (await (await app.request(path, { headers: { host: HOST, cookie } })).json()) as T;
  const post = async <T>(path: string, body: object): Promise<T> => {
    const res = await app.request(path, {
      method: "POST",
      headers: { host: HOST, cookie, origin: `http://${HOST}`, "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    return (await res.json()) as T;
  };

  const steps: AppReportSeam["steps"] = [];
  let ok = true;
  const told = (did: string, result: string, good: boolean): void => {
    steps.push({ did, result });
    ok &&= good;
  };
  const waiting = async () => (await get<SupportView>("/api/support")).unsent.length;

  const logBefore = (await logRows(fakes, finance.toolFolder)).length;
  const { problemId } = await get<Refused>("/api/months");
  const words = "The months didn't load this morning.";
  const shown = await post<ReportPreview>("/api/problems/report/preview", { problemId: problemId ?? null, words });
  const named = /^Error text: beside this report, /m.test(shown.text);
  told(
    "Show the Report, for months that can't be read",
    `${/^What went wrong: .*$/m.exec(shown.text)?.[0]} It ${named ? "names" : "DOESN'T name"} the file with the error's text`,
    named && shown.text.includes(words) && !shown.text.includes(ERRORS_WORDS),
  );

  const { findFolders } = fakes.drive;
  fakes.drive.findFolders = async () => {
    throw googleDown(finance.toolFolder);
  };
  const first = await post<ReportSent>("/api/problems/report/send", { previewId: shown.previewId });
  const kept = await waiting();
  told(
    "Send to Support, with Google Drive out of reach",
    `${first.saved}; ${first.message} ${kept} on this Mac, ${filesIn(fakes).length} in Google Drive`,
    first.saved === "mac-only" && first.sendAgain === true && kept === 1 && filesIn(fakes).length === 0,
  );

  fakes.drive.findFolders = findFolders;
  const again = () => post<ReportSent>("/api/problems/report/send-again", { reportName: shown.reportName });
  const second = await again();
  const left = await waiting();
  told(
    "Send Again, once it can be reached",
    `${second.saved}; ${second.message} ${left} on this Mac alone`,
    second.saved === "drive" && left === 0,
  );

  const [error, report, ...more] = filesIn(fakes);
  const same = report === shown.text;
  const apart = error?.includes(ERRORS_WORDS) === true && !report?.includes(ERRORS_WORDS);
  told(
    `Read what is in ${REPORTS_FOLDER}`,
    `${2 + more.length} files; the report is ${same ? "the previewed text, to the byte" : "NOT the previewed text"}; the error's words are ${apart ? "in the other file only" : "NOT where they should be"}`,
    same && apart && more.length === 0,
  );

  const logged = (await logRows(fakes, finance.toolFolder)).slice(logBefore);
  const changes = new Set(logged.map((r) => r.Change)).size;
  told(
    "Read the log",
    `${logged.map((r) => r.Kind).join(", ")}: ${changes} change by ${[...new Set(logged.map((r) => r.Via))].join(", ")}`,
    logged.map((r) => r.Kind).join() === "folder made,file uploaded,file uploaded" &&
      changes === 1 &&
      logged.every((r) => r.Via === "app"),
  );

  const third = await again();
  const files = filesIn(fakes).length;
  told("Send Again once more", `${third.saved}; still ${files} files`, third.saved === "drive" && files === 2);

  const said = served.filter((line) => line.includes(ERRORS_WORDS)).length;
  told(
    "Read the server's own lines",
    `${served.length} lines, ${said} with the error's words`,
    served.length === 2 && said === 0,
  );

  const out = new MarkdownReport()
    .heading(1, "Sandbox: a problem report in the app")
    .paragraph(
      `${opts.today}. The app, on a copy of the demo as it is after step 12's clicks, so the rest of the cycle doesn't see it (Seam 1). Google can't be reached for the finance sheet.`,
    )
    .table(
      ["What", "Result"],
      steps.map((s) => [s.did, s.result]),
    )
    .paragraph(`Saved as it should be: ${ok ? "yes" : "NO"}.`);
  return { steps, ok, report: out };
}

/** The text of each file in the reports' folder, in the order they were made. */
function filesIn({ drive }: FakePorts): string[] {
  const folders = drive.folders.filter((f) => f.name === REPORTS_FOLDER).map((f) => f.id);
  return drive.files
    .filter((f) => folders.includes(f.folderId))
    .map((f) => new TextDecoder().decode(drive.bytes.get(f.id)));
}

/** The year's log, each row by its columns. */
async function logRows(ports: FakePorts, toolFolder: string): Promise<Record<string, string>[]> {
  const id = await ports.drive.findSpreadsheet(toolFolder, logName(ports.now().getFullYear()));
  if (id === null) throw new Error("The demo has no log");
  const rows = (await ports.sheet(id).readCells(LOG_TAB)).slice(1);
  return rows.map((r) => Object.fromEntries(LOG_COLUMNS.map((c, i) => [c, r[i]?.text ?? ""])));
}

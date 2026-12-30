// What importing the bank's CSV export would do. It only reads and takes no lock, so it answers while a run holds it, and
// it keeps nothing: the screen sends the file again to import it. The file and its name come in the request's body, and
// neither reaches an address, the server's log or a problem. What it says is import-preview.ts's.

import type { Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import { resolveToolSpreadsheet } from "../../../shared/config";
import type { ImportPreview, Refused } from "../../api";
import { type BankFile, importPreview, MAX_FILE_BYTES, refused } from "../import-preview";
import { logReader } from "../log-reader";
import type { RouteModule } from "../routes";
import { otherRun } from "../runs";
import { toldWhy } from "../told";
import { CHECK_WRITE, readOnlyPorts } from "../work-ports";
import { settingsRefusal } from "./runs";

export { MAX_FILE_BYTES };
/** Room for what the form puts around the file: its boundaries, and the file's name. */
const FORM_BYTES = 64_000;

export const NO_FILE = "No file came with the request. Choose the file again.";
export const PREVIEW_FAILED = "Couldn't check the file. Try again, and call support if it keeps happening.";
export const TOO_BIG = refused(
  "too-big",
  "This file is over 5 MB, which is too big for a bank export. Check that you chose the CSV export, or download a shorter period.",
);

/** Refuses a request whose body can't be a bank export's before all of it is read. */
export const fileLimit = (tooBig: (c: Context) => Response) =>
  bodyLimit({ maxSize: MAX_FILE_BYTES + FORM_BYTES, onError: tooBig });

/** The request's `file` as it came, and its form; null when it holds none. */
export async function fileIn(
  c: Context,
): Promise<{ form: FormData; tooBig: boolean; read: () => Promise<BankFile> } | null> {
  const form = await c.req.formData().catch(() => null);
  const file = form?.get("file");
  if (!form || !(file instanceof File)) return null;
  const read = async () => ({ name: file.name, bytes: new Uint8Array(await file.arrayBuffer()) });
  return { form, tooBig: file.size > MAX_FILE_BYTES, read };
}

export const importPreviewRoutes: RouteModule = {
  name: "import-preview",
  mount(app, { opts, portsFor, dropPorts, settings, runs, runDeps, problems }) {
    const tooBig = (c: Context) => c.json(TOO_BIG satisfies ImportPreview);
    app.post("/api/import/preview", fileLimit(tooBig), async (c) => {
      const file = await fileIn(c);
      if (file === null) return c.json({ error: NO_FILE } satisfies Refused, 400);
      if (file.tooBig) return tooBig(c);

      // They name the finance sheets, the bank format and the formats shown, so without them it would be a guess.
      const unusable = settingsRefusal(problems, c, "settings");
      if (unusable !== null) return c.json(unusable, 422);
      const program = c.get("program");
      try {
        const production = settings.production();
        const tool = resolveToolSpreadsheet(program, { production });
        const ports = readOnlyPorts(portsFor(program), CHECK_WRITE);
        const logs = logReader(ports, program, { production })!;
        const deps = runDeps(program);
        const { financeSheets, drive } = deps.targets();
        const addsCashLines = runs.kind("import-bank-file")?.addsCashLines;
        const other = () => otherRun(deps, opts.thisMac.host);
        const preview = await importPreview(
          { ports, program, financeSheets, tool, drive, logs, otherRun: other, addsCashLines },
          await file.read(),
        );
        return c.json(preview satisfies ImportPreview);
      } catch (err) {
        dropPorts(program);
        const { id: problemId } = problems.recordError(err, {
          source: "import-preview",
          fallback: "read-failed",
          withoutText: true,
          program,
        });
        opts.log(`POST /api/import/preview: ${problems.forLog(problemId)}`);
        // The app's own words, such as that a finance sheet has another year's month tab.
        return c.json({ error: toldWhy(err, PREVIEW_FAILED), problemId } satisfies Refused, 502);
      }
    });
  },
};

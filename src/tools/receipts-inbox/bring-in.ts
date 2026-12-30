// Bringing in receipts, as the steps of a run: the emailed ones go into the inbox, every new scan is read on this Mac and
// put on the needs-attention list with the bank line it looks like, and the emails that are done with get their label. The
// app reaches all of that through here.
//
// - It files nothing, moves nothing and stores no reading: the admin's click does that.
// - It covers every year with an open finance sheet. Each has folders of its own, and a receipt from either may be on a
//   line of either sheet, so they are read and judged together.
// - Emails first, so that what came by email is read in the same run. Labels last: they say what the admin decided since
//   the last run, so an email keeps its waiting label until the run after the click.
// - A Stop while it reads ends the run after that receipt. Those read are on the list, and no email is labelled.
// - Gmail has no test copy, so off production the two email steps only say what they would do.
// - An email with something attached that didn't come in keeps its label, whatever became of its documents.
// - No line here has a vendor, a sender, an amount or a message's ID in it, but for one case: an email that something was
//   left out of is named by its sender and day, so that the admin can find it (`namedEmails`). Nothing else of it is said,
//   no subject and no file name. What the email functions log is let go of, since it has all of them.

import { type DriveTarget, receiptsInboxPath, type SpreadsheetTarget } from "../../shared/config";
import type { CalendarDate } from "../../shared/dates";
import { type ItemLine, stateOf } from "../../shared/items/line";
import { ItemReader } from "../../shared/items/store";
import { PlainError } from "../../shared/plain-error";
import type { Program } from "../../shared/program";
import type { VendorNames } from "../../shared/reading/free/vendors";
import type { Step, StepContext } from "../../shared/run-steps";
import type { LoggedPorts } from "../../shared/write-path/run";
import { KeptExports } from "../import-bank-statement/kept-exports";
import { DriveScanStore } from "./drive-scan-store";
import { existingInboxes, listInboxes } from "./inboxes";
import { runLabelEmail } from "./label-email";
import type { Manifest, ManifestEntry } from "./manifest";
import { pullEmail, type PullEmailResult, targetFoldersFor } from "./pull-email";
import { READING_STEP, readingStep, type ScansToRead } from "./reading-step";
import { newestYear, type ReceiptsOnThisMac } from "./receipt-look";
import type { LoadedScans } from "./scans";
import { type LinesPort, readImportRecord } from "./sheet-lines";
import { storeReadingItems } from "./store-items";

export interface BringInWork {
  /** The run's logged ports. */
  ports: Pick<
    LoggedPorts,
    "openSheets" | "openDrive" | "openGmail" | "under" | "assign" | "refused" | "now" | "printHtml"
  >;
  runId: string;
  /** The run lock's. Asked before each write; once true, nothing more is written. */
  lockLost: () => boolean;
  program: Program;
  /** Each open finance sheet by itself: the joined ones leave out the import record, which has when a card was used. */
  financeSheets: readonly { year: number | null; target: SpreadsheetTarget }[];
  tool: SpreadsheetTarget;
  target: DriveTarget;
  /** The vendor rules, which the app reads: no tool may read the rule tabs. */
  rules: () => Promise<readonly VendorNames[]>;
  onMac: ReceiptsOnThisMac;
  /** The same folder the receipts' pages use, so no receipt is read twice on one Mac. */
  localDir: string;
  /** As `PullEmailOptions.photosComeIn`: for the tests alone. */
  photosComeIn?: boolean;
}

export const NO_INBOX = "There's no receipts inbox in Google Drive for an open year. Call support.";
/** The run looks at the lock only before a step, so its last one has to say that the lock went. */
export const LOCK_LOST_AT_END =
  "This Mac may have lost the run lock before the end, so something may be left to do. What the run did is kept. Start it again to do the rest.";

interface Year {
  year: number;
  sheets: LinesPort;
}

/** The run's steps. Only reads. Throws a PlainError when the run can't work, before anything is logged. */
export async function bringInSteps(work: BringInWork): Promise<Step[]> {
  const { ports, program, target, tool, lockLost } = work;
  const drive = await ports.openDrive();
  const years: Year[] = [];
  for (const of of work.financeSheets) {
    const sheets = await ports.openSheets(of.target);
    // As a receipt's page tells it, so a receipt on the list has a page.
    years.push({ year: of.year ?? newestYear(await sheets.listTabs()) ?? ports.now().getFullYear(), sheets });
  }
  years.sort((a, b) => b.year - a.year);
  const inboxPaths = await existingInboxes(
    drive,
    years.map(({ year }) => receiptsInboxPath(program, target, year)),
  );
  if (inboxPaths.length === 0) throw new PlainError(NO_INBOX);
  // The years on each side of those read. A year that is finished, or not open yet, can still have receipts in its inbox:
  // none of them is brought in again, or taken for gone.
  const open = years.map((y) => y.year);
  const beside = [...new Set(open.flatMap((y) => [y - 1, y + 1]))].filter((y) => !open.includes(y));
  const besideInboxes = await existingInboxes(
    drive,
    beside.map((year) => receiptsInboxPath(program, target, year)),
  );
  const toolSheets = await ports.openSheets(tool);
  const items = new ItemReader(toolSheets);
  await items.read();

  /** What the first step saw of the waiting emails; null when it looked at none. */
  let emails: WaitingEmails | null = null;
  let manifest: Manifest = { entries: [] };
  const isLive = target.isProduction;

  const getEmail: Step = {
    name: "Getting receipts from email",
    async run(ctx) {
      const gmail = await ports.openGmail();
      const label = program.emailLabel;
      if ((await gmail.labelId(label)) === null) {
        ctx.line(`Gmail has no label called "${label}", so no email was looked at`);
        return;
      }
      const result = await pullEmail(
        {
          gmail,
          drive,
          print: ports.printHtml,
          pictures: work.onMac.pictures,
          log: () => {},
          keys: ports,
          shouldStop: lockLost,
        },
        {
          dryRun: !isLive,
          label,
          query: null,
          // Uploads go to the first.
          inboxPaths: [...inboxPaths, ...besideInboxes],
          localDir: work.localDir,
          manifest: { entries: [] },
          targetFolders: [...open, ...beside].map((year) => targetFoldersFor(program, target, year)),
          uploadOnly: true,
          photosComeIn: work.photosComeIn,
        },
      );
      const { pulled, problems, unfinished, parts, leftOut, leftOutFrom, smallPictures } = result;
      const broughtIn = new Set(pulled.map((p) => p.messageId));
      emails = { parts, broughtIn, leftOut: new Set(leftOut), leftOutFrom };
      const came = pulled.length;
      if (came > 0) {
        const photos = pulled.filter((p) => p.kind === "photo").length;
        const among = photos > 0 ? `, with ${counted(photos, "photo")} among them` : "";
        const from = `${counted(came, "receipt")}${isLive ? " came in" : ""} from ${counted(broughtIn.size, "email")}${among}`;
        ctx.line(isLive ? from : `Would bring in ${from}`);
        if (isLive) ctx.count("emailed", came);
      } else if (problems.length === 0 && unfinished.length === 0) ctx.line("No new receipts in email");
      if (problems.length > 0)
        ctx.line(`${counted(problems.length, "email")} not brought in whole: The next run tries again`);
      if (smallPictures > 0) {
        ctx.count("smallPictures", smallPictures);
        ctx.line(smallPicturesLine(result));
      }
    },
  };

  const read: Step = {
    name: READING_STEP,
    async run(ctx) {
      const { localDir, onMac } = work;
      const scans = scansOfYears(years, (of) => {
        const at = { program, target, year: of.year, localDir };
        return new DriveScanStore({ drive, sheets: of.sheets, disk: onMac.disk }, at);
      });
      const loaded = await scans.load();
      manifest = loaded.manifest;
      const stored = await lessOtherYears(drive, await items.read(), loaded, besideInboxes);
      let withLine = 0;
      const counting: StepContext = {
        ...ctx,
        count: (name, n) => {
          if (name === "withLine") withLine += n;
          ctx.count(name, n);
        },
      };
      const step = readingStep(
        {
          scans: { load: async () => loaded, localFile: scans.localFile },
          ...onMac,
          sheets: years.map((y) => y.sheets),
          // As a receipt's page takes it, so that the two give the same line.
          importRecord: async () =>
            readImportRecord(
              (await toolSheets.listTabs()).map((t) => t.title),
              async () => toolSheets,
            ),
          bank: new KeptExports(drive, { program, target }),
          shouldStop: ctx.shouldStop,
          lockLost,
        },
        {
          program,
          rules: await work.rules(),
          arrived: loaded.arrived,
          stored,
          today: dayOf(ports.now()),
        },
        async ({ told, ...plan }) => {
          const { added, leftOpen } = await storeReadingItems(
            { logged: ports, lockLost },
            { tool, runId: work.runId },
            plan,
          );
          ctx.count("added", added);
          if (leftOpen > 0) {
            const [stay, their] =
              leftOpen === 1
                ? ["1 item stays as it is", "Its line was"]
                : [`${leftOpen} items stay as they are`, "Their lines were"];
            ctx.line(`${stay}: ${their} changed by hand on the Needs attention tab`);
          }
          ctx.result(howItEnded(added, told.length, withLine));
        },
      );
      await step.run(counting);
    },
  };

  const label: Step = {
    name: "Labelling emails",
    async run(ctx) {
      if (emails === null) return;
      const { parts, broughtIn, leftOut, leftOutFrom } = emails;
      const only = new Set([...whole(parts, manifest)].filter((id) => !leftOut.has(id)));
      const { emails: planned, problems } = await runLabelEmail(
        { gmail: await ports.openGmail(), log: () => {}, keys: ports, shouldStop: lockLost },
        { dryRun: !isLive, manifest, waitingLabel: program.emailLabel, only },
      );
      // Each problem starts with its email's ID, and one email can have two.
      const failed = new Set(problems.map((p) => p.slice(0, p.indexOf(":"))));
      const done = planned.filter((e) => e.add.length + e.remove.length > 0 && !failed.has(e.messageId)).length;
      if (done > 0) ctx.line(isLive ? `${counted(done, "email")} labelled` : `Would label ${counted(done, "email")}`);
      if (done > 0 && isLive) ctx.count("labelled", done);
      if (failed.size > 0) ctx.line(`${counted(failed.size, "email")} not labelled: The next run tries again`);
      const heldBack = (n: number, why: { one: string; more: string }): void => {
        if (n === 0) return;
        ctx.count("heldBack", n);
        ctx.line(n === 1 ? `1 email keeps its label: ${why.one}` : `${n} emails keep their label: ${why.more}`);
      };
      const toOpen = `To see what it is, open in Gmail ${namedEmails(leftOutFrom)}`;
      heldBack(leftOut.size, {
        one: `Something in it that may be a receipt didn't come in. ${toOpen}`,
        more: `Something in each that may be a receipt didn't come in. ${toOpen}`,
      });
      // Drive may list a file late, and off production nothing went up: what this run brought in isn't missing.
      const missing = [...parts.keys()].filter((id) => !only.has(id) && !leftOut.has(id) && !broughtIn.has(id));
      heldBack(missing.length, {
        one: "The app can't tell what became of one of its documents",
        more: "The app can't tell what became of one of their documents",
      });
    },
  };

  // The demo account's My Drive mode has no Gmail.
  const steps = program.myDriveFolderName === undefined ? [getEmail, read, label] : [read];
  const last = steps.at(-1)!;
  return [
    ...steps.slice(0, -1),
    {
      name: last.name,
      async run(ctx) {
        await last.run(ctx);
        if (lockLost()) throw new PlainError(LOCK_LOST_AT_END);
      },
    },
  ];
}

type YearsScans = ScansToRead & Pick<LoadedScans, "arrived">;

/** The numbers of the documents of each email that the first step got to the end of, by message ID. */
type EmailParts = ReadonlyMap<string, readonly number[]>;

interface WaitingEmails {
  parts: EmailParts;
  /** Those with a document that came in now, or would. */
  broughtIn: ReadonlySet<string>;
  /** Those with an attachment that didn't come in and could be a receipt. */
  leftOut: ReadonlySet<string>;
  /** The sender and day of each of `leftOut`. */
  leftOutFrom: readonly string[];
}

function smallPicturesLine({
  smallPictures: n,
  onlySmallPictures: only,
  besideSmallPictures: beside,
}: Pick<PullEmailResult, "smallPictures" | "onlySmallPictures" | "besideSmallPictures">): string {
  const said = [n === 1 ? "1 small picture in an email was left out" : `${n} small pictures in emails were left out`];
  if (only.length > 0) said.push(`Nothing else was attached to ${namedEmails(only)}`);
  if (beside.length > 0) {
    const each = beside.length === 1 ? "" : "each of ";
    said.push(`There was one beside a PDF or a photo in ${each}${namedEmails(beside)}`);
  }
  const named = only.length + beside.length;
  if (named > 0) said.push(`To check for a receipt, open the ${named === 1 ? "email" : "emails"} in Gmail`);
  return said.join(". ");
}

/** So many emails a sentence names; it counts the others. */
const NAMED = 5;

/** `from`: the sender and day of each. */
function namedEmails(from: readonly string[]): string {
  const more = from.length - NAMED;
  const names = [...from.slice(0, NAMED), ...(more > 0 ? [`and ${more} more`] : [])];
  return `the ${from.length === 1 ? "email" : "emails"} from ${names.join("; ")}`;
}

/**
 * The emails the run may label: those it saw waiting whose every document the load has. One with a document missing, such as
 * one somebody moved by hand, would look done once its others are. So would one that was done with before, once a filed
 * receipt of it lost its link.
 */
function whole(parts: EmailParts, { entries }: Manifest): ReadonlySet<string> {
  const had = new Set(entries.flatMap(({ source }) => (source ? [`${source.gmailMessageId}/${source.part}`] : [])));
  return new Set([...parts].flatMap(([id, of]) => (of.every((part) => had.has(`${id}/${part}`)) ? [id] : [])));
}

/**
 * The tab's lines less those of receipts that wait in one of `beside`, the inboxes of years the run doesn't read. An item
 * holds no year, so the plan would take such a receipt for gone and close its item. Looks there only when an open item's
 * scan wasn't found.
 */
async function lessOtherYears(
  drive: Parameters<typeof listInboxes>[0],
  lines: readonly ItemLine[],
  { manifest, notes }: ScansToRead,
  beside: readonly (readonly string[])[],
): Promise<ItemLine[]> {
  const found = new Set([...manifest.entries, ...notes].map((scan) => scan.fileId));
  const fileOf = (line: ItemLine): string | null =>
    line.known && line.key.subject.type === "file" ? line.key.subject.fileId : null;
  const isUnseen = (line: ItemLine): boolean => {
    const fileId = fileOf(line);
    return fileId !== null && !found.has(fileId) && line.known && stateOf(line) === "open";
  };
  if (!lines.some(isUnseen)) return [...lines];
  const inboxes = await listInboxes(drive, beside);
  const waiting = new Set<string | null>(inboxes.flatMap((inbox) => inbox.files.map((file) => file.id)));
  return lines.filter((line) => !waiting.has(fileOf(line)));
}

/**
 * The scans of every open year as one. Entries name each other by their Drive names, which two years' folders can both
 * have, so each name gets its year in front. Nothing shows these names.
 */
function scansOfYears(
  years: readonly Year[],
  storeOf: (year: Year) => DriveScanStore,
): { load(): Promise<YearsScans>; localFile: DriveScanStore["localFile"] } {
  const stores = years.map((of) => ({ year: of.year, store: storeOf(of) }));
  return {
    async load() {
      const loads: { year: number; scans: LoadedScans }[] = [];
      for (const { year, store } of stores) loads.push({ year, scans: await store.load() });
      return {
        manifest: { entries: loads.flatMap(({ year, scans }) => scans.manifest.entries.map((e) => named(e, year))) },
        notes: loads.flatMap(({ scans }) => scans.notes),
        named: new Map(loads.flatMap(({ scans }) => [...scans.named])),
        beside: new Map(loads.flatMap(({ scans }) => [...scans.beside])),
        readBy: new Map(loads.flatMap(({ scans }) => [...scans.readBy])),
        arrived: new Map(loads.flatMap(({ scans }) => [...scans.arrived])),
        settled: new Set(loads.flatMap(({ scans }) => [...scans.settled])),
        files: new Map(loads.flatMap(({ scans }) => [...scans.files])),
        cameIn: new Map(loads.flatMap(({ scans }) => [...scans.cameIn])),
      };
    },
    // Every year's store keeps its PDFs in the one folder, so any of them fetches any scan.
    localFile: (entry) => stores[0]!.store.localFile(entry),
  };
}

function named(entry: ManifestEntry, year: number): ManifestEntry {
  const own = (name: string): string => `${year}/${name}`;
  return {
    ...entry,
    driveName: own(entry.driveName),
    ...(entry.parts === undefined ? {} : { parts: entry.parts.map(own) }),
    ...(entry.duplicateOf === undefined ? {} : { duplicateOf: own(entry.duplicateOf) }),
  };
}

/** `added`: receipts that are new on the list. `onList`: all that this run found waiting, `withLine` with a bank line. */
export function howItEnded(added: number, onList: number, withLine: number): string {
  const came = added === 0 ? "Nothing new came in" : `${counted(added, "new receipt")} came in`;
  if (onList === 0) return `Finished. ${came}, and no receipt is waiting.`;
  const line =
    onList === 1
      ? withLine === 1
        ? "with a bank line"
        : "with no bank line yet"
      : `${withLine === 0 ? "none" : withLine} of them with a bank line${withLine === 0 ? " yet" : ""}`;
  return `Finished. ${came}. ${counted(onList, "receipt")} ${onList === 1 ? "is" : "are"} on your list, ${line}.`;
}

function counted(n: number, noun: string): string {
  return `${n} ${noun}${n === 1 ? "" : "s"}`;
}

function dayOf(now: Date): CalendarDate {
  return { year: now.getFullYear(), month: now.getMonth() + 1, day: now.getDate() };
}

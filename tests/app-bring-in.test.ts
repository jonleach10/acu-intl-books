// The run that brings in receipts, through the app's HTTP API on the fakes: refused starts, a run, a Stop, a lost lock, two
// Macs one after the other, and that nothing it says or keeps names a vendor, a sender or an amount. Synthetic data only.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { MonthsView, ReportPreview, RunView, ScanDetail, StuckView } from "../src/app/api";
import { stuckView } from "../src/app/server/problems";
import { BRING_IN_RECEIPTS, NO_READER } from "../src/app/server/receipts-run";
import { RUN_KINDS } from "../src/app/server/runs";
import { MemoryDisk } from "../src/sandbox/fakes/disk";
import { memoryScanDisk } from "../src/sandbox/fakes/scan-disk";
import { headerRow, sheetRow } from "../src/sandbox/fakes/sheets";
import { receiptsInboxPath, resolveDriveTarget } from "../src/shared/config";
import { formatDate } from "../src/shared/dates";
import { ITEM_COLUMNS, ITEMS_TAB, readLines, stateOf, type StoredLine } from "../src/shared/items/line";
import { NO_INBOX } from "../src/tools/receipts-inbox/bring-in";
import { readingOf } from "../src/tools/receipts-inbox/manifest";
import { readStored } from "../src/tools/receipts-inbox/stored-scan";
import {
  buildApp,
  type Built,
  demoFakes,
  events,
  FINANCE,
  gate,
  get,
  lockRecord,
  plantSupportRun,
  post,
  PROGRAM,
  TOOL,
} from "./helpers/app-context";
import { gmailMail, type MailFile } from "./helpers/email-shapes";
import { FakePictures, madeUpPicture } from "./helpers/fake-pictures";
import { logRows } from "./helpers/log-rows";
import { type ListRow, listSheets, placeTestCopies } from "./helpers/settings";
import { fileEdges, REPO_ROOT, sourceFiles } from "./helpers/source-imports";

const KIND = "bring-in-receipts";
const OCTOBER = "(10) October 2026";
const JANUARY = "(1) January 2027";
/** 2027's finance sheet. */
const NEXT = "demo-2027";
const inboxOf = (year: number): string[] => receiptsInboxPath(PROGRAM, resolveDriveTarget(PROGRAM, {}), year);
const INBOX = inboxOf(2026);
const TEXTS = {
  bakery: "Example Bakery\n05.10.2026\nSumme 14,00 EUR\nKartenzahlung",
  books: "Example Books\n06.10.2026\nSumme 20,00 EUR\nKartenzahlung",
  florist: "Example Florist\n01.11.2026\nSumme 47,11 EUR\nKartenzahlung",
  newFlorist: "Example Florist\n02.01.2027\nSumme 47,11 EUR\nKartenzahlung",
};

interface Mac extends Built {
  /** What the Mac's reader was asked for, in order: each file's content. */
  asked: string[];
  /** Runs before each read. */
  onRead: (n: number) => Promise<void>;
  disk: MemoryDisk;
}

type On = ReturnType<typeof demoFakes>;

const line = (date: string, vendor: string, amount: string) => sheetRow({ date, vendor, amount });

/** October with two bank lines, an empty inbox and an empty needs-attention list. */
async function program(now = "2026-11-14T14:20:05.000Z"): Promise<On> {
  const on = demoFakes(new Date(now));
  await on.fakes
    .sheet(FINANCE)
    .addMonth(OCTOBER, [line("05.10.2026", "Example Bakery", "€14.00"), line("06.10.2026", "Example Books", "€20.00")]);
  await on.fakes.sheet(TOOL).addTab(ITEMS_TAB, [headerRow([...ITEM_COLUMNS])]);
  on.fakes.drive.addPath(INBOX);
  return on;
}

/** The same in January, with 2027's sheet open beside 2026's: a bank line and an empty inbox of its own. */
async function twoYears(): Promise<On> {
  const on = await program("2027-01-06T09:00:00.000Z");
  await on.fakes.sheet(NEXT).addMonth(JANUARY, [line("04.01.2027", "Example Florist", "€47.11")]);
  placeTestCopies(on.fakes.drive, PROGRAM, NEXT);
  await listSheets(on.fakes, TOOL, [2026, FINANCE], [2027, NEXT]);
  on.fakes.drive.addPath(inboxOf(2027));
  return on;
}

/** A PDF in the inbox. Its content is what the Mac's reader finds on it. */
const put = ({ fakes }: On, name: string, text: string, inbox = INBOX): string =>
  fakes.drive.putFile(fakes.drive.addPath(inbox), name, new TextEncoder().encode(text)).id;

/** The app on one Mac, with a disk of its own. */
function mac(on: On, host = "Admin-Mac#aaaabbbb"): Mac {
  const disk = new MemoryDisk();
  const { fakes } = on;
  // The fake Drive writes to the one disk of its world.
  const drive = new Proxy(fakes.drive, {
    get(target, key) {
      if (key === "download")
        return async (fileId: string, path: string) => {
          await target.download(fileId, path);
          await disk.writeFile(path, await fakes.disk.readFile(path));
        };
      const value: unknown = Reflect.get(target, key);
      return typeof value === "function" ? (value.bind(target) as unknown) : value;
    },
  });
  const asked: string[] = [];
  const built = buildApp({
    on,
    ports: () => ({ ...fakes, openDrive: async () => drive }),
    thisMac: { host, pid: 4242, processAlive: (pid) => pid === 4242 },
    receiptsOnThisMac: {
      mac: {
        read: async (path) => {
          await self.onRead(asked.length);
          const text = Buffer.from(disk.files.get(path)!).toString();
          asked.push(text);
          return { ok: true, pages: [text] };
        },
        draw: async () => null,
      },
      disk: memoryScanDisk(disk),
      pictures: new FakePictures(),
    },
  });
  const self: Mac = { ...built, asked, onRead: async () => {}, disk };
  return self;
}

const start = async ({ app }: Mac): Promise<{ status: number; runId: string; error: string }> => {
  const res = await post(app, "/api/runs", { kind: KIND });
  return { status: res.status, ...((await res.json()) as { runId: string; error: string }) };
};

async function run(on: Mac) {
  const { runId } = await start(on);
  const all = await events(on.app, runId);
  return { runId, events: all, done: all.at(-1)! };
}

const openItems = async ({ fakes }: On): Promise<StoredLine[]> =>
  readLines(await fakes.sheet(TOOL).readCells(ITEMS_TAB)).filter(
    (l): l is StoredLine => l.known && stateOf(l) === "open",
  );
const files = (items: readonly StoredLine[]): string[] =>
  items.map(({ key: { subject } }) => (subject.type === "file" ? subject.fileId : "")).sort();

describe("the run", () => {
  it("puts the receipts on the list, each write logged first under its run, Via app", async () => {
    const on = await program();
    const ids = [put(on, "Scan 1.pdf", TEXTS.bakery), put(on, "Scan 2.pdf", TEXTS.florist)];
    on.fakes.gmail.labels.set(PROGRAM.emailLabel, []);
    const { runId, events: told, done } = await run(mac(on));
    expect(done).toEqual({
      type: "done",
      outcome: "finished",
      counts: { read: 2, withLine: 1, toLookAt: 1, added: 2 },
      message: "Finished. 2 new receipts came in. 2 receipts are on your list, 1 of them with a bank line.",
    });
    expect(
      told.filter((e) => e.type === "step").map((e) => `${e.n as number} of ${e.of as number}: ${e.name as string}`),
    ).toEqual(["1 of 3: Getting receipts from email", "2 of 3: Reading new scans", "3 of 3: Labelling emails"]);
    expect(files(await openItems(on))).toEqual([...ids].sort());
    const rows = (await logRows(on.fakes, on.toolFolder)).filter((r) => r.Kind !== "log made");
    expect(new Set(rows.map((r) => `${r.Run} ${r.Via}`))).toEqual(new Set([`${runId} app`]));
    expect(rows[0]).toMatchObject({ Kind: "run started", Why: "Bring in receipts" });
    expect(rows.at(-1)).toMatchObject({ Kind: "run finished", Why: "Read 2; 2 new on the list" });
    expect(new Set(rows.slice(1, -1).map((r) => r.Kind))).toEqual(new Set(["row added"]));
    expect([on.fakes.sheet(FINANCE).writes, on.fakes.sheet(FINANCE).batches, on.fakes.drive.moves]).toEqual([
      [],
      [],
      [],
    ]);
    expect(lockRecord(on.fakes).run).toBe("");
  });

  it("with two years open puts a receipt from each inbox on the list, each with the line of its own year", async () => {
    const on = await twoYears();
    const inOld = put(on, "Scan 1.pdf", TEXTS.bakery);
    const inNew = put(on, "Scan 2.pdf", TEXTS.newFlorist, inboxOf(2027));
    const { done } = await run(mac(on));
    expect(done).toMatchObject({ outcome: "finished", counts: { read: 2, withLine: 2, added: 2 } });
    const linesOf = ({ holds }: StoredLine) =>
      ((holds.state === "read" ? holds.data : {}) as { lines?: { tab: string; date: string }[] }).lines ?? [];
    const items = (await openItems(on)).map((item) => [
      files([item])[0],
      linesOf(item).map(({ tab, date }) => `${tab} ${date}`),
    ]);
    expect(Object.fromEntries(items)).toEqual({
      [inOld]: [`${OCTOBER} 05.10.2026`],
      [inNew]: [`${JANUARY} 04.01.2027`],
    });
    // It only fills the list: neither finance sheet is written, and no scan leaves its inbox.
    const written = [FINANCE, NEXT].map((id) => [on.fakes.sheet(id).writes, on.fakes.sheet(id).batches]);
    expect([written, on.fakes.drive.moves]).toEqual([
      [
        [[], []],
        [[], []],
      ],
      [],
    ]);
  });

  const LAST: ListRow = [2025, "demo-2025", "04.03.2026"];
  it.each<[string, ListRow[], string, string]>([
    ["2025 on the list, though finished, believe a receipt's own date in 2025", [LAST], "29.12.2025", "29.12.2025"],
    ["2025 on the list don't believe one in 2024", [LAST], "29.12.2024", "01.01.2026"],
    ["only 2026 and 2027 on the list don't believe one in 2025", [], "29.12.2025", "01.01.2026"],
  ])("in 2027 the run, the page and the click with %s", async (_, older, printed, date) => {
    const on = await twoYears();
    await on.fakes.sheet(FINANCE).addMonth("(1) January 2026", [line("02.01.2026", "Example Books", "€20.00")]);
    placeTestCopies(on.fakes.drive, PROGRAM, "demo-2025");
    await listSheets(on.fakes, TOOL, ...older, [2026, FINANCE], [2027, NEXT]);
    const text = `Example Books\nBelegdatum ${printed}\nLieferdatum 01.01.2026\nSumme 20,00 EUR\nKartenzahlung`;
    const scan = put(on, "Scan 1.pdf", text);
    const one = mac(on);
    expect((await run(one)).done).toMatchObject({ outcome: "finished", counts: { withLine: 1 } });
    expect((await openItems(on)).map((item) => item.what)).toEqual([`Example Books, ${date}, €20.00`]);

    const { fields, bank } = (await (await get(one.app, `/api/scans/${scan}`)).json()) as ScanDetail;
    const { year, key, file } = bank!.lines[0]!;
    expect([fields!.date, file!.reads!.date]).toEqual([date, date]);

    const res = await post(one.app, `/api/scans/${scan}/file`, { line: { year, key }, mark: file!.mark });
    expect(res.status).toBe(200);
    // What the click stored is what the command line reads: it reads no text.
    const { reading } = readStored(on.fakes.drive.files.find((f) => f.id === scan)!.properties ?? {}).stored;
    expect(formatDate(readingOf(reading!)!.date)).toBe(date);
  });

  it("says in the log what came by email and which emails it labelled", () => {
    const { finished } = BRING_IN_RECEIPTS;
    expect(finished({ emailed: 3, read: 14, added: 5, labelled: 2 })).toBe(
      "Brought in 3 receipts from email; read 14; 5 new on the list; labelled 2 emails",
    );
    expect(finished({ emailed: 1, read: 1, added: 1, labelled: 1 })).toBe(
      "Brought in 1 receipt from email; read 1; 1 new on the list; labelled 1 email",
    );
    expect(finished({})).toBe("Read 0; 0 new on the list");
  });

  it("stopped while it reads, ends after that receipt, and the next run reads the other one", async () => {
    const on = await program();
    const ids = [put(on, "Scan 1.pdf", TEXTS.bakery), put(on, "Scan 2.pdf", TEXTS.books)];
    const one = mac(on);
    const [reached, go] = [gate(), gate()];
    one.onRead = async (n) => {
      if (n > 0) return;
      reached.open();
      await go.opened;
    };
    const { runId } = await start(one);
    await reached.opened;
    // What a page that is loaded now is told.
    expect(await (await get(one.app, "/api/runs/current")).json()).toMatchObject({
      state: "running",
      step: { n: 2, of: 3, name: "Reading new scans", at: { n: 1, of: 2, piece: "receipt" } },
    });
    await post(one.app, `/api/runs/${runId}/stop`);
    go.open();
    expect((await events(one.app, runId)).at(-1)).toMatchObject({
      outcome: "stopped",
      message: "Stopped in step 2 of 3. What it did is kept.",
      counts: { read: 1, added: 1, notReached: 1 },
    });
    const kept = files(await openItems(on));
    expect([kept.length, one.asked.length]).toEqual([1, 1]);
    expect((await logRows(on.fakes, on.toolFolder)).map((r) => r.Kind)).not.toContain("run finished");
    expect(lockRecord(on.fakes).run).toBe("");
    expect((await run(one)).done).toMatchObject({ outcome: "finished", counts: { added: 1 } });
    expect(new Set(one.asked).size).toBe(2);
    expect(one.asked).toHaveLength(2);
    expect(files(await openItems(on))).toEqual([...ids].sort());
  });

  it("whose lock another run took while it read stores nothing, and the next run does from the text it kept", async () => {
    const on = await program();
    const ids = [put(on, "Scan 1.pdf", TEXTS.bakery), put(on, "Scan 2.pdf", TEXTS.books)];
    const one = mac(on);
    one.onRead = async (n) => {
      if (n > 0) return;
      plantSupportRun(on.fakes);
      await on.fakes.clock.advance(60_000);
    };
    const writes = () => on.fakes.sheet(TOOL).batches.length;
    const before = writes();
    expect((await run(one)).done).toMatchObject({ outcome: "lost-lock" });
    expect([writes(), one.asked.length, await openItems(on)]).toEqual([before, 1, []]);

    // Support's run ends without a word, and its lock grows old.
    one.onRead = async () => {};
    await on.fakes.clock.advance(20 * 60_000);
    expect((await run(one)).done).toMatchObject({ outcome: "finished", counts: { read: 2, added: 2 } });
    expect(one.asked).toHaveLength(2);
    expect(files(await openItems(on))).toEqual([...ids].sort());
  });

  it("on the other Mac reads for itself, and adds nothing that is there", async () => {
    const on = await program();
    put(on, "Scan 1.pdf", TEXTS.bakery);
    put(on, "Scan 2.pdf", TEXTS.books);
    const [one, two] = [mac(on), mac(on, "Other-Mac#ccccdddd")];
    await run(one);
    const items = await openItems(on);
    const { done } = await run(two);
    expect([one.asked.length, two.asked.length]).toEqual([2, 2]);
    expect(done).toMatchObject({ outcome: "finished", counts: { read: 2, withLine: 2, added: 0 } });
    expect(await openItems(on)).toEqual(items);
  });
});

describe("a start that can't go on", () => {
  it.each([
    [
      "the Needs attention tab isn't there",
      "The tool spreadsheet has no Needs attention tab. Ask support to run tool-setup.",
      (on: On) => {
        const tool = on.fakes.sheet(TOOL);
        tool.tabs = tool.tabs.filter((t) => t.title !== ITEMS_TAB);
      },
    ],
    [
      "no open year has an inbox",
      NO_INBOX,
      (on: On) => {
        const { drive } = on.fakes;
        drive.folders = drive.folders.filter((f) => f.name !== PROGRAM.receiptsInboxFolder);
      },
    ],
  ])("is refused before its first step, with nothing logged, when %s", async (_, error, spoil) => {
    const on = await program();
    put(on, "Scan 1.pdf", TEXTS.bakery);
    spoil(on);
    const refused = await start(mac(on));
    expect(refused).toMatchObject({ status: 502, error });
    expect(await logRows(on.fakes, on.toolFolder)).toEqual([]);
    expect(lockRecord(on.fakes).run).toBe("");
  });

  it("is refused in an app that has no reader", async () => {
    const on = await program();
    const { app } = buildApp({ on });
    const res = await post(app, "/api/runs", { kind: KIND });
    expect([res.status, ((await res.json()) as { error: string }).error]).toEqual([502, NO_READER]);
  });
});

describe("what it says", () => {
  const IBAN = "DE00 1234 5678 9012 3456 78";
  const SECRETS = [
    IBAN,
    IBAN.replaceAll(" ", ""),
    "Example Bakery",
    "14,00",
    "14.00",
    "Quittung",
    "Zimtschnecke",
    "sender.example",
    "aa01",
    "aa02",
  ];

  it("has no vendor, amount, sender, message ID or receipt text in an event, a problem or a server line", async () => {
    const on = await program();
    const { gmail, drive } = on.fakes;
    put(on, "Quittung Example Bakery 14,00.pdf", `${TEXTS.bakery}\nZimtschnecke\nIBAN ${IBAN}`);
    const payload = {
      mimeType: "text/plain",
      headers: [
        { name: "From", value: "Example Bakery <bills@sender.example>" },
        { name: "Subject", value: `Quittung 14,00 ${IBAN}` },
      ],
      body: { data: Buffer.from("Zimtschnecke").toString("base64url") },
    };
    for (const id of ["aa01", "aa02"]) gmail.messages.set(id, { payload, attachments: {} });
    gmail.labels.set(PROGRAM.emailLabel, ["aa01", "aa02"]);
    const getMessage = gmail.getMessage.bind(gmail);
    gmail.getMessage = async (id) => {
      if (id === "aa02") throw new Error("aa02 from sender.example: no answer");
      return getMessage(id);
    };
    const one = mac(on);
    const { events: told, done } = await run(one);
    expect(done).toMatchObject({ outcome: "finished" });
    const lines = told.flatMap((e) => (e.type === "line" ? [e.text] : []));
    expect(lines.slice(0, 2)).toEqual([
      "Would bring in 1 receipt from 1 email",
      "1 email not brought in whole: The next run tries again",
    ]);

    // This Mac has the text, whole, and the next run goes by that. Google has none of it.
    const copies = [...one.disk.files].filter(([path]) => path.endsWith(".text.json"));
    expect(copies.map(([, bytes]) => Buffer.from(bytes).includes(`Zimtschnecke\\nIBAN ${IBAN}`))).toEqual([true]);
    const { events: again } = await run(one);
    expect(one.asked).toHaveLength(1);
    const { spreadsheets } = on.fakes;
    const sheets = spreadsheets.ids().map((id) => on.fakes.sheet(id).tabs.map((t) => [t.title, t.grid]));
    const google = JSON.stringify([drive.files, drive.folders, sheets]);
    expect(["Zimtschnecke", IBAN, IBAN.replaceAll(" ", "")].filter((s) => google.includes(s))).toEqual([]);

    // Then one that fails, with all of it in the error.
    drive.listFiles = () => Promise.reject(new Error(`Example Bakery 14,00 aa01 sender.example ${IBAN} Zimtschnecke`));
    const failed = await run(one);
    expect(failed.done).toMatchObject({ outcome: "failed" });
    const view = (await (await get(one.app, "/api/runs/current")).json()) as { problemId: string };
    const problem = await (await get(one.app, `/api/problems/${view.problemId}`)).text();
    const all = [JSON.stringify([told, again, failed.events, view]), problem, ...one.served].join("\n");
    expect(one.served.length).toBeGreaterThan(0);
    expect(SECRETS.filter((s) => all.includes(s))).toEqual([]);
    const preview = await post(one.app, "/api/problems/report/preview", { problemId: view.problemId, words: "" });
    const { text } = (await preview.json()) as ReportPreview;
    expect(text).toContain("Where: Bring in receipts");
    expect([...SECRETS.slice(0, 3), "Zimtschnecke"].filter((s) => text.includes(s))).toEqual([]);
  });

  it("names the sender of an email that something was left out of on the page alone: not in Google, a server line or a report", async () => {
    const on = await program();
    const { gmail, drive } = on.fakes;
    const receive = (id: string, sender: string, attached: MailFile): void => {
      const { payload, attachments } = gmailMail({ words: "See attached", attached: [attached] });
      const headers = [
        { name: "From", value: `${sender} <bills@sender.example>` },
        { name: "Date", value: "Fri, 13 Nov 2026 12:00:00 +0100" },
      ];
      gmail.messages.set(id, { payload: { ...payload, headers }, attachments });
    };
    receive("aa01", "Example Small", { name: "a.png", type: "image/png", content: madeUpPicture(320, 90, "Example") });
    receive("aa02", "Example Document", { name: "a.docx", type: "application/msword", content: "words" });
    gmail.labels.set(PROGRAM.emailLabel, ["aa01", "aa02"]);
    const one = mac(on);
    const named = (told: Awaited<ReturnType<typeof run>>["events"]): string[] =>
      ["Example Small, 13.11.2026", "Example Document, 13.11.2026"].filter((s) =>
        told.some((e) => e.type === "line" && (e.text as string).includes(s)),
      );
    const whole = await run(one);
    expect([whole.done.outcome, named(whole.events)]).toEqual([
      "finished",
      ["Example Small, 13.11.2026", "Example Document, 13.11.2026"],
    ]);

    // Then one that fails after its first step named an email.
    put(on, "Scan 1.pdf", TEXTS.bakery);
    one.onRead = () => Promise.reject(new Error("No answer"));
    const failed = await run(one);
    expect([failed.done.outcome, named(failed.events)]).toEqual(["failed", ["Example Small, 13.11.2026"]]);
    const { problemId } = (await (await get(one.app, "/api/runs/current")).json()) as { problemId: string };
    const problem = await (await get(one.app, `/api/problems/${problemId}`)).text();
    const preview = await post(one.app, "/api/problems/report/preview", { problemId, words: "" });
    const { text } = (await preview.json()) as ReportPreview;
    expect(text).toContain("Where: Bring in receipts");
    const { spreadsheets } = on.fakes;
    const sheets = spreadsheets.ids().map((id) => on.fakes.sheet(id).tabs.map((t) => [t.title, t.grid]));
    const elsewhere = [JSON.stringify([drive.files, drive.folders, sheets]), problem, text, ...one.served].join("\n");
    expect(["Example Small", "Example Document", "sender.example"].filter((s) => elsewhere.includes(s))).toEqual([]);
  });
});

describe("while it goes", () => {
  /** The app on two Macs, with the run of the first held at its first read. */
  async function held() {
    const on = await program();
    const ids = [put(on, "Scan 1.pdf", TEXTS.bakery), put(on, "Scan 2.pdf", TEXTS.florist)];
    const one = mac(on);
    const [reached, go] = [gate(), gate()];
    one.onRead = async (n) => {
      if (n > 0) return;
      reached.open();
      await go.opened;
    };
    const { runId } = await start(one);
    await reached.opened;
    return { on, one, two: mac(on, "Other-Mac#ccccdddd"), ids, end: () => (go.open(), events(one.app, runId)) };
  }

  it("the months are read, and have the new receipts once it has ended", async () => {
    const { one, end } = await held();
    const items = async () => {
      const res = await get(one.app, "/api/months");
      expect(res.status).toBe(200);
      return ((await res.json()) as MonthsView).items.open.filter((item) => item.about === "file").length;
    };
    expect(await items()).toBe(0);
    await end();
    expect(await items()).toBe(2);
  });

  it("no other run starts, here or on the other Mac, which is told which run it is", async () => {
    const { one, two, end } = await held();
    const refused = async ({ app }: Mac, kind: string) => {
      const res = await post(app, "/api/runs", { kind });
      return [res.status, ((await res.json()) as { error: string }).error] as const;
    };
    for (const kind of ["mark-no-receipt", KIND])
      expect(await refused(one, kind)).toEqual([409, expect.stringMatching(/^A run is going: Bring in receipts/)]);
    for (const kind of ["mark-no-receipt", KIND])
      expect(await refused(two, kind)).toEqual([
        409,
        expect.stringMatching(/^A run is going on another Mac: Bring in receipts/),
      ]);
    expect((await end()).at(-1)).toMatchObject({ outcome: "finished" });
  });
});

describe("the stuck panel under it", () => {
  it("says what the run did in words, and its report names the run", async () => {
    const on = await program();
    const { gmail } = on.fakes;
    gmail.labels.set(PROGRAM.emailLabel, []);
    put(on, "Scan 1.pdf", TEXTS.bakery);
    put(on, "Scan 2.pdf", TEXTS.books);
    const one = mac(on);
    one.onRead = async () => {
      gmail.listMessageIds = () => Promise.reject(new Error("Gmail is down"));
    };
    expect((await run(one)).done).toMatchObject({ outcome: "failed" });
    const { problemId } = (await (await get(one.app, "/api/runs/current")).json()) as RunView;
    const view = (await (await get(one.app, `/api/problems/${problemId!}`)).json()) as StuckView;
    expect(view).toMatchObject({
      title: "Bring in receipts stopped",
      kept: "What the run did is kept: 2 receipts read. Starting it again won't write anything twice.",
      canStartAgain: true,
    });
    const preview = await post(one.app, "/api/problems/report/preview", { problemId, words: "" });
    expect(((await preview.json()) as ReportPreview).text).toContain("Where: Bring in receipts, step 3 of 3\n");
  });

  it("has no count by its name in the code", () => {
    const counts = { emailed: 3, read: 14, withLine: 11, toLookAt: 3, added: 5, labelled: 1, heldBack: 2 };
    const failed = {
      id: "r1",
      what: BRING_IN_RECEIPTS.what,
      step: { n: 3, of: 3 },
      outcome: "failed",
      counts,
    } as const;
    const kept = (over: Record<string, number>) =>
      stuckView({
        id: "p1",
        code: "step-failed",
        source: "run",
        at: new Date(0),
        run: { ...failed, counts: over },
      }).kept;
    const again = "Starting it again won't write anything twice.";
    expect(kept(counts)).toBe(
      `What the run did is kept: 3 receipts brought in from email, 14 receipts read, 1 email labelled. ${again}`,
    );
    expect(kept({ read: 0, withLine: 0 })).toBe(`What the run did is kept. ${again}`);
  });
});

describe("what starts it", () => {
  it("is the list of the app's runs alone, which takes the run's file, and only that file the steps", () => {
    expect(RUN_KINDS[KIND]).toBe(BRING_IN_RECEIPTS);
    const [run, steps] = ["src/app/server/receipts-run.ts", "src/tools/receipts-inbox/bring-in.ts"];
    const all = [...sourceFiles("src"), ...sourceFiles("scripts")];
    expect(all).toEqual(expect.arrayContaining([run, steps]));
    // By its text, so an import made at run time is seen too. A scene's setup is called receipts-run-going.
    const naming = (names: RegExp, itself: string) =>
      all.filter((f) => f !== itself && names.test(readFileSync(join(REPO_ROOT, f), "utf8")));
    expect(naming(/receipts-run(?!-going)|BRING_IN_RECEIPTS/, run)).toEqual(["src/app/server/runs.ts"]);
    expect(
      naming(/receipts-inbox\/bring-in|["'/]\.\/bring-in["'.]|bringInSteps/, steps).filter(
        (f) => !f.startsWith("src/sandbox/"),
      ),
    ).toEqual([run]);
    const importers = [...fileEdges("src").edges, ...fileEdges("scripts").edges].filter((e) => e.to === steps);
    expect(importers.map((e) => e.from)).toEqual([run]);
  });
});

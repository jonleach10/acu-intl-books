// A click that fails and a page's read that fails keep a problem, and their answer names it, so the admin can report it
// (#729): the report says which click it was and has the error, and nothing of a receipt, a file or a bank line. A refusal
// keeps none. Through the app's HTTP API, in-process on the fakes. An item's, a rule's and a bank line's clicks have their
// problem looked at in their own files. Made-up data only.

import { describe, expect, it } from "vitest";
import type { ScanDetail, StuckView, UndoPreview } from "../src/app/api";
import { ITEMS_UNREADABLE } from "../src/app/server/routes/items";
import { SHEET_SIGNED_OUT, SHEET_UNREADABLE } from "../src/app/server/routes/months";
import { googleDown } from "../src/sandbox/fakes/google-down";
import { cell } from "../src/sandbox/fakes/sheets";
import { AuthError } from "../src/shared/google-errors";
import { ITEMS_TAB } from "../src/shared/items/line";
import { PROBLEM_WORDS } from "../src/shared/problem-report/codes";
import { VENDORS_TAB } from "../src/shared/rules/tabs";
import { RUN_LOCK_TAB } from "../src/shared/run-lock/record";
import { FINANCE, get, plantSupportRun, post, TOOL } from "./helpers/app-context";
import { problemsOf, reportOn } from "./helpers/problem-report";
import {
  BAKERY,
  BOOKS,
  FOLDERS,
  itemIdFor,
  itemOn,
  OCTOBER,
  type ReceiptsApp,
  receiptsApp,
} from "./helpers/receipts-app";

const UNSURE = 3;
const LINE = { year: 2026, key: `row:${OCTOBER}|05.10.2026|1400|1` };

/** What an error of Google's can hold: a file by its name, a vendor, an amount and an address. */
const PLANTED = "planted One.pdf Example Bakery €14.00 https://www.googleapis.com/drive/v3/files";
const NEVER_SAID = /planted|One\.pdf|Example Bakery|14[.,]00|googleapis|DE00/;
const broken = () => new Error(PLANTED);
const { stuck: UNEXPECTED } = PROBLEM_WORDS.unexpected;
const { stuck: OFFLINE } = PROBLEM_WORDS["google-unreachable"];

interface Answer {
  status: number;
  body: { error?: string; problemId?: string; change?: string; left?: string[] };
}
const send = async ({ app }: ReceiptsApp, path: string, body: unknown): Promise<Answer> => {
  const res = await post(app, path, body);
  return { status: res.status, body: (await res.json()) as Answer["body"] };
};
const read = async ({ app }: ReceiptsApp, path: string): Promise<Answer> => {
  const res = await get(app, path);
  return { status: res.status, body: (await res.json()) as Answer["body"] };
};

/** A receipt that waits, with a bank line that looks like its own, and another. */
async function waiting() {
  const w = await receiptsApp();
  const id = w.put(FOLDERS.inbox, "One.pdf", BAKERY);
  await w.items([itemOn(UNSURE, id), itemOn(UNSURE, w.put(FOLDERS.inbox, "Two.pdf", BOOKS))]);
  const { bank, aside } = await w.ok<ScanDetail>(`/api/scans/${id}`);
  return {
    ...{ w, id },
    file: (more: object = {}) =>
      send(w, `/api/scans/${id}/file`, { line: LINE, mark: bank!.lines[0]!.file!.mark, ...more }),
    setAside: () => send(w, `/api/scans/${id}/set-aside`, { reason: "not-a-receipt", mark: aside!.mark }),
  };
}

const noMove = ({ fakes }: ReceiptsApp) => void (fakes.drive.moveFile = () => Promise.reject(broken()));

/** The answer names the problem that is kept, and its report has these lines, and nothing of what was planted. */
async function expectReported(w: ReceiptsApp, { body }: Answer, lines: string[]): Promise<void> {
  expect(body.problemId).toEqual(expect.any(String));
  const report = await reportOn(w, body.problemId!);
  for (const line of lines) expect(report).toMatch(new RegExp(`^${line}`, "m"));
  const kept = w.ctx.problems.get(body.problemId!);
  expect(kept).not.toHaveProperty("raw");
  expect(JSON.stringify([body.error, report, kept, w.served])).not.toMatch(NEVER_SAID);
}

describe("a click that fails keeps a problem, and its report says which click it was", () => {
  it("filing that stops half way: with the error, and how much of the log was written by then", async () => {
    const { w, file } = await waiting();
    noMove(w);
    const half = await file();
    expect([half.status, half.body.left]).toEqual([502, expect.arrayContaining(["Do it again to finish."])]);
    await expectReported(w, half, [
      `What went wrong: ${UNEXPECTED}`,
      "Where: Filing a receipt$",
      "Outcome: failed$",
      String.raw`Done before it stopped: log rows [1-9]\d*$`,
      "Error: Error$",
      "In the code:$",
    ]);
    expect(await w.ok<StuckView>(`/api/problems/${half.body.problemId}`)).toMatchObject({
      title: "Filing a receipt stopped half way",
      kept: "Part of it may be saved. The log shows what was.",
    });
  });

  it.each<[string, number, (w: ReceiptsApp) => void]>([
    ["saying who is signed in", 502, ({ fakes }) => void (fakes.whoAmI = () => Promise.reject(googleDown("planted")))],
    [
      "giving the Settings",
      422,
      ({ fakes }) => void (fakes.sheet(TOOL).overview = () => Promise.reject(googleDown("planted"))),
    ],
    [
      "giving the run lock",
      422,
      ({ fakes }) => {
        fakes.sheet(TOOL).onRead = (title) => {
          if (title === RUN_LOCK_TAB) throw googleDown("planted");
        };
      },
    ],
  ])("filing that never began, because Google failed at %s", async (_what, status, breakIt) => {
    const { w, file } = await waiting();
    breakIt(w);
    const answer = await file();
    expect([answer.status, answer.body.error]).toEqual([status, expect.stringContaining(OFFLINE)]);
    await expectReported(w, answer, [`What went wrong: ${OFFLINE}`, "Where: Filing a receipt$", "Error: Error"]);
    expect(await reportOn(w, answer.body.problemId!)).not.toMatch(/^Outcome|^Done before/m);
    expect(await w.ok<StuckView>(`/api/problems/${answer.body.problemId}`)).toMatchObject({
      title: "Filing a receipt didn't work",
      kept: "Nothing was changed.",
    });
  });

  it("setting a receipt aside", async () => {
    const { w, setAside } = await waiting();
    noMove(w);
    await expectReported(w, await setAside(), ["Where: Setting a receipt aside$", "Error: Error$"]);
  });

  it("undoing a filing", async () => {
    const { w, file } = await waiting();
    const path = `/api/undo/changes/${(await file()).body.change}`;
    const { digest } = await w.ok<UndoPreview>(path);
    noMove(w);
    const answer = await send(w, path, { digest });
    expect(answer.status).toBe(502);
    await expectReported(w, answer, ["Where: Undoing a change$", "Outcome: failed$", "Error: Error$"]);
  });
});

describe("a page's read that fails keeps a problem too", () => {
  const LIST = "Where: Reading the receipts$";
  it.each<[string, string, (id: string) => string]>([
    ["the list of receipts", LIST, () => "/api/scans"],
    ["one receipt", LIST, (id) => `/api/scans/${id}`],
    ["the search for its bank line", LIST, (id) => `/api/scans/${id}/bank-lines?q=x`],
    ["what filing it would do", LIST, (id) => `/api/scans/${id}/offer?year=2026&key=${encodeURIComponent(LINE.key)}`],
    ["an item", "Where: Reading needs-attention items$", (id) => `/api/items/${itemIdFor(UNSURE, id)}`],
    ["a month's closed items", "Where: Reading needs-attention items$", () => "/api/items/closed?month=2026-10"],
    ["a bank line", "Where: Reading a bank line$", () => `/api/lines/${encodeURIComponent(LINE.key)}`],
    ["the rules", "Where: Reading the rules$", () => "/api/rules"],
  ])("%s", async (_what, where, pathOf) => {
    const w = await receiptsApp();
    const id = w.put(FOLDERS.inbox, "One.pdf", BAKERY);
    await w.items([itemOn(UNSURE, id)]);
    await w.rules({});
    w.fakes.drive.listFiles = () => Promise.reject(broken());
    w.fakes.sheet(FINANCE).listTabs = () => Promise.reject(broken());
    w.fakes.sheet(TOOL).onRead = (title) => {
      if ([ITEMS_TAB, VENDORS_TAB].includes(title)) throw broken();
    };
    const answer = await read(w, pathOf(id));
    expect(answer.status).toBe(502);
    await expectReported(w, answer, [`What went wrong: ${UNEXPECTED}`, where, "Error: Error$"]);
  });

  it("a receipt's picture that Drive didn't give, which its page then asks for", async () => {
    const w = await receiptsApp();
    const id = w.put(FOLDERS.inbox, "One.pdf", BAKERY);
    w.fakes.drive.download = () => Promise.reject(googleDown(PLANTED));
    expect(await w.ok<ScanDetail>(`/api/scans/${id}`)).toMatchObject({ pages: 0 });
    const answer = await read(w, `/api/scans/${id}/pages/1`);
    expect([answer.status, answer.body.error]).toEqual([502, expect.stringMatching(/couldn't be fetched/)]);
    await expectReported(w, answer, [`What went wrong: ${OFFLINE}`, LIST]);
  });
});

describe("a read that fails because the sign-in is gone says how to sign in, as the months do", () => {
  const signedOut = () => new AuthError(PLANTED);
  const offline = () => googleDown("planted");
  const items = (id: string) => `/api/items/${itemIdFor(UNSURE, id)}`;
  const closed = () => "/api/items/closed?month=2026-10";
  const line = () => `/api/lines/${encodeURIComponent(LINE.key)}`;
  it.each<[string, string, (id: string) => string, string]>([
    ["an item, by the finance sheet", FINANCE, items, SHEET_UNREADABLE],
    ["an item, by the tool spreadsheet", TOOL, items, ITEMS_UNREADABLE],
    ["a month's closed items, by the finance sheet", FINANCE, closed, SHEET_UNREADABLE],
    ["a month's closed items, by the tool spreadsheet", TOOL, closed, ITEMS_UNREADABLE],
    ["a bank line", FINANCE, line, SHEET_UNREADABLE],
  ])("%s, and says what it did of any other failure", async (_what, sheet, pathOf, otherwise) => {
    const w = await receiptsApp();
    const id = w.put(FOLDERS.inbox, "One.pdf", BAKERY);
    await w.items([itemOn(UNSURE, id)]);
    let why = signedOut;
    const { readCells } = w.fakes.sheet(TOOL);
    if (sheet === FINANCE) w.fakes.sheet(FINANCE).listTabs = () => Promise.reject(why());
    else
      w.fakes.sheet(TOOL).readCells = (tab, ...more) =>
        tab === ITEMS_TAB ? Promise.reject(why()) : readCells.call(w.fakes.sheet(TOOL), tab, ...more);
    const gone = await read(w, pathOf(id));
    expect([gone.status, gone.body.error]).toEqual([502, SHEET_SIGNED_OUT]);
    await expectReported(w, gone, [
      `What went wrong: ${PROBLEM_WORDS["google-signed-out"].stuck}`,
      "Error: AuthError$",
    ]);
    why = offline;
    expect((await read(w, pathOf(id))).body.error).toBe(otherwise);
  });
});

describe("a refusal keeps no problem and names none", () => {
  it("a bank line that changed since", async () => {
    const { w, file } = await waiting();
    w.fakes.sheet(FINANCE).tab(OCTOBER).grid[1]![1] = cell("Example Kiosk");
    const { status, body } = await file();
    expect([status, body.problemId, problemsOf(w)]).toEqual([409, undefined, []]);
  });

  it("a run that is going", async () => {
    const { w, file, setAside } = await waiting();
    plantSupportRun(w.fakes);
    for (const { status, body } of [await file(), await setAside()])
      expect([status, body.problemId]).toEqual([409, undefined]);
    expect(problemsOf(w)).toEqual([]);
  });

  it("a total that isn't sure", async () => {
    const w = await receiptsApp();
    const id = w.put(FOLDERS.inbox, "One.pdf", "Example Bakery\n05.10.2026\nKartenzahlung");
    await w.items([itemOn(UNSURE, id)]);
    const { offer } = await w.ok<{ offer: { mark: string } }>(
      `/api/scans/${id}/offer?year=2026&key=${encodeURIComponent(LINE.key)}`,
    );
    const { status, body } = await send(w, `/api/scans/${id}/file`, { line: LINE, mark: offer.mark });
    expect([status, body.problemId, problemsOf(w)]).toEqual([422, undefined, []]);
  });

  it("a receipt that isn't there, at a click and at a read", async () => {
    const { w } = await waiting();
    const clicked = await send(w, "/api/scans/gone/file", { line: LINE, mark: "x" });
    for (const { status, body } of [
      clicked,
      await read(w, "/api/scans/gone"),
      await read(w, "/api/scans/gone/pages/1"),
    ])
      expect([status, body.problemId]).toEqual([404, undefined]);
    expect(problemsOf(w)).toEqual([]);
  });

  type Waiting = Awaited<ReturnType<typeof waiting>>;
  const afterLine = ({ w }: Waiting, then: () => void): void => {
    const sheet = w.fakes.sheet(FINANCE);
    const { writeCells } = sheet;
    sheet.writeCells = async (...args) => {
      await writeCells.apply(sheet, args);
      then();
    };
  };
  const changeFile = ({ w, id }: Waiting): void =>
    void (w.fakes.drive.files.find((f) => f.id === id)!.md5Checksum = "changed elsewhere");

  it.each<[string, (on: Waiting) => Promise<Answer>]>([
    [
      "the line got another receipt",
      (on) => {
        const other = on.w.put(FOLDERS.october, "Other.pdf", BAKERY);
        const { drive } = on.w.fakes;
        const { setProperties } = drive;
        drive.setProperties = async (...args) => {
          const saved = await setProperties.apply(drive, args);
          on.w.file(1, other);
          return saved;
        };
        return on.file({ reason: { kind: "other", text: "made up" } });
      },
    ],
    [
      "the receipt's file changed once it was on the line",
      (on) => {
        afterLine(on, () => changeFile(on));
        return on.file();
      },
    ],
    [
      "its item's line was taken out once it was on the line",
      (on) => {
        afterLine(on, () => void on.w.fakes.sheet(TOOL).tab(ITEMS_TAB).grid.splice(1, 1));
        return on.file();
      },
    ],
    [
      "the receipt's file changed while it was set aside",
      (on) => {
        const { drive } = on.w.fakes;
        const { createFolder } = drive;
        drive.createFolder = async (...args) => {
          const made = await createFolder.apply(drive, args);
          changeFile(on);
          return made;
        };
        return on.setAside();
      },
    ],
  ])("a change made meanwhile that stops a click half way: %s", async (_what, click) => {
    const on = await waiting();
    const { status, body } = await click(on);
    expect([status, body.left]).toEqual([502, expect.arrayContaining([expect.any(String)])]);
    expect([body.problemId, problemsOf(on.w)]).toEqual([undefined, []]);
    expect(on.w.served).toEqual([expect.stringMatching(/it stopped half way: /)]);
  });

  it("Settings to fix, which are the run panel's to report", async () => {
    const { w, file } = await waiting();
    const { grid } = w.fakes.sheet(TOOL).tab("Settings");
    grid.find((r) => r[0]!.text === "Signer")![1] = cell("");
    const { status, body } = await file();
    expect([status, body.problemId]).toEqual([422, undefined]);
    const change = { do: "add", tab: "Vendors", fields: {} };
    const looked = await send(w, "/api/rules/preview", change);
    expect([looked.status, looked.body.problemId]).toEqual([422, undefined]);
    expect(problemsOf(w).filter((p) => p.source !== "settings")).toEqual([]);
  });
});

describe("the same failure met again", () => {
  it("before any other is one problem, and another click's is its own", async () => {
    const { w, file, setAside } = await waiting();
    w.fakes.whoAmI = () => Promise.reject(googleDown("planted"));
    const first = (await file()).body.problemId;
    expect((await file()).body.problemId).toBe(first);
    expect((await setAside()).body.problemId).not.toBe(first);
    expect(problemsOf(w)).toHaveLength(2);
  });

  it("of no known kind is a read's own, and not an earlier click's with another cause", async () => {
    const { w, file } = await waiting();
    noMove(w);
    const clicked = (await file()).body.problemId!;
    w.fakes.sheet(FINANCE).listTabs = () => Promise.reject(new TypeError("planted"));
    const readId = (await read(w, `/api/lines/${encodeURIComponent(LINE.key)}`)).body.problemId!;
    expect(readId).toEqual(expect.any(String));
    expect(readId).not.toBe(clicked);
    // What the sidebar's Report a Problem goes by.
    expect((await w.ok<StuckView>(`/api/problems/${readId}`)).sameAs).toBe(readId);
  });

  it("leaves a filing that stopped half way its problem, when the click that finishes it can't begin", async () => {
    const { w, file } = await waiting();
    w.fakes.drive.moveFile = () => Promise.reject(googleDown("planted"));
    const half = (await file()).body.problemId!;
    w.fakes.whoAmI = () => Promise.reject(googleDown("planted"));
    expect((await file()).body.problemId).not.toBe(half);
    expect(await reportOn(w, half)).toMatch(/^Outcome: failed$/m);
  });

  it("by a page's read is one until the page was read well, and then another", async () => {
    const { w } = await waiting();
    const { listFiles } = w.fakes.drive;
    const fail = async () => {
      await w.fakes.clock.advance(10 * 60_000);
      w.fakes.drive.listFiles = () => Promise.reject(broken());
      const { body } = await read(w, "/api/scans");
      w.fakes.drive.listFiles = listFiles;
      return body.problemId;
    };
    const first = await fail();
    expect(first).toEqual(expect.any(String));
    expect(await fail()).toBe(first);
    expect((await read(w, "/api/scans")).status).toBe(200);
    expect(await fail()).not.toBe(first);
  });
});

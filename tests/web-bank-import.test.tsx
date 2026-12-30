// The Bank Import screen in the browser's place (jsdom), in the whole app: what choosing, Import, Cancel and Try Again
// send, where the focus goes, and that a reload finds the import again. What it says is app-bank-import-view.test.ts's,
// on Node. Made-up data only.

import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { FinishPreview, ImportPreview, RunEvent } from "../src/app/api";
import { NOTHING_NEW } from "../src/app/server/import-preview";
import { IMPORT_CHANGED, IMPORT_FAILED } from "../src/app/server/import-run";
import { App } from "../src/app/web/App";
import { IMPORT_UNKNOWN, IMPORT_WORDS } from "../src/app/web/bank-import-view";
import { filingUnderWay, STILL_SAVING } from "./helpers/filing-under-way";
import { APP_NOT_RUNNING } from "../src/app/web/http";
import { NO_ITEMS } from "./helpers/items-view";

const PREVIEW = "/api/import/preview";
const IMPORT = "/api/import";
const CSV = "Buchungstag;Betrag\n05.10.2026;-12,50\n";
const NAME = "example-export.csv";

const READY: Extract<ImportPreview, { state: "ready" }> = {
  state: "ready",
  file: NAME,
  accountLastFour: "0000",
  bookings: { first: "05.10.2026", last: "05.10.2026" },
  counts: { new: 1, alreadyIn: 0, pending: 0, beforeStart: 0 },
  months: [{ name: "October 2026", rows: 1, isNew: false }],
  monthsInWords: "October",
  rows: [
    {
      date: "05.10.2026",
      month: "October 2026",
      vendor: "EXAMPLE SHOP",
      category: "",
      amount: "€12.50",
      ruleMatched: false,
      needsNoReceipt: false,
    },
  ],
  nothing: null,
  notes: [],
  digest: "digest-1",
};

type Answer = () => Response | Promise<Response>;
let answers: Record<string, Answer>;
let asked: { path: string; method: string; form: FormData | null; json: unknown }[];

beforeEach(() => {
  asked = [];
  window.history.replaceState(null, "", "/bank-import");
  answers = {
    "GET /api/setup": () => Response.json({ step: "ready" }),
    "GET /api/about": () => Response.json({ version: "0.1.0", update: null, unreachable: false }),
    "GET /api/lock": () => Response.json({ state: "free" }),
    "GET /api/runs/current": () => Response.json(null),
    "GET /api/amazon": () => Response.json({ state: "signed-in", runRefused: null }),
    "GET /api/months": () =>
      Response.json({
        sheet: "test copy",
        readOn: "02.11.2026",
        year: null,
        months: [],
        items: NO_ITEMS,
        finishedYears: [],
      }),
    "GET /api/support": () =>
      Response.json({ name: "Support", email: "support@example.org", problemId: null, unsent: [] }),
    [`POST ${PREVIEW}`]: () => Response.json(READY),
  };
  vi.stubGlobal(
    "fetch",
    vi.fn(async (path: string, init?: RequestInit) => {
      const method = init?.method ?? "GET";
      const body = init?.body;
      const json: unknown = typeof body === "string" ? JSON.parse(body) : null;
      asked.push({ path, method, form: body instanceof FormData ? body : null, json });
      const answer = answers[`${method} ${path}`];
      if (answer === undefined) throw new Error(`Nothing answers ${method} ${path}`);
      return answer();
    }),
  );
});
afterEach(() => {
  vi.unstubAllGlobals();
  window.history.replaceState(null, "", "/");
});

const posts = () => asked.filter((a) => a.method === "POST");
/** What each request that sends something sent: its path, the file's name and text, and the digest. */
const sent = () =>
  Promise.all(
    posts().map(async ({ path, form }) => {
      const file = form!.get("file") as File;
      return [path, file.name, await file.text(), form!.get("digest")];
    }),
  );
const button = (name: string) => screen.findByRole<HTMLButtonElement>("button", { name });
const focused = () => document.activeElement?.textContent;

async function openScreen() {
  render(<App />);
  await button("Choose File...");
  return userEvent.setup();
}

const choose = (user: ReturnType<typeof userEvent.setup>, text = CSV) =>
  user.upload(
    screen.getByLabelText("The Bank's File", { selector: "input" }),
    new File([text], NAME, { type: "text/csv" }),
  );

/** Opens the screen and chooses the file, with the preview on screen and Import ready. */
async function openPreview() {
  const user = await openScreen();
  await choose(user);
  await waitFor(async () => expect((await button("Import 1 Row")).disabled).toBe(false));
  return user;
}

/** A run whose events the test sends one by one. */
function runEvents() {
  let controller!: ReadableStreamDefaultController<Uint8Array>;
  const stream = new ReadableStream<Uint8Array>({ start: (c) => void (controller = c) });
  const send = (event: RunEvent) =>
    act(async () => {
      controller.enqueue(new TextEncoder().encode(`data: ${JSON.stringify(event)}\n\n`));
      if (event.type === "done") controller.close();
      await Promise.resolve();
    });
  return { answer: () => new Response(stream), send };
}

describe("choosing a file", () => {
  it("opens the Mac's file window, for CSV files", async () => {
    const user = await openScreen();
    const input = screen.getByLabelText<HTMLInputElement>("The Bank's File", { selector: "input" });
    const opened = vi.spyOn(input, "click").mockImplementation(() => {});
    await user.click(await button("Choose File..."));
    expect(opened).toHaveBeenCalledTimes(1);
    expect([input.accept, posts()]).toEqual([".csv,text/csv", []]);
  });

  it("asks for its preview at once, and shows it", async () => {
    let answer!: (res: Response) => void;
    answers[`POST ${PREVIEW}`] = () => new Promise((resolve) => (answer = resolve));
    const user = await openScreen();
    await choose(user);
    // One for a screen reader, in a line that is always there, and one to see.
    expect((await screen.findAllByText("Checking the file...")).map((e) => e.getAttribute("aria-hidden"))).toEqual([
      null,
      "true",
    ]);
    await waitFor(() => expect(posts()).toHaveLength(1));
    await act(async () => answer(Response.json(READY)));

    expect(await sent()).toEqual([[PREVIEW, NAME, CSV, null]]);
    expect(focused()).toBe("The Bank's File");
    const row = within(screen.getByRole("table")).getAllByRole("row")[1]!;
    for (const words of ["05.10.2026", "October 2026", "EXAMPLE SHOP", "€12.50"])
      expect(row.textContent).toContain(words);
    expect(within(row).getByText("No vendor rule").className).toBe("muted");
    expect(screen.getByText("Ending 0000, the program's account")).toBeTruthy();
    expect(screen.getByText(IMPORT_WORDS.noUndo)).toBeTruthy();
  });

  it("can be cancelled before the preview comes, and the late answer shows nothing", async () => {
    let answer!: (res: Response) => void;
    answers[`POST ${PREVIEW}`] = () => new Promise((resolve) => (answer = resolve));
    const user = await openScreen();
    await choose(user);
    await waitFor(() => expect(posts()).toHaveLength(1));
    await user.click(await button("Cancel"));
    await act(async () => answer(Response.json(READY)));
    expect(await button("Choose File...")).toBeTruthy();
    expect(screen.queryByRole("table")).toBeNull();
  });

  it("whose preview fails says why, and Try Again sends the same file", async () => {
    const error = "Couldn't check the file. Try again, and call support if it keeps happening.";
    answers[`POST ${PREVIEW}`] = () => Response.json({ error }, { status: 502 });
    const user = await openScreen();
    await choose(user);
    expect((await screen.findByRole("alert")).textContent).toBe(error);
    answers[`POST ${PREVIEW}`] = () => Response.json(READY);
    await user.click(await button("Try Again"));
    expect(await button("Import 1 Row")).toBeTruthy();
    expect(await sent()).toEqual([
      [PREVIEW, NAME, CSV, null],
      [PREVIEW, NAME, CSV, null],
    ]);
  });
});

it("starts no import while a receipt is still being filed, and says why", async () => {
  const { user, filed } = await filingUnderWay(<App />, answers, /^Bank Import/);
  await button("Choose File...");
  await choose(user);
  const start = await button("Import 1 Row");
  expect(start.disabled).toBe(true);
  expect(screen.getByText(`Import is unavailable. ${STILL_SAVING}`)).toBeTruthy();
  await user.click(start);
  expect(posts().map((p) => p.path)).not.toContain(IMPORT);
  await filed();
  await waitFor(async () => expect((await button("Import 1 Row")).disabled).toBe(false));
});

/** A file whose bytes come only once the test says so. */
function slowFile(text: string) {
  const file = new File([text], NAME, { type: "text/csv" });
  const bytes = file.arrayBuffer.bind(file);
  let give!: () => void;
  const given = new Promise<void>((resolve) => (give = resolve));
  file.arrayBuffer = async () => {
    await given;
    return bytes();
  };
  return { file, give: () => act(async () => give()) };
}
const input = () => screen.getByLabelText("The Bank's File", { selector: "input" });

describe("the file on the Mac", () => {
  it("can change after its preview: Import sends the bytes that were previewed", async () => {
    const user = await openScreen();
    const file = new File([CSV], NAME, { type: "text/csv" });
    await user.upload(input(), file);
    await button("Import 1 Row");
    const other = new File(["changed since"], NAME, { type: "text/csv" });
    file.text = () => other.text();
    file.arrayBuffer = () => other.arrayBuffer();
    await waitFor(async () => expect((await button("Import 1 Row")).disabled).toBe(false));
    answers[`POST ${IMPORT}`] = () => Response.json({ error: "No." }, { status: 502 });
    await user.click(await button("Import 1 Row"));
    await waitFor(() => expect(posts()).toHaveLength(2));
    expect((await sent())[1]).toEqual([IMPORT, NAME, CSV, "digest-1"]);
  });

  it("that is cancelled while it is still read is never sent", async () => {
    const user = await openScreen();
    const slow = slowFile(CSV);
    await user.upload(input(), slow.file);
    await user.click(await button("Cancel"));
    await slow.give();
    expect(await button("Choose File...")).toBeTruthy();
    expect(posts()).toEqual([]);
  });

  it("that is still read when another is chosen doesn't take that one's place", async () => {
    const user = await openScreen();
    const slow = slowFile("the first one");
    await user.upload(input(), slow.file);
    await choose(user);
    await button("Import 1 Row");
    await slow.give();
    expect((await sent()).map(([, , text]) => text)).toEqual([CSV]);
    answers[`POST ${IMPORT}`] = () => Response.json({ error: "No." }, { status: 502 });
    await waitFor(async () => expect((await button("Import 1 Row")).disabled).toBe(false));
    await user.click(await button("Import 1 Row"));
    await waitFor(() => expect(posts()).toHaveLength(2));
    expect((await sent())[1]![2]).toBe(CSV);
  });
});

describe("a refusal", () => {
  it("shows its sentence and Choose Another File, and names nobody when another file helps", async () => {
    const message = "This file has no rows.";
    answers[`POST ${PREVIEW}`] = () => Response.json({ state: "refused", kind: "no-rows", message });
    const user = await openScreen();
    await choose(user);
    expect((await screen.findByRole("alert")).textContent).toBe(message);
    expect(focused()).toBe("This File Can't Be Imported");
    expect(asked.some((a) => a.path === "/api/support")).toBe(false);

    answers[`POST ${PREVIEW}`] = () => Response.json(READY);
    expect(await button("Choose Another File")).toBeTruthy();
    await choose(user);
    expect(await button("Import 1 Row")).toBeTruthy();
  });

  it("the admin can't fix names support", async () => {
    const message = "The import record isn't ready, so nothing can be imported. Call support.";
    answers[`POST ${PREVIEW}`] = () => Response.json({ state: "refused", kind: "record-not-ready", message });
    const user = await openScreen();
    await choose(user);
    expect(await screen.findByText("support@example.org")).toBeTruthy();
    expect(await button("Choose Another File")).toBeTruthy();
  });
});

describe("a file with nothing new", () => {
  const nothing = (over: object) => {
    const counts = { new: 0, alreadyIn: 1, pending: 0, beforeStart: 0 };
    return { ...READY, counts, months: [], monthsInWords: "", rows: [], nothing: NOTHING_NEW, ...over };
  };
  /** Opens the screen and chooses such a file. */
  async function openNothing(over: object) {
    answers[`POST ${PREVIEW}`] = () => Response.json(nothing(over));
    const user = await openScreen();
    await choose(user);
    return { user, file: within(await screen.findByRole("region", { name: "The Bank's File" })) };
  }

  it.each([
    ["is kept already", { kept: true }, "The file is kept in Bank statements."],
    ["has no booked row", { bookings: null }, null],
  ])("that %s has only Choose Another File", async (_what, over, words) => {
    const { file } = await openNothing(over);
    expect(file.getByText(NOTHING_NEW)).toBeTruthy();
    expect(file.queryByText(/kept in Bank statements/)?.textContent ?? null).toBe(words);
    expect(file.getAllByRole("button").map((b) => b.textContent)).toEqual(["Choose Another File"]);
  });

  it("that isn't kept is sent with its digest by Keep the File, and the result says that it is kept", async () => {
    let answer!: (res: Response) => void;
    answers[`POST ${IMPORT}`] = () => new Promise((resolve) => (answer = resolve));
    const run = runEvents();
    answers["GET /api/runs/i1/events"] = run.answer;
    const { user, file } = await openNothing({ kept: false });
    expect(file.getByText("The file isn't kept in Bank statements yet.")).toBeTruthy();
    const keep = await button("Keep the File");
    await waitFor(() => expect(keep.disabled).toBe(false));
    await user.click(keep);
    // Once it is on its way, neither button does anything, and no other file takes its place.
    await user.click(keep);
    await choose(user, "other");
    expect((await button("Choose Another File")).getAttribute("aria-disabled")).toBe("true");
    expect(await sent()).toEqual([
      [PREVIEW, NAME, CSV, null],
      [IMPORT, NAME, CSV, "digest-1"],
    ]);

    await act(async () => answer(Response.json({ runId: "i1" }, { status: 202 })));
    await run.send({ type: "step", n: 1, of: 1, name: "Keeping the file in Bank statements" });
    expect(await screen.findByText("Step 1 of 1: Keeping the file in Bank statements")).toBeTruthy();
    const message = "The bank file is kept in Bank statements. It had no new rows.";
    await run.send({ type: "done", outcome: "finished", counts: { kept: 1 }, message });
    expect(await screen.findByText(message)).toBeTruthy();
    expect(screen.getByRole("heading", { name: "File Kept" })).toBeTruthy();
  });

  it("whose answer is lost says nothing of rows", async () => {
    answers[`POST ${IMPORT}`] = () => {
      throw new TypeError("Failed to fetch");
    };
    const { user } = await openNothing({ kept: false });
    await waitFor(async () => expect((await button("Keep the File")).disabled).toBe(false));
    await user.click(await button("Keep the File"));
    const said = (await screen.findByRole("alert")).textContent;
    expect(said).toContain("It isn't known whether the file was kept.");
    expect(said).not.toContain("rows");
  });
});

describe("Cancel", () => {
  it("sends nothing, from the keyboard too, and starts again from the file", async () => {
    const user = await openPreview();
    // From the heading: Import, then Cancel.
    await user.tab();
    expect(focused()).toBe("Import 1 Row");
    await user.tab();
    await user.keyboard("{Enter}");
    expect(focused()).toBe("Choose the Bank's File");
    expect(posts().map((p) => p.path)).toEqual([PREVIEW]);
  });
});

describe("Import", () => {
  it("sends the same file and the preview's digest once, then follows the run to its result", async () => {
    let answer!: (res: Response) => void;
    answers[`POST ${IMPORT}`] = () => new Promise((resolve) => (answer = resolve));
    const run = runEvents();
    answers["GET /api/runs/i1/events"] = run.answer;
    const user = await openPreview();
    const confirm = await button("Import 1 Row");
    await user.click(confirm);
    // It waits, keeps the focus, and another click does nothing.
    expect(confirm.getAttribute("aria-disabled")).toBe("true");
    await user.click(confirm);
    await user.click(await button("Cancel"));
    expect(await sent()).toEqual([
      [PREVIEW, NAME, CSV, null],
      [IMPORT, NAME, CSV, "digest-1"],
    ]);

    await act(async () => answer(Response.json({ runId: "i1" }, { status: 202 })));
    expect(focused()).toBe("Importing");
    await run.send({ type: "step", n: 2, of: 3, name: "Adding the rows" });
    expect(await screen.findByText("Step 2 of 3: Adding the rows")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Choose File..." })).toBeNull();

    const message = "Imported 1 row into October.";
    const counts = { kept: 1, imported: 1, months: 1, marked: 0 };
    await run.send({ type: "done", outcome: "finished", counts, message });
    expect(await screen.findByText(message)).toBeTruthy();
    expect(screen.getByRole("heading", { name: "Import Finished" })).toBeTruthy();
    expect(await button("Choose File...")).toBeTruthy();

    // The months are read again, and the run isn't in the run panel there.
    await waitFor(() => expect(asked.filter((a) => a.path === "/api/months").length).toBeGreaterThan(1));
    await user.click(screen.getByRole("link", { name: "Open Months" }));
    expect(await screen.findByRole("heading", { name: "No Receipt Needed" })).toBeTruthy();
    expect(screen.queryByText(message)).toBeNull();
  });

  it("shows the new preview when something changed, and sends that one's digest next", async () => {
    const preview = { ...READY, digest: "digest-2", rows: [{ ...READY.rows[0]!, vendor: "Example Shop" }] };
    answers[`POST ${IMPORT}`] = () => Response.json({ error: IMPORT_CHANGED, preview }, { status: 409 });
    const user = await openPreview();
    await user.click(await button("Import 1 Row"));
    expect((await screen.findByRole("alert")).textContent).toBe(IMPORT_CHANGED);
    expect(screen.getByRole("table").textContent).toContain("Example Shop");
    await user.click(await button("Import 1 Row"));
    await waitFor(() => expect(posts()).toHaveLength(3));
    expect((await sent()).map(([, , , digest]) => digest)).toEqual([null, "digest-1", "digest-2"]);
  });

  it("is unavailable while a run is going, though a file can still be chosen and previewed", async () => {
    answers["GET /api/lock"] = () => Response.json({ state: "held", ours: false, banner: "A run is going." });
    const user = await openScreen();
    await screen.findByText("A run is going.");
    await choose(user);
    const confirm = await button("Import 1 Row");
    expect(confirm.disabled).toBe(true);
    expect(confirm.getAttribute("aria-describedby")).toBe("import-no-undo run-banner");
    await user.click(confirm);
    expect(posts().map((p) => p.path)).toEqual([PREVIEW]);
  });

  it("whose answer is lost never says that nothing was added", async () => {
    answers[`POST ${IMPORT}`] = () => {
      throw new TypeError("Failed to fetch");
    };
    const user = await openPreview();
    await user.click(await button("Import 1 Row"));
    expect((await screen.findByRole("alert")).textContent).toContain(IMPORT_FAILED.unknown);
    expect(focused()).toBe("The Import Didn't Finish");
  });

  it("that started though its answer was lost shows as a run, and the failure goes", async () => {
    answers[`POST ${IMPORT}`] = () => {
      answers["GET /api/runs/current"] = () => Response.json(GOING);
      throw new TypeError("Failed to fetch");
    };
    answers["GET /api/runs/i1/events"] = runEvents().answer;
    const user = await openPreview();
    await user.click(await button("Import 1 Row"));
    expect(await screen.findByText(/^Step 1 of 2/)).toBeTruthy();
    expect(screen.queryByText(/isn't running/)).toBeNull();
  });
});

const GOING = {
  runId: "i1",
  kind: "import-bank-file",
  what: "Import the bank file",
  state: "running",
  step: { n: 1, of: 2, name: "Adding the rows" },
  outcome: null,
  message: null,
};

describe("a file refused because the last import stopped", () => {
  const LOOK = "/api/import/unfinished";
  const FINISH = "/api/import/finish";
  const TO_FINISH: FinishPreview = {
    state: "ready",
    digest: "finish-1",
    imports: [
      {
        file: NAME,
        date: "02.11.2026",
        months: [
          {
            name: "October 2026",
            rows: 1,
            importAgain: true,
            effect: "Its row never reached the sheet.",
            toImport: [{ date: "02.10.2026", amount: "€8.00" }],
          },
        ],
      },
    ],
  };

  beforeEach(() => {
    const stopped = { state: "refused", kind: "earlier-import-unfinished", message: "Call support." };
    answers[`POST ${PREVIEW}`] = () => Response.json(stopped);
    answers[`GET ${LOOK}`] = () => Response.json(TO_FINISH);
  });

  it("offers Finish the Last Import, which sends the digest alone, and follows the run to its end", async () => {
    const user = await openScreen();
    await choose(user);
    expect(await screen.findByRole("heading", { name: "Look for These Rows First" })).toBeTruthy();
    expect(focused()).toBe("The Last Import Didn't Finish");
    expect(screen.getByText("€8.00")).toBeTruthy();
    expect(screen.queryByText("Call support.")).toBeNull();

    const run = runEvents();
    answers["GET /api/runs/f1/events"] = run.answer;
    answers[`POST ${FINISH}`] = () => Response.json({ runId: "f1" }, { status: 202 });
    await user.click(await button("Finish the Last Import"));
    await run.send({ type: "step", n: 1, of: 2, name: "Finishing the last import" });
    expect(await screen.findByRole("heading", { name: "Finishing the Last Import" })).toBeTruthy();
    const keep = "Keep this Mac open and online until you see Last Import Finished.";
    expect(screen.getByText(keep)).toBeTruthy();
    await run.send({ type: "done", outcome: "finished", counts: { importAgain: 1 } });
    expect(await screen.findByRole("heading", { name: "Last Import Finished" })).toBeTruthy();
    expect(screen.queryByText(keep)).toBeNull();
    expect(await button("Choose File...")).toBeTruthy();
    expect(screen.queryByText("Open Months")).toBeNull();
    expect(posts().map((p) => [p.path, p.json])).toEqual([
      [PREVIEW, null],
      [FINISH, { digest: "finish-1" }],
    ]);
  });

  it("shows what there is to finish now when that changed", async () => {
    const user = await openScreen();
    await choose(user);
    const preview = { ...TO_FINISH, digest: "finish-2" };
    answers[`POST ${FINISH}`] = () => Response.json({ error: "It changed.", preview }, { status: 409 });
    await user.click(await button("Finish the Last Import"));
    expect((await screen.findByRole("alert")).textContent).toBe("It changed.");
    await user.click(await button("Finish the Last Import"));
    await waitFor(() => expect(posts().at(-1)!.json).toEqual({ digest: "finish-2" }));
  });

  describe("only once Import was clicked", () => {
    beforeEach(() => {
      const message = "An earlier import may not have finished, so nothing can be imported. Call support.";
      const preview = { state: "refused", kind: "earlier-import-unfinished", message };
      answers[`POST ${PREVIEW}`] = () => Response.json(READY);
      answers[`POST ${IMPORT}`] = () => Response.json({ error: message, preview }, { status: 409 });
    });

    it("shows what finishing it would do, and doesn't send the admin to support", async () => {
      const user = await openPreview();
      await user.click(await button("Import 1 Row"));
      expect(await button("Finish the Last Import")).toBeTruthy();
      expect(focused()).toBe("The Last Import Didn't Finish");
      expect(screen.queryByText(/Call support/)).toBeNull();
    });

    it("says why when the app can't look at that import, and another click asks again", async () => {
      const gone = () => {
        throw new TypeError("Failed to fetch");
      };
      const user = await openPreview();
      for (const [look, says] of [
        [() => Response.json({ error: "Couldn't look." }, { status: 502 }), "Couldn't look."],
        [gone, APP_NOT_RUNNING],
      ] as const) {
        answers[`GET ${LOOK}`] = look;
        await user.click(await button("Import 1 Row"));
        await waitFor(() => expect(screen.getByRole("alert").textContent).toBe(says));
      }
      answers[`GET ${LOOK}`] = () => Response.json(TO_FINISH);
      await user.click(await button("Import 1 Row"));
      expect(await button("Finish the Last Import")).toBeTruthy();
    });
  });

  it("whose look at that import fails says why, and Try Again checks the same file", async () => {
    answers[`GET ${LOOK}`] = () => Response.json({ error: "Couldn't look." }, { status: 502 });
    const user = await openScreen();
    await choose(user);
    expect((await screen.findByRole("alert")).textContent).toBe("Couldn't look.");
    answers[`GET ${LOOK}`] = () => Response.json(TO_FINISH);
    await user.click(await button("Try Again"));
    expect(await button("Finish the Last Import")).toBeTruthy();
  });
});

describe("the page left or loaded again", () => {
  it("finds the import that is going, and says nobody knows when the app lost it", async () => {
    answers["GET /api/runs/current"] = () => Response.json(GOING);
    answers["GET /api/runs/i1/events"] = runEvents().answer;
    const { unmount } = render(<App />);
    expect(await screen.findByText("Step 1 of 2: Adding the rows")).toBeTruthy();
    unmount();

    const error = "The app restarted during the run.";
    answers["GET /api/runs/i1/events"] = () => Response.json({ error }, { status: 404 });
    render(<App />);
    expect((await screen.findByRole("alert")).textContent).toBe(`${error} ${IMPORT_UNKNOWN}`);
  });

  it("shows the stuck panel of an import the app lost", async () => {
    answers["GET /api/runs/current"] = () => Response.json(GOING);
    const problemId = "p1";
    answers["GET /api/runs/i1/events"] = () => Response.json({ error: "Lost.", problemId }, { status: 404 });
    const stuck = { problemId, sameAs: problemId, title: "The run stopped", stuck: "Stuck.", kept: "Kept.", works: [] };
    answers["GET /api/problems/p1"] = () => Response.json({ ...stuck, canStartAgain: true });
    render(<App />);
    expect(await screen.findByRole("heading", { name: "The run stopped" })).toBeTruthy();
    expect(screen.getByRole("alert").textContent).toContain("Lost.");
    expect(screen.queryByText("What Still Works")).toBeNull();
  });

  describe("while the import is still in its check", () => {
    const CHECKING = { state: "held", ours: true, starting: "import-bank-file", banner: "A run is going." };
    const OLDER = { ...GOING, runId: "i0", state: "done", outcome: "finished", message: "Imported 9 rows." };
    const done = (message: string): RunEvent => ({ type: "done", outcome: "finished", counts: {}, message });
    const ended = (message: string) => () => new Response(`data: ${JSON.stringify(done(message))}\n\n`);

    beforeEach(() => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      answers["GET /api/runs/i0/events"] = ended("Imported 9 rows.");
      answers["GET /api/runs/i1/events"] = ended("Imported 1 row.");
    });
    afterEach(() => void vi.useRealTimers());

    it("says that it starts, not how the one before it ended, and then finds it", async () => {
      answers["GET /api/lock"] = () => Response.json(CHECKING);
      answers["GET /api/runs/current"] = () => Response.json(OLDER);
      render(<App />);
      expect(await screen.findByText("Starting...")).toBeTruthy();
      expect(screen.queryByText("Imported 9 rows.")).toBeNull();
      expect(screen.queryByRole("button", { name: "Choose File..." })).toBeNull();

      answers["GET /api/lock"] = () => Response.json({ state: "free" });
      answers["GET /api/runs/current"] = () => Response.json({ ...GOING, state: "done", outcome: "finished" });
      await act(() => vi.advanceTimersByTimeAsync(2_000));
      expect(await screen.findByText("Imported 1 row.")).toBeTruthy();
    });

    it("finds a run that another window started at the next look, and says how it ended", async () => {
      render(<App />);
      await button("Choose File...");
      answers["GET /api/runs/current"] = () => Response.json({ ...GOING, state: "done", outcome: "finished" });
      await act(() => vi.advanceTimersByTimeAsync(20_000));
      expect(await screen.findByText("Imported 1 row.")).toBeTruthy();
    });

    it("passes over a look from before Import was answered, which still gives the run before it", async () => {
      const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
      render(<App />);
      await button("Choose File...");
      await choose(user);
      await waitFor(async () => expect((await button("Import 1 Row")).disabled).toBe(false));
      let late!: (res: Response) => void;
      answers["GET /api/runs/current"] = () => new Promise((resolve) => (late ??= resolve));
      await act(() => vi.advanceTimersByTimeAsync(20_000));
      const run = runEvents();
      answers["GET /api/runs/i1/events"] = run.answer;
      answers[`POST ${IMPORT}`] = () => Response.json({ runId: "i1" }, { status: 202 });
      await user.click(await button("Import 1 Row"));
      await run.send({ type: "step", n: 1, of: 3, name: "Keeping the file in Bank statements" });
      await act(async () => late(Response.json(OLDER)));
      expect(screen.getByText("Step 1 of 3: Keeping the file in Bank statements")).toBeTruthy();
    });

    it("says no more that a run is in the way once that has ended", async () => {
      const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
      render(<App />);
      await button("Choose File...");
      await choose(user);
      await waitFor(async () => expect((await button("Import 1 Row")).disabled).toBe(false));
      answers["GET /api/lock"] = () => Response.json({ state: "held", ours: false, banner: "A run is going." });
      answers[`POST ${IMPORT}`] = () => Response.json({ error: "Another run is going." }, { status: 409 });
      await user.click(await button("Import 1 Row"));
      expect(await screen.findByText("Another run is going.")).toBeTruthy();
      expect(await screen.findByText("A run is going.")).toBeTruthy();
      answers["GET /api/lock"] = () => Response.json({ state: "free" });
      await act(() => vi.advanceTimersByTimeAsync(20_000));
      await waitFor(() => expect(screen.queryByText("Another run is going.")).toBeNull());
      expect((await button("Import 1 Row")).disabled).toBe(false);
    });
  });

  it("keeps the preview while the admin looks at another page", async () => {
    const user = await openPreview();
    await user.click(screen.getByRole("link", { name: "Runs" }));
    await user.click(screen.getByRole("link", { name: "Bank Import" }));
    expect(await button("Import 1 Row")).toBeTruthy();
    expect(focused()).toBe("Bank Import");
    expect(posts()).toHaveLength(1);
  });
});

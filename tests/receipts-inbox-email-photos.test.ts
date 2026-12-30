// A photo in an email (#696): it comes in as a receipt of its own, and an email counts as done only when everything in it
// that could be a receipt is in and decided. On the fakes, with made-up emails in the shapes the mail programs send. What
// the Mac's own sips and the real printer make of a photo is in picture-real.test.ts. Synthetic data only.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import type { GmailPart } from "../src/shared/gmail-part";
import { documentsOf, inboxName, parseMessage, withTextPieces } from "../src/tools/receipts-inbox/email";
import { PHOTOS_COME_IN } from "../src/tools/receipts-inbox/email-pictures";
import { DISCARDED_LABEL, planLabels } from "../src/tools/receipts-inbox/label-email";
import { pullEmail } from "../src/tools/receipts-inbox/pull-email";
import { buildPullEmailReport, leftOutLines } from "../src/tools/receipts-inbox/report";
import {
  BAKERY,
  BOOKS,
  bringIn,
  bringInWorld,
  type BringInWorld,
  decide,
  FLORIST,
  fromEmail,
  GARAGE,
  inboxPath,
  onList,
  pdfOf,
  receive,
  TEST,
} from "./helpers/bring-in-world";
import { filer, html, MAIL_PROGRAMS, type MailFile, multi, plain, PROGRAMS } from "./helpers/email-shapes";
import { madeUpPicture } from "./helpers/fake-pictures";
import { REPO_ROOT, sourceFiles } from "./helpers/source-imports";

const EMAIL_LABEL = "To process";
const { Gmail: gmailMail, "Apple Mail": appleMail } = MAIL_PROGRAMS;

const picture = (name: string, type: string, width: number, height: number, shows: string): MailFile => ({
  name,
  type,
  content: madeUpPicture(width, height, shows),
});
/** A photo of a receipt, as a phone takes it. */
const photo = (shows: string, name = "IMG_0001.jpeg"): MailFile => picture(name, "image/jpeg", 4032, 3024, shows);
const LOGO = picture("logo.png", "image/png", 320, 90, "Example logo");
const DOCX: MailFile = {
  name: "Bill.docx",
  type: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  content: "words",
};

const labels = ({ fakes }: BringInWorld): { waiting: string[]; done: string[] } => ({
  waiting: fakes.gmail.labels.get(EMAIL_LABEL) ?? [],
  done: fakes.gmail.labels.get(DISCARDED_LABEL) ?? [],
});
const uploaded = ({ fakes }: BringInWorld): string[] =>
  fakes.drive.uploads.map((u) => `${u.appProperties!.gmailMessageId}/${u.appProperties!.part}`);
const setAside = (w: BringInWorld, id: string, part = 1): void =>
  decide(w, fromEmail(w, id, part), { discarded: "Private" });

/** A run with door 1 open for photos. */
const run = (w: BringInWorld, over: Parameters<typeof bringIn>[1] = {}) => bringIn(w, { photosComeIn: true, ...over });

const FROM = "Example Sender, 13.11.2026";
const HELD_ONE = `1 email keeps its label: Something in it that may be a receipt didn't come in. To see what it is, open in Gmail the email from ${FROM}`;
const HELD_TWO = `2 emails keep their label: Something in each that may be a receipt didn't come in. To see what it is, open in Gmail the emails from ${FROM}; ${FROM}`;
const ONLY_SMALL = `1 small picture in an email was left out. Nothing else was attached to the email from ${FROM}. To check for a receipt, open the email in Gmail`;
/** The email from this sender instead. */
const sentBy = (w: BringInWorld, id: string, from: string): void => {
  w.fakes.gmail.messages.get(id)!.payload.headers!.find((h) => h.name === "From")!.value = from;
};

describe("an email with a photo", () => {
  it.each(PROGRAMS)("from %s keeps its label until the photo is in the inbox and decided", async (program) => {
    const w = await bringInWorld();
    receive(w, "aa01", MAIL_PROGRAMS[program]({ words: "See attached", attached: [photo(BAKERY)] }));
    const { drive } = w.fakes;
    const upload = drive.upload.bind(drive);
    drive.upload = async () => Promise.reject(new Error("Drive is down"));
    await run(w);
    expect([uploaded(w), labels(w)]).toEqual([[], { waiting: ["aa01"], done: [] }]);

    drive.upload = upload;
    const { said } = await run(w);
    expect(said[0]).toBe("1 receipt came in from 1 email, with 1 photo among them");
    expect(uploaded(w)).toEqual(["aa01/2"]);
    expect(Object.keys(await onList(w))).toEqual([fromEmail(w, "aa01", 2)]);
    await run(w);
    expect(labels(w)).toEqual({ waiting: ["aa01"], done: [] });

    setAside(w, "aa01", 2);
    await run(w);
    expect(labels(w)).toEqual({ waiting: [], done: ["aa01"] });
    expect(uploaded(w)).toEqual(["aa01/2"]);
  });

  it.each(PROGRAMS)("and a PDF, from %s, keeps it until both are decided", async (program) => {
    for (const first of [1, 2]) {
      const w = await bringInWorld();
      const attached = [photo(BAKERY), pdfOf(w, "Bill.pdf", BOOKS)];
      receive(w, "aa01", MAIL_PROGRAMS[program]({ words: "Paid 12,50 in all", attached }));
      await run(w);
      // The PDF is 1, wherever the photo stands, and the text isn't brought in beside it.
      expect(uploaded(w)).toEqual(["aa01/1", "aa01/2"]);
      expect(Object.keys(await onList(w)).sort()).toEqual([fromEmail(w, "aa01"), fromEmail(w, "aa01", 2)].sort());
      setAside(w, "aa01", first);
      await run(w);
      expect(labels(w)).toEqual({ waiting: ["aa01"], done: [] });
      setAside(w, "aa01", 3 - first);
      await run(w);
      expect(labels(w)).toEqual({ waiting: [], done: ["aa01"] });
    }
  });

  it("gives a receipt on the list for each photo, and the same picture twice gives one", async () => {
    const w = await bringInWorld();
    const attached = [photo(BAKERY), photo(BOOKS, "IMG_0002.jpeg"), photo(BAKERY, "Copy.jpeg")];
    receive(w, "aa01", appleMail({ words: "Two receipts", attached }));
    const { said } = await run(w);
    expect(said[0]).toBe("2 receipts came in from 1 email, with 2 photos among them");
    expect(Object.keys(await onList(w)).sort()).toEqual([fromEmail(w, "aa01", 2), fromEmail(w, "aa01", 3)].sort());

    // Nor in a later run, when the first of the two is in Drive and only the second would be new.
    const again = await run(w);
    expect(again.said[0]).toBe("No new receipts in email");
    for (const part of [2, 3]) setAside(w, "aa01", part);
    await run(w);
    expect([uploaded(w), labels(w).done]).toEqual([["aa01/2", "aa01/3"], ["aa01"]]);
  });

  it("names the photo's file as an emailed PDF's, and one with no name of its own by the subject", async () => {
    const w = await bringInWorld();
    receive(w, "aa01", gmailMail({ words: "Here", attached: [photo(BAKERY), photo(BOOKS, "")] }));
    await run(w);
    expect(w.fakes.drive.uploads.map((u) => u.name)).toEqual([
      "Email 2026-11-13 Example Sender - IMG_0001.pdf",
      "Email 2026-11-13 Example Sender - Your bill.pdf",
    ]);
  });

  it("makes a page of each with the photo alone, at most 3,000 pixels long and never larger than it was", async () => {
    const w = await bringInWorld();
    const attached = [
      picture("Large.heic", "image/heic", 8064, 6048, BAKERY),
      picture("Shot.png", "image/png", 700, 1400, BOOKS),
    ];
    receive(w, "aa01", gmailMail({ words: "Here", attached }));
    await run(w);
    expect(w.pictures.made).toEqual([
      { width: 3000, height: 2250 },
      { width: 700, height: 1400 },
    ]);
    expect(w.fakes.print.calls).toHaveLength(2);
    for (const page of w.fakes.print.calls) expect(page.match(/<img /g)).toHaveLength(1);
  });
});

describe("a photo's number", () => {
  it("goes by its place among all the pictures, the small ones and the repeated ones counted too", async () => {
    const w = await bringInWorld();
    const attached = [
      { ...LOGO, name: "Icon.png" },
      photo(BAKERY),
      photo(BAKERY, "Copy.jpeg"),
      photo(BOOKS),
      pdfOf(w, "One.pdf", GARAGE),
      pdfOf(w, "Two.pdf", FLORIST),
    ];
    receive(w, "aa01", gmailMail({ words: "Here", inText: [LOGO], attached }));
    await run(w);
    // Two PDFs. The logo in the text is picture 1 and the same one attached is 2; the photos are 3 and 5.
    expect(uploaded(w)).toEqual(["aa01/1", "aa01/2", "aa01/5", "aa01/7"]);
  });
});

describe("the text beside a photo", () => {
  it.each([
    ["See attached", false],
    ["Sent on 13.11.2026 at 09:15, order 4711", false],
    ["Dinner, 12,50 in all", true],
    ["Dinner, $12.50 in all", true],
    ["Dinner for 1.234,50 €", true],
  ])("%j: comes in too is %s", async (words, isIn) => {
    for (const program of PROGRAMS) {
      const w = await bringInWorld();
      receive(w, "aa01", MAIL_PROGRAMS[program]({ words, attached: [photo(BAKERY)] }));
      await run(w);
      expect(uploaded(w)).toEqual(isIn ? ["aa01/1", "aa01/2"] : ["aa01/2"]);
      setAside(w, "aa01", 2);
      await run(w);
      expect(labels(w).done).toEqual(isIn ? [] : ["aa01"]);
    }
  });

  it("is read in every piece Apple Mail cuts it in, and printed with all of them", async () => {
    const w = await bringInWorld();
    const { file, attachments } = filer();
    const payload = multi("mixed", plain("Lunch"), file(photo(BAKERY), "inline"), plain("It was 12,50"));
    receive(w, "aa01", { payload, attachments });
    await run(w);
    expect(uploaded(w)).toEqual(["aa01/1", "aa01/2"]);
    expect(w.fakes.print.calls[0]).toContain("Lunch\nIt was 12,50");
  });

  it.each(["250&nbsp;&euro;", "250&#160;&#8364;", "&euro;&nbsp;250"])(
    "comes in when a mail program wrote its amount as %s",
    async (amount) => {
      const w = await bringInWorld();
      const { file, attachments } = filer();
      receive(w, "aa01", {
        payload: multi("mixed", html(`Dinner, ${amount}`), file(photo(BAKERY), "inline")),
        attachments,
      });
      await run(w);
      expect(uploaded(w)).toEqual(["aa01/1", "aa01/2"]);
    },
  );

  it("comes in with its amount when only its plain piece has one", async () => {
    const w = await bringInWorld();
    const { file, attachments } = filer();
    const payload = multi("mixed", plain("Lunch, 12,50"), file(photo(BAKERY), "inline"), html("Sent through a list"));
    receive(w, "aa01", { payload, attachments });
    await run(w);
    expect(uploaded(w)).toEqual(["aa01/1", "aa01/2"]);
    for (const words of ["Lunch, 12,50", "Sent through a list"]) expect(w.fakes.print.calls[0]).toContain(words);
  });
});

// Exchange gives a piece of the text that stands after a photo a file name, so Gmail has it as an attachment.
describe("a piece of the text that Exchange made an attachment", () => {
  const PIECES = [
    ["ATT00001.htm", "text/html"],
    ["ATT00001.txt", "text/plain"],
  ] as const;
  const mail = (first: GmailPart, name: string, type: string, words: string) => {
    const { file, attachments } = filer();
    const piece: MailFile = { name, type, content: words };
    return { payload: multi("mixed", first, file(photo(BAKERY), "inline"), file(piece, "attachment")), attachments };
  };

  it.each(PIECES)("%s, with no amount in it, doesn't keep the email waiting", async (name, type) => {
    const w = await bringInWorld();
    receive(w, "aa01", mail(plain("See attached"), name, type, "Sent from my phone"));
    const { said } = await run(w);
    expect(said.filter((line) => line.includes("label"))).toEqual([]);
    expect(uploaded(w)).toEqual(["aa01/2"]);
    setAside(w, "aa01", 2);
    await run(w);
    expect(labels(w)).toEqual({ waiting: [], done: ["aa01"] });
  });

  it.each(PIECES)("%s, with an amount in it, comes in with the rest of the text", async (name, type) => {
    for (const first of [plain("Lunch"), html("Lunch")]) {
      const w = await bringInWorld();
      receive(w, "aa01", mail(first, name, type, "It was 12,50"));
      await run(w);
      expect(uploaded(w)).toEqual(["aa01/1", "aa01/2"]);
      for (const words of ["Lunch", "It was 12,50"]) expect(w.fakes.print.calls[0]).toContain(words);
      setAside(w, "aa01", 2);
      await run(w);
      expect(labels(w).done).toEqual([]);
      setAside(w, "aa01");
      await run(w);
      expect(labels(w).done).toEqual(["aa01"]);
    }
  });

  it("that Gmail doesn't give leaves the email for the next run", async () => {
    const w = await bringInWorld();
    const { payload, attachments } = mail(plain("Lunch"), "ATT00001.htm", "text/html", "It was 12,50");
    receive(w, "aa01", { payload, attachments: { a1: attachments.a1! } });
    const { said } = await run(w);
    expect(said[0]).toBe("1 email not brought in whole: The next run tries again");
    expect([uploaded(w), labels(w).waiting]).toEqual([[], ["aa01"]]);
  });

  it("is read in the letters of an older mail program too", () => {
    const message = parseMessage("m1", mail(plain("Lunch"), "ATT00001.txt", "text/plain", "").payload);
    // 0x80 is the euro sign there, and no letter at all in UTF-8.
    const whole = withTextPieces(message, [Buffer.concat([Buffer.from("It was 250 "), Buffer.from([0x80])])]);
    expect(whole.text).toBe("Lunch\nIt was 250 €");
  });

  it.each([
    ["ATT00001.htm", "application/octet-stream"],
    ["ATT00001.docx", "text/plain"],
    ["ATT bill.htm", "text/html"],
  ])("is told by its name and its type: %s as %s keeps the label", async (name, type) => {
    const w = await bringInWorld();
    receive(w, "aa01", mail(plain("See attached"), name, type, "words"));
    expect((await run(w)).said.at(-1)).toBe(HELD_ONE);
  });
});

describe("a small picture", () => {
  it.each(PROGRAMS)("in a signature, from %s, leaves the email to come in as without it", async (program) => {
    const mail = (inText: MailFile[]) => MAIL_PROGRAMS[program]({ words: "Your bill: 14,00", inText });
    const [without, w] = [await bringInWorld(), await bringInWorld()];
    receive(without, "aa01", mail([]));
    await run(without);
    receive(w, "aa01", mail([LOGO]));
    const { said, counts } = await run(w);
    const files = ({ fakes }: BringInWorld) => fakes.drive.uploads.map((u) => [u.name, u.appProperties, u.bytes]);
    expect(files(w)).toEqual(files(without));
    expect(said.slice(0, 2)).toEqual(["1 receipt came in from 1 email", ONLY_SMALL]);
    expect(counts).toMatchObject({ smallPictures: 1 });
    expect(counts).not.toHaveProperty("heldBack");

    setAside(w, "aa01");
    await run(w);
    expect(labels(w).done).toEqual(["aa01"]);
  });

  it("is told by its short side: under 500 pixels it is small, however it lies", async () => {
    const w = await bringInWorld();
    const attached = [
      picture("A.png", "image/png", 499, 3000, BAKERY),
      picture("B.png", "image/png", 3000, 499, BOOKS),
      picture("C.png", "image/png", 500, 500, GARAGE),
    ];
    receive(w, "aa01", gmailMail({ words: "Here", attached }));
    const { said } = await run(w);
    expect(uploaded(w)).toEqual(["aa01/4"]);
    expect(said.slice(0, 2)).toEqual([
      "1 receipt came in from 1 email, with 1 photo among them",
      `2 small pictures in emails were left out. There was one beside a PDF or a photo in the email from ${FROM}. To check for a receipt, open the email in Gmail`,
    ]);
  });

  it.each(PROGRAMS)(
    "attached as a file beside a PDF, from %s, has its email named, which is done all the same",
    async (program) => {
      const w = await bringInWorld();
      const attached = [pdfOf(w, "Bill.pdf", BOOKS), { ...LOGO, name: "Till.png" }];
      receive(w, "aa01", MAIL_PROGRAMS[program]({ words: "Here", attached }));
      const { said, counts } = await run(w);
      expect(said[1]).toBe(
        `1 small picture in an email was left out. There was one beside a PDF or a photo in the email from ${FROM}. To check for a receipt, open the email in Gmail`,
      );
      expect(counts).toMatchObject({ emailed: 1, smallPictures: 1 });
      expect(counts).not.toHaveProperty("heldBack");
      expect(uploaded(w)).toEqual(["aa01/1"]);
      setAside(w, "aa01");
      await run(w);
      expect(labels(w)).toEqual({ waiting: [], done: ["aa01"] });
    },
  );

  it.each(PROGRAMS)(
    "that the text shows beside a PDF, from %s, is counted and its email isn't named",
    async (program) => {
      const w = await bringInWorld();
      const attached = [pdfOf(w, "Bill.pdf", BOOKS)];
      receive(w, "aa01", MAIL_PROGRAMS[program]({ words: "Here", inText: [LOGO], attached }));
      expect((await run(w)).said[1]).toBe("1 small picture in an email was left out");
    },
  );

  it("is told by the HTML alone: how the picture says it is attached doesn't count, nor an ID that only begins alike", async () => {
    const shown = async (id: string, words: string): Promise<boolean> => {
      const w = await bringInWorld();
      const { file, attachments } = filer();
      const files = [file(LOGO, "attachment", id), file(pdfOf(w, "Bill.pdf", BOOKS), "attachment")];
      receive(w, "aa01", { payload: multi("mixed", html(words), ...files), attachments });
      return (await run(w)).said[1] === "1 small picture in an email was left out";
    };
    expect(await shown("logo@x.example", '<img src="cid:logo@x.example">')).toBe(true);
    expect(await shown("logo@x.example", "<img src='CID:logo%40x.example'>")).toBe(true);
    expect(await shown("logo", '<p style="background:url(cid:logo)">')).toBe(true);
    expect(await shown("logo", '<img src="cid:logo2">')).toBe(false);
    expect(await shown("logo", "The logo")).toBe(false);
  });

  it("is named with those that had nothing else, five of each at most, and the rest are counted", async () => {
    const w = await bringInWorld();
    const id = (n: number): string => `aa${String(n).padStart(2, "0")}`;
    const mail = (n: number, attached: MailFile[]): void => {
      receive(w, id(n), gmailMail({ words: `Email ${n}`, attached }));
      sentBy(w, id(n), `Sender ${n} <bills@sender.example>`);
    };
    mail(1, [LOGO]);
    for (let n = 2; n <= 10; n++) mail(n, [LOGO, pdfOf(w, `Bill ${n}.pdf`, BOOKS)]);
    for (let n = 11; n <= 16; n++) mail(n, [DOCX]);
    const { said } = await run(w);
    const names = (first: number): string => [0, 1, 2, 3, 4].map((i) => `Sender ${first + i}, 13.11.2026`).join("; ");
    expect(said[1]).toBe(
      `10 small pictures in emails were left out. Nothing else was attached to the email from Sender 1, 13.11.2026. There was one beside a PDF or a photo in each of the emails from ${names(2)}; and 4 more. To check for a receipt, open the emails in Gmail`,
    );
    expect(said.at(-1)).toBe(
      `6 emails keep their label: Something in each that may be a receipt didn't come in. To see what it is, open in Gmail the emails from ${names(11)}; and 1 more`,
    );
  });

  it("is counted with a PDF beside it too, and an email that had nothing else attached is named", async () => {
    const w = await bringInWorld();
    receive(w, "aa01", gmailMail({ words: "Here", inText: [LOGO], attached: [pdfOf(w, "Bill.pdf", BOOKS)] }));
    receive(w, "aa02", gmailMail({ words: "One", inText: [LOGO] }));
    receive(w, "aa03", gmailMail({ words: "Two", inText: [LOGO] }));
    const { said, counts } = await run(w);
    expect(said[1]).toBe(
      `3 small pictures in emails were left out. Nothing else was attached to the emails from ${FROM}; ${FROM}. To check for a receipt, open the emails in Gmail`,
    );
    expect(counts).toMatchObject({ smallPictures: 3 });
  });

  it("leaves the email waiting while its text isn't in", async () => {
    const w = await bringInWorld();
    receive(w, "aa01", gmailMail({ words: "Your bill: 14,00", inText: [LOGO] }));
    w.fakes.printHtml = async () => Buffer.alloc(0);
    const { said } = await run(w);
    expect(said[0]).toBe("1 email not brought in whole: The next run tries again");
    expect([uploaded(w), labels(w)]).toEqual([[], { waiting: ["aa01"], done: [] }]);
  });

  it("can be a GIF, and a large GIF is held back", async () => {
    const w = await bringInWorld();
    const gif = (width: number) => picture("image001.gif", "image/gif", width, width, BAKERY);
    receive(w, "aa01", gmailMail({ words: "One", inText: [gif(80)] }));
    receive(w, "aa02", gmailMail({ words: "Two", attached: [gif(900)] }));
    const { said } = await run(w);
    expect(uploaded(w)).toEqual(["aa01/1", "aa02/1"]);
    expect(said).toContain(HELD_ONE);
    for (const id of ["aa01", "aa02"]) setAside(w, id);
    await run(w);
    expect(labels(w)).toEqual({ waiting: ["aa02"], done: ["aa01"] });
  });
});

describe("something else attached", () => {
  it.each<MailFile>([
    { name: "Broken.jpeg", type: "image/jpeg", content: "no picture" },
    { name: "Nothing.jpeg", type: "image/jpeg", content: "" },
    picture("Receipt.webp", "image/webp", 2000, 2000, FLORIST),
    DOCX,
    { name: "Bills.zip", type: "application/zip", content: "zip" },
    { name: "Bill.html", type: "text/html", content: "words" },
  ])("$name keeps the label, while the email's other documents come in and are read", async (other) => {
    const w = await bringInWorld();
    const attached = [other, pdfOf(w, "Bill.pdf", BOOKS), photo(BAKERY)];
    receive(w, "aa01", gmailMail({ words: "Here", attached }));
    receive(w, "aa02", gmailMail({ words: "Here", attached: [photo(GARAGE)] }));
    const { said, outcome, counts } = await run(w);
    expect(outcome).toBe("finished");
    expect(Object.keys(await onList(w))).toHaveLength(3);
    expect(said.at(-1)).toBe(HELD_ONE);
    expect(counts).toMatchObject({ emailed: 3, heldBack: 1 });

    for (const { id } of w.fakes.drive.files.filter((f) => f.appProperties.gmailMessageId !== undefined))
      decide(w, id, { discarded: "Private" });
    expect((await run(w)).said.at(-1)).toBe(HELD_ONE);
    expect(labels(w)).toEqual({ waiting: ["aa01"], done: ["aa02"] });
  });

  it("is an email inside the email, too, whose own PDF comes in", async () => {
    const w = await bringInWorld();
    const { file, attachments } = filer();
    const inner = multi("mixed", plain("Your bill"), file(pdfOf(w, "Bill.pdf", BOOKS), "attachment"));
    const payload = multi("mixed", plain("Forwarded"), { ...inner, mimeType: "message/rfc822" });
    receive(w, "aa01", { payload, attachments });
    const { said } = await run(w);
    expect([said.at(-1), uploaded(w)]).toEqual([HELD_ONE, ["aa01/1"]]);
  });

  it("names the email with nothing else of it, and a bank identifier in its sender's name is scrubbed", async () => {
    const w = await bringInWorld();
    const iban = "DE00 1234 5678 9012 3456 78";
    receive(w, "aa01", gmailMail({ words: "Here", attached: [DOCX] }));
    receive(w, "aa02", gmailMail({ words: "Here", attached: [LOGO, pdfOf(w, "Bill.pdf", BOOKS)] }));
    for (const id of ["aa01", "aa02"]) sentBy(w, id, `Example ${iban} <bills@sender.example>`);
    const { said } = await run(w);
    const all = said.join("\n");
    expect(all.match(/from Example …, 13\.11\.2026/g)).toHaveLength(2);
    for (const word of ["3456", "Your bill", "Bill.", "logo", "bills@"]) expect(all).not.toContain(word);
  });

  it("is named by the day this Mac's clock shows, as Gmail does, not the sender's", async () => {
    vi.stubEnv("TZ", "Europe/Berlin");
    const w = await bringInWorld();
    receive(w, "aa01", gmailMail({ words: "Here", attached: [DOCX] }));
    const headers = w.fakes.gmail.messages.get("aa01")!.payload.headers!;
    headers.find((h) => h.name === "Date")!.value = "Thu, 12 Nov 2026 20:00:00 -0700 (PDT)";
    expect((await run(w)).said.at(-1)).toBe(HELD_ONE);
    vi.unstubAllEnvs();
  });

  it.each([
    ['"Muster; Markt" <a@sender.example>', "Muster, Markt"],
    ["Muster\r\n\tMarkt\u0007 <a@sender.example>", "Muster Markt"],
    ["Muster \u202egro\u2067 <a@sender.example>", "Muster gro"],
    ["<bills@sender.example>", "bills@sender.example"],
    ["", "unknown sender"],
    ["\u202e <>", "unknown sender"],
    [`${"Muster".repeat(30)} <a@sender.example>`, `${"Muster".repeat(9)}Mus...`],
    // Scrubbed before it is cut: a cut through an account number would leave its start.
    [`${"x".repeat(45)} DE00 1234 5678 9012 3456 78 <a@sender.example>`, `${"x".repeat(45)} …`],
  ])("is named in one short part of the line, whatever the sender is called: %j", async (from, name) => {
    const w = await bringInWorld();
    receive(w, "aa01", gmailMail({ words: "Here", attached: [DOCX] }));
    sentBy(w, "aa01", from);
    expect((await run(w)).said.at(-1)).toBe(HELD_ONE.replace("Example Sender", name));
  });

  it("keeps the labels of several emails, and the run says how many", async () => {
    const w = await bringInWorld();
    for (const id of ["aa01", "aa02"]) receive(w, id, gmailMail({ words: `Here, ${id}`, attached: [DOCX] }));
    const { said, counts } = await run(w);
    expect(said.at(-1)).toBe(HELD_TWO);
    expect(counts).toMatchObject({ heldBack: 2 });
  });

  it("is told apart from a document the app can't place", async () => {
    const w = await bringInWorld();
    receive(w, "aa01", gmailMail({ words: "One", attached: [DOCX] }));
    receive(w, "aa02", gmailMail({ words: "Two", attached: [photo(BAKERY)] }));
    await run(w);
    // The photo's PDF went into a month folder by hand.
    const month = w.fakes.drive.addPath([...inboxPath(w).slice(0, -1), "(10) October 2026 Receipts"]);
    const moved = w.fakes.drive.files.find((f) => f.id === fromEmail(w, "aa02", 2))!;
    Object.assign(moved, { folderId: month, parents: [month] });
    const { said, counts } = await run(w);
    expect(said.slice(-2)).toEqual([
      HELD_ONE,
      "1 email keeps its label: The app can't tell what became of one of its documents",
    ]);
    expect(counts).toMatchObject({ heldBack: 2 });
  });

  it.each([
    ["invite.ics", "text/calendar"],
    ["invite.ics", "application/ics"],
    ["Contact.vcf", "text/vcard"],
    ["smime.p7s", "application/pkcs7-signature"],
    ["signature.asc", "application/octet-stream"],
  ])("isn't counted when it is %s, as %s", async (name, type) => {
    const w = await bringInWorld();
    receive(w, "aa01", gmailMail({ words: "Here", attached: [{ name, type, content: "x" }] }));
    const { said } = await run(w);
    expect(said.filter((line) => line.includes("label"))).toEqual([]);
    setAside(w, "aa01");
    await run(w);
    expect(labels(w).done).toEqual(["aa01"]);
  });

  it("is a photo that can be measured but not turned into a JPEG, too, and the text comes in in its place", async () => {
    const w = await bringInWorld();
    w.pictures.broken.add(BAKERY);
    receive(w, "aa01", gmailMail({ words: "See attached", attached: [photo(BAKERY)] }));
    const { said, outcome } = await run(w);
    expect([outcome, said.at(-1), uploaded(w)]).toEqual(["finished", HELD_ONE, ["aa01/1"]]);
  });
});

describe("an email that came in before", () => {
  it("gets only its photo, and nothing twice", async () => {
    const w = await bringInWorld();
    receive(w, "aa01", gmailMail({ words: "See attached", attached: [photo(BAKERY)] }));
    receive(w, "aa02", gmailMail({ words: "Here", attached: [photo(BOOKS), pdfOf(w, "Bill.pdf", GARAGE)] }));
    receive(w, "aa03", gmailMail({ words: "Your bill: 47,11", inText: [LOGO] }));
    await run(w, { photosComeIn: false });
    expect(uploaded(w)).toEqual(["aa01/1", "aa02/1", "aa03/1"]);

    expect((await run(w)).said[0]).toBe("2 receipts came in from 2 emails, with 2 photos among them");
    expect(uploaded(w).slice(3)).toEqual(["aa01/2", "aa02/2"]);
    await run(w);
    expect(uploaded(w)).toHaveLength(5);

    // The text that came in before still has to be decided.
    for (const id of ["aa01", "aa02"]) setAside(w, id, 2);
    await run(w);
    expect(labels(w).done).toEqual([]);
    for (const id of ["aa01", "aa02"]) setAside(w, id);
    await run(w);
    expect([labels(w).waiting, labels(w).done.sort()]).toEqual([["aa03"], ["aa01", "aa02"]]);
  });

  it("isn't asked for a photo again that is in Drive", async () => {
    const w = await bringInWorld();
    receive(w, "aa01", gmailMail({ words: "Here", attached: [photo(BAKERY)] }));
    await run(w);
    const [fetched, made] = [w.fakes.gmail.fetched.length, w.pictures.made.length];
    await run(w);
    expect([w.fakes.gmail.fetched.length, w.pictures.made.length]).toEqual([fetched, made]);
  });
});

describe("on the test copy", () => {
  it("counts the photos, says what the run would do, and uploads, prints and labels nothing", async () => {
    const w = await bringInWorld({ target: TEST });
    receive(w, "aa01", appleMail({ words: "Here", attached: [photo(BAKERY), photo(BOOKS)] }));
    receive(w, "aa02", gmailMail({ words: "Your bill: 14,00", inText: [LOGO] }));
    receive(w, "aa03", gmailMail({ words: "Here", attached: [DOCX, pdfOf(w, "Bill.pdf", GARAGE)] }));
    const { said, counts } = await run(w);
    expect(said).toEqual([
      "Would bring in 4 receipts from 3 emails, with 2 photos among them",
      ONLY_SMALL,
      "0 receipts read",
      HELD_ONE,
    ]);
    expect(counts).not.toHaveProperty("emailed");
    const { drive, gmail, print } = w.fakes;
    expect([drive.uploads, gmail.modified, gmail.created, print.calls]).toEqual([[], [], [], []]);
  });
});

describe("what is in an email", () => {
  const photoOf = (type: string, filename: string): GmailPart => ({
    mimeType: type,
    filename,
    body: { attachmentId: "a1", size: 10 },
  });
  const parsed = (...parts: GmailPart[]) => parseMessage("m1", multi("mixed", ...parts));

  it.each([
    ["image/jpeg", ""],
    ["image/jpg", "a"],
    ["image/png", "a.png"],
    ["IMAGE/HEIC", "a"],
    ["application/octet-stream", "IMG_1.HEIC"],
    ["application/octet-stream", "a.JPG"],
  ])("%s called %j is a picture", (type, filename) => {
    const { pictures, hasOtherAttachment } = parsed(plain("x"), photoOf(type, filename));
    expect([pictures.map((p) => p.place), hasOtherAttachment]).toEqual([[1], false]);
  });

  it("is a small picture that Gmail gives in the message itself, too", async () => {
    const w = await bringInWorld();
    const content = Buffer.from(madeUpPicture(900, 900, BAKERY)).toString("base64url");
    const inline: GmailPart = { mimeType: "image/png", filename: "", body: { data: content } };
    receive(w, "aa01", { payload: multi("related", html("Here"), inline), attachments: {} });
    await run(w);
    expect(uploaded(w)).toEqual(["aa01/2"]);
  });

  it("is an email attached to it, whose own PDF comes in and whose text is held back", () => {
    const inner: GmailPart = {
      ...multi("mixed", plain("Your bill"), photoOf("application/pdf", "Bill.pdf")),
      mimeType: "message/rfc822",
    };
    const message = parsed(plain("Forwarded"), inner);
    expect([message.pdfs.length, message.hasOtherAttachment]).toEqual([1, true]);
  });

  it("is a PDF with no name and a text too long for the message, which don't come in", () => {
    for (const type of ["application/pdf", "text/html"])
      expect(parsed(plain("x"), photoOf(type, "")).hasOtherAttachment).toBe(true);
    expect(parsed(plain("x"), html("y"), { mimeType: "text/plain", body: { size: 0 } }).hasOtherAttachment).toBe(false);
  });

  it("gives its documents as before when no photo comes in", () => {
    const message = parsed(plain("See attached"), photoOf("image/jpeg", "a.jpg"));
    expect(documentsOf(message)).toEqual([{ part: 1, kind: "body" }]);
    const docs = documentsOf(message, message.pictures);
    expect(docs).toEqual([{ part: 2, kind: "photo", filename: "a.jpg" }]);
    expect(inboxName(message, docs[0]!)).toBe("Email undated unknown sender - a.pdf");
  });
});

describe("on the command line", () => {
  it("lists a photo in the manifest with the email's other documents, and names what was left out", async () => {
    const w = await bringInWorld();
    const { gmail, drive, disk } = w.fakes;
    const attached = [pdfOf(w, "Bill.pdf", BOOKS), photo(BAKERY), DOCX];
    receive(w, "aa01", gmailMail({ words: "Here", attached }));
    receive(w, "aa02", gmailMail({ words: "Your bill: 14,00", inText: [LOGO] }));
    const pull = (dryRun: boolean) =>
      pullEmail(
        {
          gmail,
          drive,
          print: w.fakes.printHtml,
          pictures: w.pictures,
          makeDir: disk.makeDir,
          writeFile: disk.writeFileSync,
          log: () => {},
        },
        {
          dryRun,
          label: EMAIL_LABEL,
          query: null,
          inboxPaths: [inboxPath(w)],
          localDir: "/local",
          manifest: { entries: [] },
          photosComeIn: true,
        },
      );
    expect((await pull(true)).pulled.map((p) => p.kind)).toEqual(["attachment", "photo", "body"]);
    expect(drive.uploads).toEqual([]);

    const result = await pull(false);
    const { entries } = result.manifest;
    expect(entries.map((e) => e.source)).toEqual([
      { gmailMessageId: "aa01", part: 1 },
      { gmailMessageId: "aa01", part: 2 },
      { gmailMessageId: "aa02", part: 1 },
    ]);
    // The email waits for the photo as for any document.
    entries[0]!.discarded = "Private";
    expect(planLabels({ entries }, new Map())[0]).toMatchObject({ state: "open", open: [entries[1]!.driveName] });
    const lines = [
      "aa01: has an attachment that isn't a PDF or a photo; label-email doesn't know of it",
      "Small pictures left out: 1",
      "Nothing but small pictures attached: Example Sender, 13.11.2026",
    ];
    expect(leftOutLines(result)).toEqual(lines);
    const report = buildPullEmailReport(result, { date: "", driveLabel: "", label: EMAIL_LABEL, query: null });
    for (const line of [...lines, "| Photos | 1 |"]) expect(report.toString()).toContain(line);
  });
});

// Door 1: one constant switches it, and with it off all is as it was before photos came in.
describe("the switch for photos", () => {
  it("is on, by the one constant, and no code goes round it", () => {
    expect(PHOTOS_COME_IN).toBe(true);
    const naming = (word: RegExp) =>
      [...sourceFiles("src"), ...sourceFiles("scripts")].filter((f) =>
        word.test(readFileSync(join(REPO_ROOT, f), "utf8")),
      );
    const tool = (name: string) => `src/tools/receipts-inbox/${name}.ts`;
    expect(naming(/PHOTOS_COME_IN/).sort()).toEqual([tool("email-pictures"), tool("pull-email")]);
    // The three that hand on what a test gave. The app gives nothing.
    expect(naming(/photosComeIn/).sort()).toEqual([tool("bring-in"), tool("email-pictures"), tool("pull-email")]);
  });

  it("off: no photo goes up, everything else comes in as before, and the email keeps its label and is counted", async () => {
    const w = await bringInWorld();
    receive(w, "aa01", appleMail({ words: "See attached", attached: [photo(BAKERY)] }));
    receive(w, "aa02", gmailMail({ words: "Here", attached: [photo(BOOKS), pdfOf(w, "Bill.pdf", GARAGE)] }));
    receive(w, "aa03", gmailMail({ words: "Your bill: 47,11", inText: [LOGO] }));
    const first = await bringIn(w, { photosComeIn: false });
    expect(uploaded(w)).toEqual(["aa01/1", "aa02/1", "aa03/1"]);
    expect(first.said[0]).toBe("3 receipts came in from 3 emails");
    expect(w.pictures.made).toEqual([]);
    for (const id of ["aa01", "aa02", "aa03"]) setAside(w, id);
    const { said, counts } = await bringIn(w, { photosComeIn: false });
    expect(said.at(-1)).toBe(HELD_TWO);
    expect(counts).toMatchObject({ heldBack: 2, labelled: 1 });
    expect(labels(w)).toEqual({ waiting: ["aa01", "aa02"], done: ["aa03"] });
    expect(uploaded(w)).toHaveLength(3);
  });

  it("the app opens pictures with the Mac's own tool", () => {
    const start = readFileSync(join(REPO_ROOT, "src/app/server/start.ts"), "utf8");
    expect(start).toContain("pictures: macPictures()");
  });
});

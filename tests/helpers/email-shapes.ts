// Made-up emails in the shapes that Gmail, Apple Mail and Outlook send, as Gmail's API gives them. What differs is how the
// parts are nested, what a picture in the text is called and whether it is said to be an attachment. Synthetic data only.

import type { GmailPart } from "../../src/shared/gmail-part";

export interface MailFile {
  name: string;
  type: string;
  content: string;
}

export interface Mail {
  payload: GmailPart;
  attachments: Record<string, string>;
}

export interface MailOf {
  words: string;
  /** Pictures shown in the text, such as a signature's logo. */
  inText?: readonly MailFile[];
  attached?: readonly MailFile[];
}

const b64 = (text: string): string => Buffer.from(text, "utf8").toString("base64url");
export const plain = (words: string): GmailPart => ({
  mimeType: "text/plain",
  filename: "",
  body: { data: b64(words), size: words.length },
});
export const html = (words: string): GmailPart => ({
  mimeType: "text/html",
  filename: "",
  body: { data: b64(`<div style="line-height:1.50;margin:0 12.75px">${words}</div>`), size: words.length },
});
/** HTML that shows these pictures, by their Content-IDs. */
const htmlWith = (words: string, ids: readonly string[]): GmailPart =>
  html([words, ...ids.map((id) => `<img src="cid:${id}">`)].join(""));
export const multi = (kind: string, ...parts: GmailPart[]): GmailPart => ({
  mimeType: `multipart/${kind}`,
  filename: "",
  body: { size: 0 },
  parts,
});

/** The parts of one email's files, which keep their contents for Gmail to give out. */
export function filer(): { file: (file: MailFile, how: "inline" | "attachment", id?: string) => GmailPart } & Pick<
  Mail,
  "attachments"
> {
  const attachments: Record<string, string> = {};
  return {
    attachments,
    file({ name, type, content }, how, id) {
      const attachmentId = `a${Object.keys(attachments).length + 1}`;
      attachments[attachmentId] = content;
      return {
        mimeType: type,
        filename: name,
        headers: [
          { name: "Content-Type", value: `${type}; name="${name}"` },
          { name: "Content-Disposition", value: `${how}; filename="${name}"` },
          ...(id === undefined ? [] : [{ name: "Content-ID", value: `<${id}>` }]),
        ],
        body: { attachmentId, size: Buffer.byteLength(content) },
      };
    },
  };
}

/** Gmail on the web: a picture in the text stands beside both kinds of text. An attached file has a Content-ID too. */
export function gmailMail({ words, inText = [], attached = [] }: MailOf): Mail {
  const { file, attachments } = filer();
  const ids = inText.map((_, i) => `ii_m${i}x`);
  const both = multi("alternative", plain(words), htmlWith(words, ids));
  const text = inText.length === 0 ? both : multi("related", both, ...inText.map((f, i) => file(f, "inline", ids[i])));
  const files = attached.map((f, i) => file(f, "attachment", `f_m${i}x`));
  return { payload: files.length === 0 ? text : multi("mixed", text, ...files), attachments };
}

/**
 * Apple Mail. A picture in the text stands with the HTML inside the choice of the two. A photo sent from an iPhone is said
 * to be "inline" too, and cuts the text in pieces.
 */
export function appleMail({ words, inText = [], attached = [] }: MailOf): Mail {
  const { file, attachments } = filer();
  const ids = inText.map((_, i) => `LOGO-${i}`);
  const logos = inText.map((f, i) => file(f, "inline", ids[i]));
  const withHtml = logos.length === 0 ? html(words) : multi("related", htmlWith(words, ids), ...logos);
  if (attached.length > 0) {
    const pieces = attached.flatMap((f) => [file(f, "inline"), plain("\r\n\r\n")]);
    return { payload: multi("mixed", logos.length === 0 ? plain(words) : withHtml, ...pieces), attachments };
  }
  return { payload: multi("alternative", plain(words), withHtml), attachments };
}

/** Outlook calls the pictures in a text image001.png and so on. */
export function outlookMail({ words, inText = [], attached = [] }: MailOf): Mail {
  const { file, attachments } = filer();
  const named = inText.map((f, i) => ({ ...f, name: `image00${i + 1}.${f.type.split("/")[1]}` }));
  const idOf = (f: MailFile): string => `${f.name}@01DC0000.00000000`;
  const both = multi("alternative", plain(words), htmlWith(words, named.map(idOf)));
  const text = named.length === 0 ? both : multi("related", both, ...named.map((f) => file(f, "inline", idOf(f))));
  const payload = attached.length === 0 ? text : multi("mixed", text, ...attached.map((f) => file(f, "attachment")));
  return { payload, attachments };
}

export const MAIL_PROGRAMS = { Gmail: gmailMail, "Apple Mail": appleMail, Outlook: outlookMail } as const;
export type MailProgram = keyof typeof MAIL_PROGRAMS;
export const PROGRAMS = Object.keys(MAIL_PROGRAMS) as MailProgram[];

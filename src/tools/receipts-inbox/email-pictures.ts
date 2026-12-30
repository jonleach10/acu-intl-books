// The pictures of an email: which are photos, that come in as receipts of their own, which are small, and whether anything
// in the email is left out that could be a receipt. How a picture is attached doesn't decide what comes in, since Apple Mail
// can send a photo in the same way as a logo.

import type { PicturePort } from "../../shared/reading/picture";
import { type EmailMessage, type EmailPicture, isShownInText, photoPart } from "./email";

/**
 * Door 1: whether a photo's PDF goes up to the receipts inbox, in the app's run and on the command line. This is the one
 * place that connects it. With false, an email with a photo comes in as before, but it counts as having something left
 * out, so it keeps its label.
 */
export const PHOTOS_COME_IN: boolean = true;

/** A picture whose short side has fewer pixels is most likely a logo or an icon. */
export const PHOTO_SHORT_SIDE = 500;
/** Enough to read a till receipt by, and small enough for the reader and for Drive. */
export const PHOTO_LONG_SIDE = 3000;

export interface PicturesOfEmail {
  /** Those that are in Drive already, and those that can come in. */
  photos: EmailPicture[];
  /** The photos that aren't in Drive yet, as JPEGs, by the number of their document. */
  jpegs: Map<number, Uint8Array>;
  /** How many pictures were left out for being small. */
  small: number;
  /** Whether one of those is attached as a file, and not shown in the email's text as a logo is. */
  isSmallAttached: boolean;
  /** Whether it has an attachment that doesn't come in and could be a receipt. */
  isSomethingLeftOut: boolean;
}

export async function picturesOf(
  message: EmailMessage,
  ports: {
    /** Without it no picture can be opened. */
    pictures?: PicturePort;
    fetch: (picture: EmailPicture) => Promise<Uint8Array>;
    /** Whether the document of this number is in Drive already. */
    isThere: (part: number) => boolean;
  },
  photosComeIn: boolean,
): Promise<PicturesOfEmail> {
  const { pictures } = ports;
  const found: PicturesOfEmail = {
    photos: [],
    jpegs: new Map(),
    small: 0,
    isSmallAttached: false,
    isSomethingLeftOut: message.hasOtherAttachment,
  };
  const fetched = new Map<EmailPicture, Uint8Array>();
  const bytesOf = async (picture: EmailPicture): Promise<Uint8Array> => {
    const bytes = fetched.get(picture) ?? (await ports.fetch(picture));
    fetched.set(picture, bytes);
    return bytes;
  };
  const seen: EmailPicture[] = [];
  /** Whether the email has this picture before. One that is in Drive is fetched for that only when the sizes are equal. */
  const isAgain = async (picture: EmailPicture): Promise<boolean> => {
    for (const other of seen)
      if (other.size === picture.size && Buffer.compare(await bytesOf(other), await bytesOf(picture)) === 0)
        return true;
    return false;
  };

  for (const picture of message.pictures) {
    const part = photoPart(message, picture);
    if (part !== null && ports.isThere(part)) {
      found.photos.push(picture);
      seen.push(picture);
      continue;
    }
    if (await isAgain(picture)) continue;
    seen.push(picture);
    const bytes = await bytesOf(picture);
    const size = (await pictures?.size(bytes)) ?? null;
    if (size !== null && Math.min(size.width, size.height) < PHOTO_SHORT_SIDE) {
      found.small++;
      found.isSmallAttached ||= !isShownInText(message, picture);
      continue;
    }
    const canComeIn = size !== null && part !== null && photosComeIn;
    const jpeg = canComeIn ? await pictures!.jpeg(bytes, PHOTO_LONG_SIDE) : null;
    if (jpeg === null) {
      found.isSomethingLeftOut = true;
      continue;
    }
    found.photos.push(picture);
    found.jpegs.set(part!, jpeg);
  }
  return found;
}

/** A page with the photo alone, which fits on one page of the printer's (print.ts) and stands upright there. */
export function photoHtml(jpeg: Uint8Array): string {
  const style = "html,body{margin:0}img{display:block;max-width:190mm;max-height:270mm}";
  const src = `data:image/jpeg;base64,${Buffer.from(jpeg).toString("base64")}`;
  return `<!doctype html><meta charset="utf-8"><style>${style}</style><img src="${src}">`;
}

// The text on a receipt that has none of its own, read by the text reader macOS has built in: the port, why a receipt
// stays unread, and the words that stand on one printed line put back together. Pure: mac-text-program.ts starts the
// reader, and the sandbox's fake answers in its place.

/** Why the Mac gave no text. */
export type MacTextProblem = "not-a-mac" | "no-text" | "locked" | "broken" | "timed-out" | "failed";

/**
 * The receipt's text, one string per page, as a PDF's own text and Drive's OCR come: a printed line is one line, its
 * words left to right, so a total stands beside its amount. A page with no text among others that have some is "".
 */
export type MacTextResult = { ok: true; pages: string[] } | { ok: false; why: MacTextProblem };

export interface MacTextPort {
  /** Reads a PDF or a picture on this Mac. It never throws: a receipt it can't read says why. */
  read(path: string): Promise<MacTextResult>;
}

export interface MacPagePort {
  /** One page of a PDF, counted from 1, as a PNG that reads upright; null when the Mac can't draw it. It never throws. */
  draw(path: string, page: number): Promise<Uint8Array | null>;
}

/** Each reason in words. */
export const MAC_TEXT_REASONS: Record<MacTextProblem, string> = {
  "not-a-mac": "The text on a scan can only be read on a Mac.",
  "no-text": "No text was found on this receipt.",
  locked: "This receipt needs a password. Save a copy without one.",
  broken: "This receipt can't be opened. The file is damaged, or isn't a PDF or a picture.",
  "timed-out": "Reading this receipt took too long, so it was stopped.",
  failed: "The Mac couldn't read this receipt.",
};

/** A corner, in pixels from the page's bottom left. */
type Corner = [x: number, y: number];

/** One piece of text as the reader finds it: its top left, top right and bottom left corners. */
interface Piece {
  text: string;
  corners: [Corner, Corner, Corner];
}

/** What launcher/read-text.js prints. */
type Printed = { pages: { lines: Piece[] }[] } | { problem: "locked" | "broken" };

/** The picture the reader printed; null for anything else. */
export function macPageFrom(printed: string): Uint8Array | null {
  try {
    const { png } = JSON.parse(printed) as { png?: unknown };
    return typeof png === "string" && png !== "" ? new Uint8Array(Buffer.from(png, "base64")) : null;
  } catch {
    return null;
  }
}

/** What the reader printed, as the port gives it. */
export function macTextFrom(printed: string): MacTextResult {
  try {
    const answer = JSON.parse(printed) as Printed;
    if ("problem" in answer) return { ok: false, why: answer.problem };
    const pages = answer.pages.map(({ lines }) => pageText(lines));
    return pages.some((page) => page !== "") ? { ok: true, pages } : { ok: false, why: "no-text" };
  } catch {
    // The error isn't told: it could quote the receipt.
    return { ok: false, why: "failed" };
  }
}

/**
 * The page's text, a printed line per line. The reader gives "SUMME" and its amount as two pieces. They are one line
 * when they stand at one height along the page's own slant, since on a tilted page the far end of a line can be level
 * with the next one.
 */
function pageText(pieces: readonly Piece[]): string {
  let across = 0;
  let up = 0;
  for (const { corners } of pieces) {
    across += corners[1][0] - corners[0][0];
    up += corners[1][1] - corners[0][1];
  }
  const length = Math.hypot(across, up) || 1;
  const [cos, sin] = [across / length, up / length];

  const placed = pieces
    .map(({ text, corners: [topLeft, topRight, bottomLeft] }) => {
      const x = (topRight[0] + bottomLeft[0]) / 2;
      const y = (topRight[1] + bottomLeft[1]) / 2;
      const tall = Math.hypot(topLeft[0] - bottomLeft[0], topLeft[1] - bottomLeft[1]);
      return { text, along: x * cos + y * sin, height: y * cos - x * sin, tall };
    })
    .sort((a, b) => b.height - a.height);

  const rows: (typeof placed)[] = [];
  for (const piece of placed) {
    const row = rows.at(-1);
    const first = row?.[0];
    if (row && first && first.height - piece.height < Math.min(first.tall, piece.tall) / 2) row.push(piece);
    else rows.push([piece]);
  }
  return rows
    .map((row) =>
      row
        .sort((a, b) => a.along - b.along)
        .map(({ text }) => text)
        .join(" "),
    )
    .join("\n");
}

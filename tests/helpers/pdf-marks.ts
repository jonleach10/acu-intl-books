// Where a one-page PDF's texts and drawn lines are, in the page's own points, read by pdf.js: not the library the forms
// are made with, so a test of where something is printed doesn't ask the code that printed it.

import { extractTextItems, getDocumentProxy, getResolvedPDFJS } from "unpdf";

export interface Mark {
  /** The text; "" for a drawn line, a box or a bullet. */
  text: string;
  left: number;
  right: number;
  bottom: number;
  top: number;
}

/** Helvetica's and Arial Narrow's letters reach at most this far below and above the baseline, as a part of the size. */
const DESCENT = 0.25;
const ASCENT = 0.95;

export async function pageTexts(pdf: Uint8Array): Promise<Mark[]> {
  const { items } = await extractTextItems(new Uint8Array(pdf));
  return items[0]!
    .filter((i) => i.str.trim() !== "")
    .map((i) => ({
      text: i.str,
      left: i.x,
      right: i.x + i.width,
      bottom: i.y - DESCENT * i.fontSize,
      top: i.y + ASCENT * i.fontSize,
    }));
}

type Matrix = readonly [number, number, number, number, number, number];

/** Every path the page paints, as the box round it. A path that only clips what follows shows nothing, so it isn't one. */
export async function pageLines(pdf: Uint8Array): Promise<Mark[]> {
  const { OPS } = await getResolvedPDFJS();
  const page = await (await getDocumentProxy(new Uint8Array(pdf))).getPage(1);
  const { fnArray, argsArray } = await page.getOperatorList();
  const marks: Mark[] = [];
  let now: Matrix = [1, 0, 0, 1, 0, 0];
  const saved: Matrix[] = [];
  fnArray.forEach((fn, i) => {
    const args = argsArray[i] as unknown[];
    if (fn === OPS.save) saved.push(now);
    else if (fn === OPS.restore) now = saved.pop() ?? now;
    else if (fn === OPS.transform) now = times(now, args as unknown as Matrix);
    else if (fn === OPS.constructPath && args[0] !== OPS.endPath) {
      const [x0, y0, x1, y1] = Array.from(args[2] as ArrayLike<number>) as [number, number, number, number];
      const [ax, ay] = at(now, x0, y0);
      const [bx, by] = at(now, x1, y1);
      marks.push({
        text: "",
        left: Math.min(ax, bx),
        right: Math.max(ax, bx),
        bottom: Math.min(ay, by),
        top: Math.max(ay, by),
      });
    }
  });
  return marks;
}

function times(m: Matrix, n: Matrix): Matrix {
  return [
    m[0] * n[0] + m[2] * n[1],
    m[1] * n[0] + m[3] * n[1],
    m[0] * n[2] + m[2] * n[3],
    m[1] * n[2] + m[3] * n[3],
    m[0] * n[4] + m[2] * n[5] + m[4],
    m[1] * n[4] + m[3] * n[5] + m[5],
  ];
}

function at(m: Matrix, x: number, y: number): [number, number] {
  return [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];
}

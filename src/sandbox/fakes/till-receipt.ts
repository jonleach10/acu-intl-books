// A till receipt as a PNG, for the pages the Mac draws: its lines in the dots of a till's printer, so that a shot shows a
// receipt that can be read. Capitals without accents, digits and a few marks; anything else is left blank.

import { crc32, deflateSync } from "node:zlib";

/** Five columns of seven dots each, as two hex digits a column, the lowest bit on top. */
const DOTS: Readonly<Record<string, string>> = {
  ...{ "0": "3E5149453E", "1": "00427F4000", "2": "4261514946", "3": "2141454B31", "4": "1814127F10" },
  ...{ "5": "2745454539", "6": "3C4A494930", "7": "0171090503", "8": "3649494936", "9": "064949291E" },
  ...{ A: "7E1111117E", B: "7F49494936", C: "3E41414122", D: "7F4141221C", E: "7F49494941", F: "7F09090901" },
  ...{ G: "3E4149497A", H: "7F0808087F", I: "00417F4100", J: "2040413F01", K: "7F08142241", L: "7F40404040" },
  ...{ M: "7F020C027F", N: "7F0408107F", O: "3E4141413E", P: "7F09090906", Q: "3E4151215E", R: "7F09192946" },
  ...{ S: "4649494931", T: "01017F0101", U: "3F4040403F", V: "1F2040201F", W: "3F4038403F", X: "6314081463" },
  ...{ Y: "0708700807", Z: "6151494543", ".": "0060600000", ",": "0050300000", ":": "0036360000", "-": "0808080808" },
};
/** Pixels to a dot, dots to a character with the gap after it, and dots to a line. */
const [DOT, WIDE, TALL] = [3, 6, 12];
const MARGIN = 48;
const [PAPER, INK] = [0xfb, 0x30];

/** `across` is how many characters a line holds. */
export function tillReceipt(lines: readonly string[], across: number): Uint8Array {
  const width = across * WIDE * DOT + 2 * MARGIN;
  const height = lines.length * TALL * DOT + 2 * MARGIN;
  // Each row begins with a byte that says how it is packed: 0, as it is.
  const rows = Buffer.alloc((width + 1) * height, PAPER);
  for (let y = 0; y < height; y++) rows[y * (width + 1)] = 0;
  lines.forEach((line, l) =>
    [...plain(line)].forEach((char, c) => {
      const columns = Buffer.from(DOTS[char] ?? "", "hex");
      columns.forEach((dots, x) => {
        for (let y = 0; y < 7; y++) {
          if (((dots >> y) & 1) === 0) continue;
          const [left, top] = [MARGIN + (c * WIDE + x) * DOT, MARGIN + (l * TALL + y) * DOT];
          for (let i = 0; i < DOT; i++)
            rows.fill(INK, (top + i) * (width + 1) + 1 + left, (top + i) * (width + 1) + 1 + left + DOT);
        }
      });
    }),
  );
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  // Eight bits a pixel, in grey.
  header[8] = 8;
  const signature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  return Buffer.concat([
    signature,
    chunk("IHDR", header),
    chunk("IDAT", deflateSync(rows)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

function chunk(name: string, data: Buffer): Buffer {
  const body = Buffer.concat([Buffer.from(name, "latin1"), data]);
  const [length, check] = [Buffer.alloc(4), Buffer.alloc(4)];
  length.writeUInt32BE(data.length);
  check.writeUInt32BE(crc32(body));
  return Buffer.concat([length, body, check]);
}

const plain = (text: string): string => text.normalize("NFD").replace(/\p{M}/gu, "").toUpperCase();

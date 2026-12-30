// Text helpers shared by the formats and the format detection.

const BOM = String.fromCharCode(0xfeff);

/** Removes a leading byte order mark. */
export function stripBom(text: string): string {
  return text.startsWith(BOM) ? text.slice(1) : text;
}

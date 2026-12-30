// The deny list's matching: the values that must never be in a problem report. buildReport
// uses it to drop a frame's function name that holds one; gate.ts uses it on the final text, and on the admin's
// words in cleanWords. One matcher, so what the report drops is what the gate would refuse.

/** Unicode's compatibility form: a letter and its marks as one character, a no-break space as a plain one. */
export function compatible(text: string): string {
  return text.normalize("NFKC");
}

/** Deny-list values shorter than this are too common to tell from other words. */
const MIN_DENY = 4;

function escape(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * The deny list as one pattern, for text in its compatibility form: each value whole, ignoring case, with any run
 * of spaces or line breaks where the value has a space. Null when no value is long enough.
 */
export function denyPattern(deny: readonly string[]): RegExp | null {
  const values = deny.map((d) => compatible(d).trim()).filter((d) => d.length >= MIN_DENY);
  if (values.length === 0) return null;
  const sources = values
    .sort((a, b) => b.length - a.length)
    .map((v) =>
      v
        .split(/\s+/)
        .map(escape)
        .join(String.raw`\s+`),
    );
  return new RegExp(`(?<![\\p{L}\\p{N}])(?:${sources.join("|")})(?![\\p{L}\\p{N}])`, "giu");
}

/** Whether the text holds a value of the pattern denyPattern made. */
export function holdsDenied(text: string, denied: RegExp | null): boolean {
  return denied !== null && compatible(text).match(denied) !== null;
}

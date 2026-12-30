// "What was fixed" (#78, Q5 (a)). CHANGES.md holds every release's notes in plain words, newest first: a
// "## <version>" heading, then one "- " line per note. A PR on main bumps package.json's version and adds its entry;
// the release refuses a version with no entry. The app shows the entries since the version it updated from (78c).
// Pure: the caller reads the files.

export interface ChangesEntry {
  version: string;
  notes: string[];
}

const HEADING = /^## (.*)$/;
const NOTE = /^- (.+)$/;
/** A release's version: three numbers. */
export const VERSION = /^\d+\.\d+\.\d+$/;

/** CHANGES.md's entries, newest first. Throws on a heading that isn't a version, an empty entry or a wrong order. */
export function parseChanges(markdown: string): ChangesEntry[] {
  const entries: ChangesEntry[] = [];
  for (const [i, raw] of markdown.split(/\r?\n/).entries()) {
    const line = raw.trimEnd();
    const heading = HEADING.exec(line);
    if (heading) {
      const version = heading[1]!.trim();
      if (!VERSION.test(version)) throw new Error(`CHANGES.md line ${i + 1}: "${version}" isn't a version.`);
      const last = entries.at(-1);
      if (last && compareVersions(version, last.version) >= 0)
        throw new Error(`CHANGES.md line ${i + 1}: ${version} comes after ${last.version}; keep them newest first.`);
      entries.push({ version, notes: [] });
      continue;
    }
    const current = entries.at(-1);
    if (current === undefined || line === "") continue;
    const note = NOTE.exec(line);
    if (!note) throw new Error(`CHANGES.md line ${i + 1}: under ${current.version}, every line is a "- " note.`);
    current.notes.push(note[1]!.trim());
  }
  const empty = entries.find((e) => e.notes.length === 0);
  if (empty) throw new Error(`CHANGES.md: ${empty.version} has no notes.`);
  return entries;
}

/** The version's entry. Throws when there's none: every release says what was fixed. */
export function entryFor(entries: readonly ChangesEntry[], version: string): ChangesEntry {
  const entry = entries.find((e) => e.version === version);
  if (!entry) throw new Error(`CHANGES.md has no entry for ${version}. Add what was fixed before releasing it.`);
  return entry;
}

/** The entries after `from`, up to and including `to`, newest first. None when `to` isn't newer (a rollback). */
export function notesSince(entries: readonly ChangesEntry[], from: string, to: string): ChangesEntry[] {
  return entries.filter((e) => compareVersions(e.version, from) > 0 && compareVersions(e.version, to) <= 0);
}

/**
 * release.json, one key per line, so install.sh can read the version and the checksum with sed before Node is there.
 * The copy inside the archive has no checksum; the published one, beside the archive, has it.
 */
export function releaseJson(release: { version: string; node: string; notes: string[]; sha256?: string }): string {
  const { version, node, notes, sha256 } = release;
  return `${JSON.stringify({ v: 1, version, node, notes, ...(sha256 === undefined ? {} : { sha256 }) }, null, 2)}\n`;
}

/** changes.json: every entry, newest first, for the app's "What was fixed". */
export function changesJson(entries: readonly ChangesEntry[]): string {
  return `${JSON.stringify({ v: 1, entries }, null, 2)}\n`;
}

/** Negative when a is older than b, zero when the same, positive when newer. Both are three numbers. */
export function compareVersions(a: string, b: string): number {
  const pa = a.split(".").map(Number);
  const pb = b.split(".").map(Number);
  for (let i = 0; i < 3; i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d !== 0) return d;
  }
  return 0;
}

// Who owes a reimbursable charge (Owed by): a program, a group or a person, typed as free text. Pure. Lines whose
// names differ only in case or spacing are the same debtor, grouped by debtorKey.

/** The debtor a name stands for: trimmed, inner spaces collapsed, lower case. */
export function debtorKey(name: string): string {
  return name.trim().replace(/\s+/g, " ").toLowerCase();
}

/** Each debtor's first spelling, trimmed, most used first; first seen first among debtors used as often. */
export function owedBySuggestions(lines: readonly { owedBy: string }[]): string[] {
  const seen = new Map<string, { spelling: string; count: number }>();
  for (const { owedBy } of lines) {
    const key = debtorKey(owedBy);
    if (key === "") continue;
    const entry = seen.get(key);
    if (entry) entry.count++;
    else seen.set(key, { spelling: owedBy.trim(), count: 1 });
  }
  // Map keeps insertion order and sort is stable, so ties stay in first-seen order.
  return [...seen.values()].sort((a, b) => b.count - a.count).map((e) => e.spelling);
}

/** The name to write for what the admin typed: an earlier line's first spelling when the key matches, else the typed name tidied. */
export function spellingFor(typed: string, lines: readonly { owedBy: string }[]): string {
  const key = debtorKey(typed);
  const earlier = lines.find((l) => debtorKey(l.owedBy) === key);
  return earlier ? earlier.owedBy.trim() : typed.trim().replace(/\s+/g, " ");
}

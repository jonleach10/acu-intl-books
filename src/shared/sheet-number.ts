// Cents as the number a sheet's cell holds. Money is whole cents everywhere else, so this is the one place that turns them
// into a float to write one (rule L4 in CLAUDE.md).

/** 840 → 8.4, the number nearest to the amount, as if it were typed. The sheet shows it by the cell's own format. */
export function toSheetNumber(cents: number): number {
  if (!Number.isSafeInteger(cents)) throw new Error("An amount goes to the sheet from whole cents");
  return cents / 100;
}

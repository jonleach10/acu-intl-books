// The vendor alias table (config/vendor-aliases.json): which raw counterparty is which vendor, the
// Category for debits, and the Category for credits. Pure: takes a parsed object, does no file access,
// so the web app can keep the same data in a sheet tab or database later.
//
// A null Category for credits is one that is turned off: whatever names it still decides the credit, and gives it
// none. Only the rule tabs can say it (src/shared/rules/read.ts); parseAliasTable refuses it, so an alias file can't.

export interface VendorAlias {
  /** A prefix of the counterparty; compared case-insensitively with whitespace collapsed. */
  match: string;
  vendor: string;
  /** Category for debits from this vendor. */
  category?: string;
  /** Category for credits from this vendor (a utility refund); beats the credit rules. Null: turned off. */
  creditCategory?: string | null;
  /** Tags for rows from this vendor; each may be limited to some months (1-12). */
  tags?: TagRule[];
}

export interface TagRule {
  tag: string;
  /** The tag applies only in these months; all months when absent. */
  months?: number[];
}

/** Exactly one of `counterparty` (a prefix) and `text` (a substring of the purpose or booking text). */
export interface CreditRule {
  counterparty?: string;
  text?: string;
  /** Null: turned off. */
  category: string | null;
}

export interface AliasTable {
  vendors: VendorAlias[];
  credits: CreditRule[];
  /** Category for a credit no alias or rule claims, so no credit is left blank. Null: turned off, so it is. */
  creditDefault: string | null;
  /** The turned-off Category behind a null creditDefault, so fill-categories never takes it from the sheet's history. */
  creditDefaultTurnedOff?: string;
  /** The allowed tags. Missing or empty turns tagging off everywhere. */
  tags?: string[];
}

export interface CreditSubject {
  counterparty: string;
  purpose: string | null;
  /** The bank's booking text. */
  identityText: string;
}

export function normaliseName(s: string): string {
  return s.replace(/\s+/g, " ").trim().toLowerCase();
}

/** Checks the shapes and throws with the entry index. */
export function parseAliasTable(json: unknown): AliasTable {
  const root = asObject(json, "aliases");
  const vendorsRaw = asArray(root.vendors, "vendors");
  const creditsRaw = asArray(root.credits, "credits");

  const allowedTags = root.tags === undefined ? undefined : asArray(root.tags, "tags").map((t, i) => tagName(t, `tags[${i}]`));

  const seen = new Map<string, number>();
  const vendors = vendorsRaw.map((entry, i): VendorAlias => {
    const where = `vendors[${i}]`;
    const o = asObject(entry, where);
    noUnknownKeys(o, ["match", "vendor", "category", "creditCategory", "tags"], where);
    const alias: VendorAlias = { match: text(o.match, `${where}.match`), vendor: text(o.vendor, `${where}.vendor`) };
    if (o.category !== undefined) alias.category = text(o.category, `${where}.category`);
    if (o.creditCategory !== undefined) alias.creditCategory = text(o.creditCategory, `${where}.creditCategory`);
    if (o.tags !== undefined) alias.tags = asArray(o.tags, `${where}.tags`).map((r, t) => tagRule(r, `${where}.tags[${t}]`, allowedTags));

    const key = normaliseName(alias.match);
    const first = seen.get(key);
    if (first !== undefined) throw new Error(`${where}: "match" repeats vendors[${first}]`);
    seen.set(key, i);
    return alias;
  });

  const credits = creditsRaw.map((entry, i): CreditRule => {
    const where = `credits[${i}]`;
    const o = asObject(entry, where);
    noUnknownKeys(o, ["counterparty", "text", "category"], where);
    if ((o.counterparty === undefined) === (o.text === undefined)) {
      throw new Error(`${where}: give exactly one of "counterparty" and "text"`);
    }
    const rule: CreditRule = { category: text(o.category, `${where}.category`) };
    if (o.counterparty !== undefined) rule.counterparty = text(o.counterparty, `${where}.counterparty`);
    else rule.text = text(o.text, `${where}.text`);
    return rule;
  });

  const table: AliasTable = { vendors, credits, creditDefault: text(root.creditDefault, "creditDefault") };
  if (allowedTags !== undefined) table.tags = allowedTags;
  return table;
}

/** The tags the vendor's rules give for a booking in `month` (1-12), once each, in rule order. */
export function tagsFor(alias: VendorAlias | null, month: number): string[] {
  const tags = (alias?.tags ?? []).filter((r) => r.months === undefined || r.months.includes(month)).map((r) => r.tag);
  return [...new Set(tags)];
}

function tagName(v: unknown, where: string): string {
  const name = text(v, where);
  if (name.includes(",")) throw new Error(`${where}: a tag cannot contain a comma (tags are joined with commas in one cell)`);
  return name;
}

function tagRule(entry: unknown, where: string, allowed: readonly string[] | undefined): TagRule {
  const o = asObject(entry, where);
  noUnknownKeys(o, ["tag", "months"], where);
  const tag = text(o.tag, `${where}.tag`);
  if (!allowed?.includes(tag)) throw new Error(`${where}.tag: "${tag}" is not in "tags"`);
  const rule: TagRule = { tag };
  if (o.months !== undefined) {
    const months = asArray(o.months, `${where}.months`);
    if (months.length === 0 || !months.every((m) => Number.isInteger(m) && (m as number) >= 1 && (m as number) <= 12)) {
      throw new Error(`${where}.months: expected a non-empty list of months 1-12`);
    }
    rule.months = months as number[];
  }
  return rule;
}

/** The first alias whose `match` is a prefix of the counterparty, or null. */
export function resolveAlias(table: AliasTable, counterparty: string): VendorAlias | null {
  const name = normaliseName(counterparty);
  return table.vendors.find((v) => name.startsWith(normaliseName(v.match))) ?? null;
}

/**
 * The Category for a credit, and what decided it: the alias's creditCategory, else the first
 * matching credit rule, else creditDefault. "" when what decided it names a turned-off Category.
 */
export function creditCategory(
  table: AliasTable,
  alias: VendorAlias | null,
  subject: CreditSubject,
): { category: string; rule: string } {
  const turnedOff = (rule: string) => ({ category: "", rule: `${rule}, turned off` });
  if (alias?.creditCategory) return { category: alias.creditCategory, rule: "alias credit category" };
  if (alias?.creditCategory === null) return turnedOff("alias credit category");

  const name = normaliseName(subject.counterparty);
  const haystack = normaliseName(`${subject.purpose ?? ""} ${subject.identityText}`);
  for (const rule of table.credits) {
    const key = rule.counterparty ?? rule.text!;
    const hit = rule.counterparty !== undefined ? name.startsWith(normaliseName(key)) : haystack.includes(normaliseName(key));
    if (!hit) continue;
    return rule.category === null ? turnedOff(`credit rule: ${key}`) : { category: rule.category, rule: `credit rule: ${key}` };
  }
  if (table.creditDefault === null) return turnedOff("default");
  return { category: table.creditDefault, rule: `default ${table.creditDefault}` };
}

/** Every Category the table can write, once. */
export function allCategories(table: AliasTable): string[] {
  const categories = [
    ...table.vendors.flatMap((v) => [v.category, v.creditCategory]),
    ...table.credits.map((c) => c.category),
    table.creditDefault,
  ];
  return [...new Set(categories.filter((c) => c != null))];
}

function asObject(v: unknown, where: string): Record<string, unknown> {
  if (typeof v !== "object" || v === null || Array.isArray(v)) throw new Error(`${where}: expected an object`);
  return v as Record<string, unknown>;
}

function asArray(v: unknown, where: string): unknown[] {
  if (!Array.isArray(v)) throw new Error(`${where}: expected an array`);
  return v;
}

function text(v: unknown, where: string): string {
  if (typeof v !== "string" || v.trim() === "") throw new Error(`${where}: expected a non-empty string`);
  return v;
}

function noUnknownKeys(o: Record<string, unknown>, allowed: readonly string[], where: string): void {
  const unknown = Object.keys(o).find((k) => !allowed.includes(k));
  if (unknown) throw new Error(`${where}: unknown key "${unknown}"`);
}

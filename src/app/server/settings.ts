// The Settings page's data: every setting in SETTINGS' order, worded from the values a Settings read found. Pure. Money
// and days are in the program's format. The blank form's ID goes out only in its link's address, the ID in a Google link
// typed into any other row is masked, and so is a bank identifier wherever it was typed.

import type { SettingsView, SettingValue } from "../api";
import { scrubBankIds } from "../../shared/bank-ids";
import type { Program } from "../../shared/program";
import { formatMoneyIn, type MoneyFormat } from "../../shared/program-format";
import { SETTINGS, type SettingKind, type SettingSpec, type SettingValues } from "../../shared/settings";
import { plural } from "./month-words";
import { settingNamesIn } from "./problems";

/** 1234.56, the number a Money format is written with. */
const MONEY_EXAMPLE_CENTS = 123456;

/** A setting's value in words, by its kind; `money` is the Money format of the same read. */
const WORDS: {
  [K in SettingKind]?: (value: never, money: MoneyFormat) => string;
} = {
  "money format": (format: MoneyFormat) => formatMoneyIn(format, MONEY_EXAMPLE_CENTS),
  "date format": (format: string) => format,
  money: (cents: number, format) => formatMoneyIn(format, cents),
  days: (days: number) => plural(days, "day"),
  cards: (lastFours: string[]) => lastFours.join(", "),
};
/** The kinds that name something in Google by its ID, and the address each opens at. */
const LINKS: { [K in SettingKind]?: (id: string) => string } = {
  "drive file": (id) => `https://drive.google.com/file/d/${id}/view`,
};

/** A word as long as a Google ID. */
const ID_SHAPE = /[\w-]{20,}/g;

/** A Google Docs or Drive link from its host on, also one without https:// or inside another address. */
const GOOGLE_LINK = /(?:docs|drive)\.google\.com[^\s"]*/gi;
/** The ID in one: what stands where a link has its ID, and any other word too long to be Google's own. */
const LINK_ID = /(?<=\/(?:d|folders)\/|[?&]id=)[\w-]+|[\w-]{15,}/gi;

/**
 * The settings and what to fix, from what a read found. `toFix` holds that read's sentences. A setting one of them
 * names, or that has no value for another reason, says that it needs fixing.
 */
export function settingsShown(
  read: { values: Partial<SettingValues>; toFix: readonly string[] },
  program: Pick<Program, "myDriveFolderName">,
): Pick<SettingsView, "settings" | "toFix"> {
  const wrong = new Set(settingNamesIn(read.toFix));
  return {
    settings: SETTINGS.map((setting) => ({
      name: setting.name,
      value: wrong.has(setting.name) ? { kind: "needs-fixing" } : shown(setting, read.values, program),
    })),
    toFix: read.toFix.map(withoutIds),
  };
}

function shown(
  { key, kind }: SettingSpec,
  values: Partial<SettingValues>,
  program: Pick<Program, "myDriveFolderName">,
): SettingValue {
  const value = values[key];
  // The tab leaves it blank in My Drive mode, since config.json names the folder in its place.
  if (key === "sharedDrive" && !value && program.myDriveFolderName !== undefined)
    return words(`${program.myDriveFolderName} (a My Drive folder)`);
  if (value === undefined) return { kind: "needs-fixing" };
  if (value === null || (Array.isArray(value) && value.length === 0)) return { kind: "not-set" };
  const link = LINKS[kind];
  if (link) return isBankId(value as string) ? words("…") : { kind: "link", url: link(value as string) };
  const figure = WORDS[kind];
  if (figure) return { kind: "text", text: masked(figure(value as never, values.moneyFormat!)), figure: true };
  return words(Array.isArray(value) ? value.join(", ") : String(value));
}

function words(text: string): SettingValue {
  return { kind: "text", text: masked(text), figure: false };
}

/** An ID that is a bank identifier from end to end was typed by a person: it names no file, so it gets no address. */
function isBankId(id: string): boolean {
  return scrubBankIds(id.toUpperCase()) === "…";
}

/** Text without bank identifiers, and without the ID in a Google link: a link can be pasted into any row. */
function masked(text: string): string {
  return scrubBankIds(text.replace(GOOGLE_LINK, (link) => link.replace(LINK_ID, "…")));
}

/**
 * A sentence that says what to fix quotes the value typed. Where the setting names a file, that can be a link to another
 * site or an ID by itself, so there every word as long as an ID goes.
 */
function withoutIds(sentence: string): string {
  const [name] = settingNamesIn([sentence]);
  const kind = SETTINGS.find((s) => s.name === name)?.kind;
  return masked(kind !== undefined && LINKS[kind] ? sentence.replace(ID_SHAPE, "…") : sentence);
}

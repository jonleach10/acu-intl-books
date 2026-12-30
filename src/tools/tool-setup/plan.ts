// What the set-up step writes in the Settings tab. Pure: the tab's cells in, the writes and the tab as it will
// be out. It adds a row for each setting the tab lacks, with its Value when the setting starts with one, and, with
// values from config.json, fills a blank Value. It never writes over a filled cell (invariant 4).

import { type CellInfo, type CellWrite, EMPTY_CELL, findHeader, isCellEmpty } from "../../shared/sheet-cells";
import { SETTINGS, SETTINGS_HEADERS, SETTINGS_TAB } from "../../shared/settings";

export interface SettingsPlan {
  writes: CellWrite[];
  /** The tab's cells once the writes are made. */
  after: CellInfo[][];
  /** The settings given a row, by name. */
  rowsAdded: string[];
  /** The settings whose blank Value was filled from config.json, by name. */
  valuesFilled: string[];
  /** The settings whose blank Value was filled from the alias file, by name. */
  filledFromRules: string[];
  /** Each 0-based row the writes touch, and why, for the log: the header's, then one per setting. */
  rows: { row: number; why: SettingsWhy }[];
}

export type SettingsWhy =
  "A tab the tool needs" | "A setting the tool needs" | "Filled from config.json" | "Filled from the alias file";

const normalise = (s: string): string => s.trim().replace(/\s+/g, " ").toLowerCase();
const textCell = (text: string): CellInfo => ({ ...EMPTY_CELL, text });

/**
 * `cells`: the Settings tab as readCells returns it, or [] for a tab not made yet. `fromConfig`: each setting's
 * value by name (settingValuesFrom), or null to leave every Value as it is. `fromRules`: the values the rules import
 * brings, for settings config.json has none for.
 */
export function planSettings(
  cells: readonly (readonly CellInfo[])[],
  fromConfig: Readonly<Record<string, string>> | null,
  fromRules: Readonly<Record<string, string>> = {},
): SettingsPlan {
  const after = cells.map((r) => [...r]);
  const writes: CellWrite[] = [];
  const rows: SettingsPlan["rows"] = [];
  const put = (row: number, col: number, text: string): void => {
    writes.push({ row, col, value: { kind: "text", text } });
    while (after.length <= row) after.push([]);
    const line = after[row]!;
    while (line.length <= col) line.push(EMPTY_CELL);
    line[col] = textCell(text);
  };

  let columns: { setting: number; value: number; what: number | null };
  // A tab not made yet, or made but left empty by a run that stopped (Sheets may read it as [] or [[]]).
  if (after.every((r) => r.every((c) => isCellEmpty(c)))) {
    SETTINGS_HEADERS.forEach((h, c) => put(0, c, h));
    rows.push({ row: 0, why: "A tab the tool needs" });
    columns = { setting: 0, value: 1, what: 2 };
  } else {
    const text = after.map((r) => r.map((c) => c.text));
    let header;
    try {
      header = findHeader(text, ["Setting", "Value"]);
    } catch {
      throw new Error(
        `The ${SETTINGS_TAB} tab has no header row with Setting and Value in its first 10 rows. Fix it by hand, then run again.`,
      );
    }
    const what = text[header.rowIndex]!.findIndex((t) => normalise(t) === normalise("What it is"));
    columns = { setting: header.columns.Setting!, value: header.columns.Value!, what: what === -1 ? null : what };
  }

  const rowOf = new Map<string, number>();
  after.forEach((r, i) => {
    const name = normalise(r[columns.setting]?.text ?? "");
    if (name !== "" && !rowOf.has(name)) rowOf.set(name, i);
  });

  const rowsAdded: string[] = [];
  const valuesFilled: string[] = [];
  const filledFromRules: string[] = [];
  for (const setting of SETTINGS) {
    const configured = fromConfig?.[setting.name] ?? "";
    const value = configured || (fromRules[setting.name] ?? "");
    const filled = configured !== "" ? valuesFilled : filledFromRules;
    const row = rowOf.get(normalise(setting.name));
    if (row === undefined) {
      const at = after.length;
      put(at, columns.setting, setting.name);
      if (columns.what !== null) put(at, columns.what, setting.what);
      if (value !== "") {
        put(at, columns.value, value);
        filled.push(setting.name);
      } else if (setting.startsAs !== undefined) put(at, columns.value, setting.startsAs);
      rowsAdded.push(setting.name);
      rows.push({ row: at, why: "A setting the tool needs" });
    } else if (value !== "" && isCellEmpty(after[row]![columns.value])) {
      put(row, columns.value, value);
      filled.push(setting.name);
      rows.push({ row, why: configured !== "" ? "Filled from config.json" : "Filled from the alias file" });
    }
  }
  return { writes, after, rowsAdded, valuesFilled, filledFromRules, rows };
}

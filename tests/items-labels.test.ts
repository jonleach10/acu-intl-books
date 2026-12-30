// The labels an item can be given, from the Item labels setting: a setting like the others, which must hold one.

import { describe, expect, it } from "vitest";
import { cell } from "../src/sandbox/fakes/sheets";
import { FIRST_ITEM_LABELS, ITEM_LABELS_SETTING, labelsIn } from "../src/shared/items/labels";
import { readSettings, SETTINGS } from "../src/shared/settings";
import { accountShape } from "./guard-plants";

/** What reading a Settings tab with this Item labels row gives for it; no row when `value` is absent. */
function read(value?: string, name = "Item labels") {
  const rows = [["Setting", "Value", "What it is"], ...(value === undefined ? [] : [[name, value, ""]])];
  const { values, problems } = readSettings(rows.map((r) => r.map((t) => cell(t))));
  return {
    labels: values.itemLabels,
    problems: problems.filter((p) => p.setting === ITEM_LABELS_SETTING).map((p) => p.message),
  };
}

describe("the item labels in Settings", () => {
  it("come in the setting's order, each once, with spaces and blanks dropped", () => {
    expect(read(" Ask Someone ,, Waiting for the Vendor,Ask Someone")).toEqual({
      labels: ["Ask Someone", "Waiting for the Vendor"],
      problems: [],
    });
  });

  it("are found whatever the name's case and spaces, as every setting is", () => {
    expect(read("Ask Someone", " item  LABELS ").labels).toEqual(["Ask Someone"]);
  });

  it("must be there: no row, a blank Value and commas alone are each an error", () => {
    expect(read()).toEqual({ labels: undefined, problems: ["Item labels has no row: Add it with its Value."] });
    expect(read(" ")).toEqual({ labels: undefined, problems: ["Row 2, Item labels: Fill in its Value."] });
    expect(read(" , ,")).toEqual({
      labels: undefined,
      problems: ["Row 2, Item labels: It has no label between its commas."],
    });
  });

  it("hold no bank identifier", () => {
    expect(read(`Ask ${accountShape()}, Later`).labels).toEqual(["Ask …", "Later"]);
  });

  it("start with the two agreed, which read back as they are", () => {
    expect(SETTINGS.find((s) => s.name === ITEM_LABELS_SETTING)).toMatchObject({
      required: true,
      startsAs: FIRST_ITEM_LABELS,
    });
    expect(labelsIn(FIRST_ITEM_LABELS)).toEqual(["Ask Someone", "Waiting for the Vendor"]);
  });
});

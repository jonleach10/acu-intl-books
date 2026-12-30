// The labels an item can be given: the Item labels setting's name, and its Value read. Pure. `readSettings` reads the
// setting with the others, and refuses it when it is blank or holds no label.

import { scrubBankIds } from "../bank-ids";

/** The setting's name, as column A of the Settings tab has it. */
export const ITEM_LABELS_SETTING = "Item labels";

/** The Value the set-up step gives the setting's row when it adds it. */
export const FIRST_ITEM_LABELS = "Ask Someone, Waiting for the Vendor";

/**
 * The labels in the setting's Value, separated there by commas: in its order, each once. A label is a person's text that
 * items store and screens show, so no bank identifier typed in it goes further than this.
 */
export function labelsIn(value: string): string[] {
  const labels = scrubBankIds(value).split(",");
  return [...new Set(labels.map((label) => label.trim()).filter((label) => label !== ""))];
}

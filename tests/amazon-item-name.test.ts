// What a proposal stores of an item's name: no card, no card's last digits and no IBAN in any common writing, and an
// ordinary product's name as it is. Made-up values, put together here so no file holds one whole (as in guard-plants.ts).

import { describe, expect, it } from "vitest";
import { scrubBankIds } from "../src/shared/bank-ids";
import { itemName } from "../src/tools/amazon-receipts/item-name";
import { cpuTime } from "./helpers/cpu-time";
import { forAll, type Gen } from "./helpers/property";

const CARD = ["4000", "1234", "5678", "9010"];
const LAST = CARD[3]!;
const IBAN = ["DE00", "1234", "5678", "1234", "5678", "90"];

const GAPS = [" ", "  ", "-", ".", "/", "–", "—", " - ", " – ", " / ", "\u00a0", "_"];

describe("what is taken out of an item's name", () => {
  const whole: [string, string][] = [
    ...GAPS.map((gap): [string, string] => [`a card parted by ${JSON.stringify(gap)}`, CARD.join(gap)]),
    ...GAPS.map((gap): [string, string] => [`an IBAN parted by ${JSON.stringify(gap)}`, IBAN.join(gap)]),
    ...GAPS.map((gap): [string, string] => [
      `one in small letters, by ${JSON.stringify(gap)}`,
      IBAN.join(gap).toLowerCase(),
    ]),
    ["a card in one piece", CARD.join("")],
    ["a card in groups of 4, 6 and 5", ["3700", "123456", "78901"].join(" ")],
    ["a card in groups of 4, 6 and 5, by dashes", ["3700", "123456", "78901"].join("-")],
    ["a card in groups of 4, 6 and 4", ["3600", "123456", "7890"].join(" ")],
    ["a card of 19 digits", [...CARD, "123"].join("-")],
    ["an IBAN in one piece", IBAN.join("")],
    ["one in one piece in small letters", IBAN.join("").toLowerCase()],
    ["an IBAN in groups of three", ["DE00", "123", "456", "781", "234", "567", "890"].join(" ")],
    ["an IBAN with letters for its bank", ["GB00", "DEMO", "1234", "5612", "3456", "78"].join(".")],
  ];
  it.each(whole)("%s", (_what, value) => {
    const name = itemName(`Kabel ${value} schwarz`, Infinity);
    expect(name).toMatch(/^Kabel .*… schwarz$/);
    expect(name).not.toMatch(/\d{2}|DEMO/);
  });

  it.each([
    `Visa *${LAST}`,
    `Visa * ${LAST}`,
    `Visa **${LAST}`,
    `Visa ****${LAST}`,
    `Visa **** **** **** ${LAST}`,
    `Visa ...${LAST}`,
    `Visa ... ${LAST}`,
    `Visa …${LAST}`,
    `Visa … ${LAST}`,
    `Visa •••• ${LAST}`,
    `Visa ••${LAST}`,
    `XXXX-XXXX-XXXX-${LAST}`,
    `Visa xx${LAST}`,
    `Visa xxxx ${LAST}`,
    `Visa XXXX${LAST}`,
    `Visa ####${LAST}`,
    `Visa #### ${LAST}`,
    `Visa, Endziffern ${LAST}`,
    `Visa, Endziffern: ${LAST}`,
    `Visa, Endziffer: ${LAST}`,
    `Visa ending in ${LAST}`,
    `Visa ending in: ${LAST}`,
    `Visa Ending with ${LAST}`,
    `Visa ends in ${LAST}`,
    `Visa, endet auf ${LAST}`,
    `Visa endend auf ${LAST}`,
    `Visa endend mit ${LAST}`,
    `Visa mit Endung ${LAST}`,
    `Visa mit der Endung: ${LAST}`,
    `Visa, letzte 4 Ziffern ${LAST}`,
    `Visa, letzte vier Ziffern: ${LAST}`,
    `Visa last 4 digits ${LAST}`,
    `Visa last four: ${LAST}`,
    `Visa ending in *${LAST}`,
  ])("a card's last digits in %j", (written) => {
    expect(itemName(written, Infinity)).not.toMatch(/\d{2}/);
    expect(itemName(written, Infinity)).toMatch(/…$/);
  });
});

describe("what stays", () => {
  it.each([
    "Kabel 2000 mm",
    "Kabel • 2000 mm • schwarz",
    "Kabel ... 2000 mm lang",
    "Lampe 1920x1080",
    "Monitor 1920*1080",
    "Monitor 1920×1080, 2560×1440",
    "Netzteil 100...2400 W",
    "Lampe 1000…2000 K",
    "Lampe 12 V * 2000 mAh",
    "Shirt XXXXL 42",
    "Maxx 2000",
    "Speicher QZ123C45FB6K7",
    "SSD QZ-V1S2T3BW 1000 GB",
    "Regal 1000 × 2000 × 3000 mm",
    "Schrank QP20 100 x 200 x 300 cm",
    "Toner für 1110/1120/1130",
    "Toner QT24 2100/2200",
    "Rohr DN50 2000-1000 mm",
    "Kalender 2026/2027",
    "BIC Beispiel Feuerzeug",
    "Swift Beispiel CD",
    "LED E27 2700 K 806 lm",
    "AB12 Kabelbinder 1000 Stück, 2000 mm",
    // An IBAN's shape in words, with too few digits for one.
    ["QT60", "male", "plug", "2000", "mm"].join(" "),
    "Die letzten 4 Tage",
    "Endstück 2000 mm",
  ])("%s", (name) => {
    expect(itemName(name, Infinity)).toBe(name);
  });
});

describe("a name's length", () => {
  it("is cut to the most it may have, with a mark, and trimmed", () => {
    expect(itemName("  Kabel schwarz ", Infinity)).toBe("Kabel schwarz");
    expect(itemName("Kabel schwarz", 13)).toBe("Kabel schwarz");
    expect(itemName("Kabel schwarz", 7)).toBe("Kabel…");
  });

  it.each([
    ["numbers after stars", `*${LAST}`.repeat(20_000)],
    ["stars", "*".repeat(100_000)],
    ["letters x", "x".repeat(100_000)],
    ["words", "Kabel ".repeat(20_000)],
  ])("is at most a few hundred characters, and read at once: %s", (_what, name) => {
    const { result: stored, ms } = cpuTime(() => itemName(name, Infinity));
    expect(ms).toBeLessThan(500);
    expect(stored.length).toBeLessThanOrEqual(500);
    expect(stored).toMatch(/…$/);
  });

  it("keeps no part of a card that the cut of a very long name goes through", () => {
    const card = CARD.join(" ");
    for (let before = 480; before <= 500; before++) {
      const name = `${"Kabel ".repeat(100).slice(0, before - 1)} ${card} ${"Kabel ".repeat(100)}`;
      expect(itemName(name, Infinity)).not.toMatch(/\d/);
    }
  });

  it("leaves nothing for the item store to take out, and finds nothing more in its own result, on drawn names", () => {
    const bits = [
      "Kabel ",
      ...CARD,
      ...IBAN,
      "BIC ",
      "ABCDEFGH",
      "Konto ",
      "•",
      "*",
      "x",
      "…",
      ".",
      "-",
      " ",
      "/",
      "ending in ",
    ];
    const draw = (g: Gen) => ({
      name: g.array(0, 40, (h) => h.pick(bits)).join(""),
      length: g.pick([Infinity, 60, 41]),
    });
    forAll({ seed: 5136, runs: 3000 }, draw, ({ name, length }) => {
      const stored = itemName(name, length);
      expect(scrubBankIds(stored)).toBe(stored);
      expect(itemName(stored, length)).toBe(stored);
      expect(stored.length).toBeLessThanOrEqual(length);
    });
  });
});

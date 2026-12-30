import { describe, expect, it } from "vitest";
import { formatMoney } from "../src/shared/money";
import {
  checkReason,
  differenceNote,
  type ReasonAsk,
  reasonAsk,
  reasonValue,
  REASON_MAX,
  WORDS_MAX,
} from "../src/shared/no-row/reason";
import { parseMoneyFormat } from "../src/shared/program-format";

// Synthetic data only. The IBAN is a made-up DE00 one.
const DEFAULT = { moneyFormat: parseMoneyFormat("€1,234.56")! };
const GERMAN = { moneyFormat: parseMoneyFormat("1.234,56 €")! };
const FAKE_IBAN = "DE00123456781234567890";

const MORE: ReasonAsk = reasonAsk(1200, 1400);
const LESS: ReasonAsk = reasonAsk(1400, 1200);

describe("reasonAsk", () => {
  it("doesn't ask when the amounts are equal", () => {
    expect(reasonAsk(1200, 1200)).toEqual({ ask: false });
  });

  it("asks when the amounts differ, offering Tip only when the bank line is more", () => {
    expect(MORE).toEqual({ ask: true, tipOffered: true, differenceCents: 200 });
    expect(LESS).toEqual({ ask: true, tipOffered: false, differenceCents: -200 });
  });
});

describe("checkReason", () => {
  it("needs no reason when the amounts are equal, and keeps none", () => {
    expect(checkReason({ ask: false }, {})).toEqual({ ok: true, reason: null, words: null });
    expect(checkReason({ ask: false }, { reason: { kind: "tip" }, words: "anything" })).toEqual({
      ok: true,
      reason: null,
      words: null,
    });
  });

  it("needs a reason when the amounts differ", () => {
    expect(checkReason(MORE, {})).toMatchObject({ ok: false, field: "reason" });
    expect(checkReason(MORE, { reason: null })).toMatchObject({ ok: false, field: "reason" });
  });

  it("takes Tip when the bank line is more, and refuses it when it is less", () => {
    expect(checkReason(MORE, { reason: { kind: "tip" } })).toEqual({ ok: true, reason: { kind: "tip" }, words: null });
    expect(checkReason(LESS, { reason: { kind: "tip" } })).toMatchObject({ ok: false, field: "reason" });
  });

  it("needs Other's text, at most 80 characters", () => {
    expect(checkReason(LESS, { reason: { kind: "other", text: "  " } })).toMatchObject({ ok: false, field: "reason" });
    expect(REASON_MAX).toBe(80);
    const eighty = "a".repeat(80);
    expect(checkReason(LESS, { reason: { kind: "other", text: eighty } })).toEqual({
      ok: true,
      reason: { kind: "other", text: eighty },
      words: null,
    });
    expect(checkReason(LESS, { reason: { kind: "other", text: "a".repeat(81) } })).toMatchObject({
      ok: false,
      field: "reason",
    });
  });

  it("trims Other's text", () => {
    expect(checkReason(LESS, { reason: { kind: "other", text: "  part refund  " } })).toMatchObject({
      ok: true,
      reason: { kind: "other", text: "part refund" },
    });
  });

  it("takes the admin's words, at most 80 characters, blank as none", () => {
    expect(WORDS_MAX).toBe(80);
    const eighty = "b".repeat(80);
    expect(checkReason(MORE, { reason: { kind: "tip" }, words: eighty })).toMatchObject({ ok: true, words: eighty });
    expect(checkReason(MORE, { reason: { kind: "tip" }, words: "b".repeat(81) })).toMatchObject({
      ok: false,
      field: "words",
    });
    expect(checkReason(MORE, { reason: { kind: "tip" }, words: "   " })).toMatchObject({ ok: true, words: null });
    expect(checkReason(MORE, { reason: { kind: "tip" }, words: null })).toMatchObject({ ok: true, words: null });
    expect(checkReason(MORE, { reason: { kind: "tip" }, words: "  for the team lunch " })).toMatchObject({
      ok: true,
      words: "for the team lunch",
    });
  });

  it("scrubs a bank identifier from Other's text and from the words", () => {
    const checked = checkReason(LESS, {
      reason: { kind: "other", text: `paid from ${FAKE_IBAN}` },
      words: `see ${FAKE_IBAN}`,
    });
    expect(checked.ok).toBe(true);
    expect(JSON.stringify(checked)).not.toContain(FAKE_IBAN);
    expect(checked).toMatchObject({ reason: { kind: "other", text: "paid from …" }, words: "see …" });
  });

  it("says why in words", () => {
    for (const refused of [
      checkReason(MORE, {}),
      checkReason(LESS, { reason: { kind: "tip" } }),
      checkReason(MORE, { reason: { kind: "tip" }, words: "b".repeat(81) }),
    ]) {
      expect(refused.ok).toBe(false);
      if (!refused.ok) expect(refused.why).toMatch(/^[A-Z].*\.$/);
    }
  });
});

describe("reasonValue", () => {
  it("is tip, or Other's scrubbed text", () => {
    expect(reasonValue({ kind: "tip" })).toBe("tip");
    expect(reasonValue({ kind: "other", text: " part refund " })).toBe("part refund");
    expect(reasonValue({ kind: "other", text: `from ${FAKE_IBAN}` })).toBe("from …");
  });
});

describe("differenceNote", () => {
  it("with no reason and the default format, is exactly the text runFile writes today", () => {
    expect(differenceNote(DEFAULT, 1200, 1400, null, null)).toBe(
      `Receipt ${formatMoney(1200)}; charge ${formatMoney(1400)}`,
    );
    expect(differenceNote(DEFAULT, 1200, 1400, null, null)).toBe("Receipt €12.00; charge €14.00");
  });

  it("adds the reason after a colon", () => {
    expect(differenceNote(DEFAULT, 1200, 1400, { kind: "tip" }, null)).toBe("Receipt €12.00; charge €14.00: tip");
    expect(differenceNote(DEFAULT, 1400, 1200, { kind: "other", text: "part refund" }, null)).toBe(
      "Receipt €14.00; charge €12.00: part refund",
    );
  });

  it("adds the admin's words after a semicolon", () => {
    expect(differenceNote(DEFAULT, 1200, 1400, { kind: "tip" }, "for the team lunch")).toBe(
      "Receipt €12.00; charge €14.00: tip; for the team lunch",
    );
  });

  it("writes amounts in the program's money format", () => {
    expect(differenceNote(GERMAN, 123456, 140000, { kind: "tip" }, null)).toBe(
      "Receipt 1.234,56 €; charge 1.400,00 €: tip",
    );
  });

  it("scrubs the words", () => {
    expect(differenceNote(DEFAULT, 1200, 1400, { kind: "tip" }, `see ${FAKE_IBAN}`)).toBe(
      "Receipt €12.00; charge €14.00: tip; see …",
    );
  });
});

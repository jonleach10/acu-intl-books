import { describe, expect, it } from "vitest";
import type { Ledger } from "../src/tools/import-bank-statement/ledger";
import { OLD_LEDGER_NOTE, placeLedger } from "../src/tools/import-bank-statement/ledger-place";

const START = { year: 2026, month: 10, day: 1 };

/** A ledger tab holding one line per fingerprint given; the same one twice is two identical rows. */
function ledger(...fingerprints: string[]): Ledger {
  return {
    exists: true,
    start: START,
    accountTail: "0000",
    rows: fingerprints.map((fingerprint) => ({
      fingerprint,
      bookingDate: { year: 2026, month: 10, day: 5 },
      amountCents: -300,
      tab: "(10) October 2026",
      vendor: "Example Shop",
      purchased: null,
    })),
  };
}

const NONE: Ledger = { exists: false, start: null, accountTail: null, rows: [] };

describe("placeLedger", () => {
  describe("with no tool spreadsheet", () => {
    it("reads and writes the finance sheet's, as today, whatever it holds", () => {
      for (const finance of [NONE, ledger(), ledger("aa", "bb")]) {
        for (const via of ["cli", "app"] as const) {
          expect(placeLedger({ tool: null, finance, via })).toEqual({
            kind: "place",
            where: "finance-sheet",
            note: null,
          });
        }
      }
    });
  });

  describe("with a tool spreadsheet", () => {
    it("takes the tool spreadsheet's when only it has one", () => {
      expect(placeLedger({ tool: ledger("aa"), finance: NONE, via: "cli" })).toEqual({
        kind: "place",
        where: "tool-spreadsheet",
        note: null,
      });
      expect(placeLedger({ tool: ledger(), finance: NONE, via: "app" })).toMatchObject({
        where: "tool-spreadsheet",
        note: null,
      });
    });

    it("takes the tool spreadsheet's, with a note, when every old line is also in the new", () => {
      expect(placeLedger({ tool: ledger("aa", "bb"), finance: ledger("aa", "bb"), via: "cli" })).toEqual({
        kind: "place",
        where: "tool-spreadsheet",
        note: OLD_LEDGER_NOTE,
      });
      expect(OLD_LEDGER_NOTE).toBe("The old import record is still in the finance sheet; support removes it by hand.");
    });

    it("notes the old one, and still goes on, when the new one is ahead of it", () => {
      for (const finance of [ledger(), ledger("aa"), ledger("bb", "aa")]) {
        expect(placeLedger({ tool: ledger("aa", "bb", "cc"), finance, via: "app" })).toEqual({
          kind: "place",
          where: "tool-spreadsheet",
          note: OLD_LEDGER_NOTE,
        });
      }
    });

    it("refuses when the old one holds a line the new one lacks, counting how many", () => {
      const place = placeLedger({ tool: ledger("aa"), finance: ledger("aa", "bb", "cc"), via: "cli" });
      expect(place).toEqual({
        kind: "refused",
        refusal: "import-records-disagree",
        message:
          "The finance sheet's import record holds 2 lines that the tool spreadsheet's lacks, so the two disagree and nothing was imported. Call support.",
      });
    });

    it("counts identical rows: an old ledger with one more copy of a line is ahead", () => {
      const place = placeLedger({ tool: ledger("aa", "bb"), finance: ledger("aa", "aa", "bb"), via: "app" });
      expect(place).toMatchObject({ kind: "refused", refusal: "import-records-disagree" });
      expect(place.kind === "refused" && place.message).toContain("holds 1 line that");
    });

    it("refuses while the old ledger hasn't been copied to the tool spreadsheet", () => {
      for (const via of ["cli", "app"] as const) {
        expect(placeLedger({ tool: NONE, finance: ledger("aa"), via })).toEqual({
          kind: "refused",
          refusal: "import-record-not-copied",
          message:
            "The import record is in the finance sheet, not yet in the tool spreadsheet, so nothing was imported. Support has to copy it first.",
        });
      }
      expect(placeLedger({ tool: NONE, finance: ledger(), via: "cli" })).toMatchObject({
        refusal: "import-record-not-copied",
      });
    });

    it("starts a new one in the tool spreadsheet from the command line when neither has one", () => {
      expect(placeLedger({ tool: NONE, finance: NONE, via: "cli" })).toEqual({
        kind: "place",
        where: "tool-spreadsheet",
        note: null,
      });
    });

    it("refuses in the app when neither has one", () => {
      expect(placeLedger({ tool: NONE, finance: NONE, via: "app" })).toEqual({
        kind: "refused",
        refusal: "import-record-not-set-up",
        message: "The import record isn't ready, so nothing was imported. Call support.",
      });
    });
  });

  it("keeps every message to plain ASCII and free of bank identifiers", () => {
    const places = [
      placeLedger({ tool: ledger("aa"), finance: ledger("aa", "bb"), via: "cli" }),
      placeLedger({ tool: NONE, finance: ledger("aa"), via: "cli" }),
      placeLedger({ tool: NONE, finance: NONE, via: "app" }),
      placeLedger({ tool: ledger("aa"), finance: ledger("aa"), via: "cli" }),
    ];
    const texts = places.map((p) => (p.kind === "refused" ? p.message : p.note!));
    for (const text of texts) {
      expect(text).toMatch(/^[\x20-\x7e]+$/);
      expect(text).not.toMatch(/\d{8}|DE\d{2}/);
    }
  });
});

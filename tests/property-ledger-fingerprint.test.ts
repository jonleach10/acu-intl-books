// Properties of the Import ledger's fingerprint (door 3: overlapping imports depend on it): the same row gives the
// same fingerprint, and a change to any one field it is made of gives another. Whitespace in the booking text and
// the fields it isn't made of change nothing. This pins the format; it doesn't change it. Synthetic accounts (DE00)
// and booking texts.

import { describe, expect, it } from "vitest";
import type { CalendarDate } from "../src/shared/dates";
import type { BankRow } from "../src/tools/import-bank-statement/bank-format";
import { fingerprint } from "../src/tools/import-bank-statement/ledger";
import { forAll, type Gen } from "./helpers/property";

const RUNS = 500;

interface Case {
  formatId: string;
  account: string;
  row: BankRow;
}

const WORDS = ["Kartenzahlung", "Lastschrift", "Muster Laden", "Beispiel GmbH", "Ref", "Nr.", "|", "€", "ü", "12,50"];

function digits(g: Gen, n: number): string {
  return Array.from({ length: n }, () => String(g.int(0, 9))).join("");
}

function bookingDate(g: Gen): CalendarDate {
  return { year: g.int(2020, 2030), month: g.int(1, 12), day: g.int(1, 28) };
}

function identityText(g: Gen): string {
  return g.array(1, 6, (h) => h.pick(WORDS)).join(g.pick([" ", "  ", " / "]));
}

function bankCase(g: Gen): Case {
  return {
    formatId: g.pick(["commerzbank", "demo", "other-bank"]),
    account: `DE00${digits(g, 18)}`,
    row: {
      line: g.int(2, 500),
      fileIndex: g.int(0, 498),
      bookingDate: bookingDate(g),
      amountCents: g.int(-500_000, 500_000) || 1,
      kind: g.pick(["card", "direct-debit", "transfer", "fee"] as BankRow["kind"][]),
      counterparty: g.pick(["Muster Laden", "Beispiel GmbH"]),
      bankCategory: g.pick([null, "Einkauf"]),
      purpose: g.pick([null, "Rechnung 1"]),
      sepaReference: g.pick([null, "REF-1"]),
      amazonOrderIds: [],
      foreign: null,
      foreignNotRead: false,
      exchange: null,
      cashFeeCents: g.pick([null, 200]),
      identityText: identityText(g),
      purchasedAt: g.pick([null, { date: { year: 2026, month: 1, day: 2 }, time: "10:00" }]),
    },
  };
}

const fp = ({ formatId, account, row }: Case): string => fingerprint(formatId, account, row);

/** A different value for one field the fingerprint is made of. */
function changeOne(g: Gen, c: Case): { field: string; changed: Case } {
  const row = (over: Partial<BankRow>): Case => ({ ...c, row: { ...c.row, ...over } });
  return g.pick([
    () => ({ field: "format", changed: { ...c, formatId: `${c.formatId}${g.pick(["2", "x", "|"])}` } }),
    () => {
      // Another account: one digit changed.
      const i = g.int(4, c.account.length - 1);
      const digit = String((Number(c.account[i]) + g.int(1, 9)) % 10);
      return {
        field: "account",
        changed: { ...c, account: `${c.account.slice(0, i)}${digit}${c.account.slice(i + 1)}` },
      };
    },
    () => {
      const d = c.row.bookingDate;
      const part = g.pick(["day", "month", "year"] as const);
      const bumped = { ...d, [part]: part === "year" ? d.year + g.int(1, 5) : (d[part] % 12) + 1 };
      return { field: `date ${part}`, changed: row({ bookingDate: bumped }) };
    },
    () => ({
      field: "amount",
      changed: row({ amountCents: c.row.amountCents + g.pick([1, -1, 100, -2 * c.row.amountCents]) }),
    }),
    () => {
      // A character that isn't whitespace, added, removed or replaced.
      const text = c.row.identityText;
      const at = g.int(0, text.length - 1);
      const changed = g.pick([
        () => `${text.slice(0, at)}${g.pick(["a", "1", ".", "|"])}${text.slice(at)}`,
        () => (text.replace(/\s+/g, "").length > 1 ? text.replace(/\S/, "") : `${text}x`),
        () => `${text.slice(0, at)}${text[at] === "Z" ? "Y" : "Z"}${text.slice(at + 1)}`,
      ])();
      return { field: "booking text", changed: row({ identityText: changed }) };
    },
  ])();
}

describe("the ledger fingerprint", () => {
  it("is the same SHA-256 hex digest for the same row, from a copy of it too", () => {
    forAll({ seed: 301, runs: RUNS }, bankCase, (c) => {
      const copy: Case = structuredClone(c);
      expect(fp(c)).toMatch(/^[0-9a-f]{64}$/);
      expect(fp(copy)).toBe(fp(c));
    });
  });

  it("changes when any one field it is made of changes", () => {
    forAll(
      { seed: 302, runs: RUNS },
      (g) => {
        const c = bankCase(g);
        return { c, ...changeOne(g, c) };
      },
      ({ c, field, changed }) => {
        expect([field, fp(changed)]).not.toEqual([field, fp(c)]);
      },
    );
  });

  it("stays the same when only the booking text's whitespace changes", () => {
    forAll(
      { seed: 303, runs: RUNS },
      (g) => {
        const c = bankCase(g);
        const spaced = c.row.identityText
          .split("")
          .map((ch) => (g.bool(0.2) ? `${ch}${g.pick([" ", "  ", "\t", "\n", " "])}` : ch))
          .join("");
        return { c, spaced: `${g.pick(["", " "])}${spaced.replace(/ +/g, (s) => (g.bool() ? "" : s))}` };
      },
      ({ c, spaced }) => {
        expect(fp({ ...c, row: { ...c.row, identityText: spaced } })).toBe(fp(c));
      },
    );
  });

  it("stays the same when a field it isn't made of changes", () => {
    forAll(
      { seed: 304, runs: RUNS },
      (g) => ({ c: bankCase(g), other: bankCase(g) }),
      ({ c, other }) => {
        const { bookingDate, amountCents, identityText } = c.row;
        const moved: Case = { ...c, row: { ...other.row, bookingDate, amountCents, identityText } };
        expect(fp(moved)).toBe(fp(c));
      },
    );
  });
});

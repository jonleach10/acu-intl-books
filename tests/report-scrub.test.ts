// The shared report writer scrubs bank identifiers itself (#187, ADR 0002): whatever a tool puts in a report, the
// text written has none, and the IDs a report needs whole stay whole. Synthetic values only: DE00 IBANs.

import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { scrubReportText } from "../src/shared/bank-ids";
import { MarkdownReport } from "../src/shared/report";

const IBAN = "DE00123456781234567890";
const IBAN_GROUPED = "DE00 1234 5678 1234 5678 90";
const CREDITOR_ID = "DE00ZZZ00000123456";
const MANDATE = "MREF-0000-4711";
const DIGITS = "987654321098";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("MarkdownReport scrubs bank identifiers without the tool asking", () => {
  const planted = [IBAN, IBAN_GROUPED, CREDITOR_ID, MANDATE, DIGITS];
  const report = () =>
    new MarkdownReport()
      .heading(1, `Import of ${IBAN}_EUR.csv`)
      .paragraph(`Paid to ${IBAN_GROUPED}, Gläubiger-ID ${CREDITOR_ID}, Mandatsreferenz: ${MANDATE}.`)
      .bullets([`Kontoauszug_${DIGITS}_Oktober2026.pdf`, `Ref ${DIGITS}`])
      .table(["Row", "Text"], [[2, `Lastschrift ${CREDITOR_ID} Mandatsreferenz ${MANDATE}`]]);

  it("leaves none in toString, in a heading, a paragraph, a bullet or a table cell", () => {
    const text = report().toString();
    for (const value of planted) expect(text).not.toContain(value);
    expect(text).toContain("# Import of …_EUR.csv");
    expect(text).toContain("Gläubiger-ID …, Mandatsreferenz: …");
    expect(text).toContain("- Kontoauszug_…_Oktober2026.pdf");
  });

  it("writes the scrubbed text to the file", () => {
    const dir = mkdtempSync(join(tmpdir(), "report-scrub-"));
    dirs.push(dir);
    const written = readFileSync(report().write(dir, "r.md"), "utf8");
    for (const value of planted) expect(written).not.toContain(value);
    expect(written).toBe(report().toString());
  });
});

describe("scrubReportText", () => {
  it("keeps a Drive file ID whole, and the link that holds it, digits and all", () => {
    const id = "1aB23456789012cDeFgHiJkLmNoPqRsTu";
    const link = `https://drive.google.com/file/d/${id}/view`;
    expect(scrubReportText(`Filed: ${link}`)).toBe(`Filed: ${link}`);
    expect(scrubReportText(`[chip](https://docs.google.com/spreadsheets/d/${id}/edit)`)).toBe(
      `[chip](https://docs.google.com/spreadsheets/d/${id}/edit)`,
    );
    const shortRuns = "1aB2c3D4e5F6g7H8i9J0kLmNoPqRsTuVw";
    expect(scrubReportText(`| ${shortRuns} | 2 |`)).toBe(`| ${shortRuns} | 2 |`);
  });

  it("takes a long digit run from a word shaped like a Drive ID even with letters on both sides of it", () => {
    expect(scrubReportText(`Kontoauszug${DIGITS}Oktober2026.pdf`)).toBe("Kontoauszug…Oktober2026.pdf");
    // A broken link is better than a leak: a Drive ID standing alone with such a run loses it too.
    expect(scrubReportText("| 1aB23456789012cDeFgHiJkLmNoPqRsTu | 2 |")).toBe("| 1aB…cDeFgHiJkLmNoPqRsTu | 2 |");
  });

  it("takes an IBAN in lower or mixed case standing as its own word, before any ID is kept", () => {
    const lower = IBAN.toLowerCase();
    const text = new MarkdownReport()
      .bullets([
        `Imported ${lower}.csv`,
        `Paid to ${lower} today`,
        `Imported ${lower}_eur.csv`,
        `From De${IBAN.slice(2)}`,
      ])
      .toString();
    expect(text).not.toContain("123456781234567890");
    expect(text).toBe("- Imported ….csv\n- Paid to … today\n- Imported …_eur.csv\n- From …\n");
  });

  it("keeps a checksum that starts like an IBAN but holds no account number", () => {
    const sum = `${IBAN.slice(0, 4).toLowerCase()}cdef34567890abcdef34567890ab`;
    expect(scrubReportText(`| ${sum} |`)).toBe(`| ${sum} |`);
  });

  it("keeps a Gmail message ID whole, and a checksum or a commit, which are hex as it is", () => {
    for (const id of [
      "18c1234567890abc",
      "d41d8cd98f00b204e9800998ecf8427e",
      "83cb25001234567890abcdef0123456789abcdef",
    ])
      expect(scrubReportText(`| ${id} | Receipts |`)).toBe(`| ${id} | Receipts |`);
  });

  it("keeps an Amazon order number, its link and an Amazon invoice number whole", () => {
    const order =
      "[305-1234567-1234567](https://www.amazon.de/gp/your-account/order-details?orderID=305-1234567-1234567)";
    expect(scrubReportText(`${order}: invoice DE12ABCD3456`)).toBe(`${order}: invoice DE12ABCD3456`);
  });

  it("keeps a run ID whole", () => {
    expect(scrubReportText("Run 20261102-090000-0a1b2c")).toBe("Run 20261102-090000-0a1b2c");
  });

  it("still takes an IBAN, a card number or a labelled value out of a kept ID or link", () => {
    expect(scrubReportText(`https://drive.google.com/x?ref=${IBAN}`)).toBe("https://drive.google.com/x?ref=…");
  });

  it("takes a long digit run from a word shaped like a Drive ID when a separator or the word's edge bounds it", () => {
    expect(scrubReportText(`Kontoauszug_${DIGITS}_Oktober2026`)).toBe("Kontoauszug_…_Oktober2026");
    expect(scrubReportText(`${DIGITS}-Kontoauszug-Oktober2026`)).toBe("…-Kontoauszug-Oktober2026");
  });

  it("takes a long digit run from a link to any other site", () => {
    expect(scrubReportText(`https://bank.example/konto/${DIGITS}`)).toBe("https://bank.example/konto/…");
  });

  it("takes a run of digits as long as a Gmail message ID: with no letter, it isn't one", () => {
    expect(scrubReportText("ref 1234567890123456")).toBe("ref …");
  });
});

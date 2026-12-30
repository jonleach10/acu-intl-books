import { describe, expect, it } from "vitest";
import { type MoneyFormat, parseMoneyFormat } from "../src/shared/program-format";
import { type CellInfo, EMPTY_CELL } from "../src/shared/sheet-cells";
import { HEADERS, readTab } from "../src/shared/reimbursements/format";
import { statementFor } from "../src/shared/reimbursements/statement";

const cell = (text: string): CellInfo =>
  text === "" ? EMPTY_CELL : { text, links: [], chipUris: [], numberValue: null };
const row = (...texts: string[]): CellInfo[] => texts.map(cell);
const OCT = "(10) October 2026";
const NOV = "(11) November 2026";

const EURO = { moneyFormat: parseMoneyFormat("€1,234.56")!, dateFormat: "DD.MM.YYYY" as const };
const US = { moneyFormat: parseMoneyFormat("$1,234.56")!, dateFormat: "MM/DD/YYYY" as const };
const DE = { moneyFormat: parseMoneyFormat("1.234,56 €")!, dateFormat: "DD.MM.YYYY" as const };

/** Owed by, Tab, Row, Date, Vendor, Amount, Repaid on, Repaid in, Withdrawn, Notes. */
const line = (
  owedBy: string,
  tab: string,
  date: string,
  vendor: string,
  amount: string,
  notes = "",
  repaidOn = "",
  withdrawn = "",
) => row(owedBy, tab, "2", date, vendor, amount, repaidOn, repaidOn === "" ? "" : `${NOV} row 9`, withdrawn, notes);

const lines = (program: { moneyFormat: MoneyFormat }, amounts: [string, string, string, string]) =>
  readTab(
    [
      row(...HEADERS),
      line("Spring Group", NOV, "03.11.2026", "Muster Print", amounts[0], "Posters"),
      line("spring group ", OCT, "02.10.2026", "Example Vendor", amounts[1], "Paint, for the posters"),
      line("Spring Group", OCT, "04.10.2026", "Example Taxi", amounts[2], "", "20.10.2026"),
      line("Spring Group", OCT, "05.10.2026", "Example Hotel", amounts[3], "", "", "05.11.2026: Marked by mistake"),
      line("Another Program", OCT, "06.10.2026", "Example Vendor", amounts[0]),
    ],
    program,
  ).lines;

describe("statementFor", () => {
  it("gives one debtor's open lines, oldest first, and their total, in the program's formats", () => {
    const s = statementFor("SPRING GROUP", lines(EURO, ["€30.00", "€1,120.00", "€20.00", "€80.00"]), EURO);
    expect(s.owedBy).toBe("Spring Group");
    expect(s.rows).toEqual([
      {
        date: "02.10.2026",
        vendor: "Example Vendor",
        amount: "€1,120.00",
        month: "October 2026",
        notes: "Paint, for the posters",
      },
      { date: "03.11.2026", vendor: "Muster Print", amount: "€30.00", month: "November 2026", notes: "Posters" },
    ]);
    expect(s.totalCents).toBe(115000);
    expect(s.total).toBe("€1,150.00");
    expect(s.csv).toBe(
      [
        "Date,Vendor,Amount,Month,Notes",
        '02.10.2026,Example Vendor,"€1,120.00",October 2026,"Paint, for the posters"',
        "03.11.2026,Muster Print,€30.00,November 2026,Posters",
        'Total,,"€1,150.00",,',
        "",
      ].join("\r\n"),
    );
  });

  it("writes another program's dates and money", () => {
    const s = statementFor("Spring Group", lines(US, ["$30.00", "$1,120.00", "$20.00", "$80.00"]), US);
    expect(s.rows.map((r) => [r.date, r.amount])).toEqual([
      ["10/02/2026", "$1,120.00"],
      ["11/03/2026", "$30.00"],
    ]);
    expect(s.csv.split("\r\n")[3]).toBe('Total,,"$1,150.00",,');

    const d = statementFor("Spring Group", lines(DE, ["30,00 €", "1.120,00 €", "20,00 €", "80,00 €"]), DE);
    expect(d.total).toBe("1.150,00 €");
    expect(d.csv.split("\r\n")[1]).toBe('02.10.2026,Example Vendor,"1.120,00 €",October 2026,"Paint, for the posters"');
  });

  it("puts every text through scrubBankIds", () => {
    const ls = readTab(
      [
        row(...HEADERS),
        line(
          "Spring Group",
          OCT,
          "02.10.2026",
          "Example Vendor DE00123456781234567890",
          "€10.00",
          "Paid from DE00 1234 5678 1234 5678 90, ref 123456789",
        ),
      ],
      EURO,
    ).lines;
    const s = statementFor("Spring Group", ls, EURO);
    expect(s.csv).not.toMatch(/DE00|\d{8}/);
    expect(s.rows[0]!.notes).toBe("Paid from …, ref …");
  });

  it("quotes quotes and line breaks, and keeps a cell from reading as a formula", () => {
    const ls = readTab(
      [row(...HEADERS), line("Spring Group", OCT, "02.10.2026", '=HYPERLINK("x")', "€10.00", 'Said "thanks"\nlater')],
      EURO,
    ).lines;
    const s = statementFor("Spring Group", ls, EURO);
    expect(s.csv.split("\r\n")[1]).toBe(`02.10.2026,"'=HYPERLINK(""x"")",€10.00,October 2026,"Said ""thanks""\nlater"`);
  });

  it("gives an empty statement for a debtor with no open lines", () => {
    const s = statementFor("Muster Choir", lines(EURO, ["€30.00", "€1,120.00", "€20.00", "€80.00"]), EURO);
    expect(s.rows).toEqual([]);
    expect(s.totalCents).toBe(0);
    expect(s.owedBy).toBe("Muster Choir");
    expect(s.csv).toBe("Date,Vendor,Amount,Month,Notes\r\nTotal,,€0.00,,\r\n");
  });

  it("names the month by its tab title when the tab isn't a month tab", () => {
    const ls = readTab(
      [row(...HEADERS), line("Spring Group", "Cash", "02.10.2026", "Example Vendor", "€10.00")],
      EURO,
    ).lines;
    expect(statementFor("Spring Group", ls, EURO).rows[0]!.month).toBe("Cash");
  });
});

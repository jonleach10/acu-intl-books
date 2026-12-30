import { describe, expect, it } from "vitest";
import {
  comparableName,
  receiptBaseName,
  resolveNames,
  sharedInvoiceBaseName,
  splitSuffix,
} from "../src/tools/amazon-receipts/naming";

describe("receiptBaseName", () => {
  it("builds vendor, amount and date", () => {
    expect(receiptBaseName("Amazon", 1235, { year: 2026, month: 6, day: 15 })).toBe("Amazon_€12.35_15.06.2026.pdf");
  });

  it("groups thousands", () => {
    expect(receiptBaseName("Amazon", 123456, { year: 2026, month: 10, day: 27 })).toBe("Amazon_€1,234.56_27.10.2026.pdf");
  });

  it("pads single-digit day and month", () => {
    expect(receiptBaseName("Amazon", 777, { year: 2026, month: 3, day: 7 })).toBe("Amazon_€7.77_07.03.2026.pdf");
  });

  it("adds a marker in brackets before .pdf", () => {
    expect(receiptBaseName("Amazon", 3615, { year: 2026, month: 9, day: 4 }, "combined 3")).toBe("Amazon_€36.15_04.09.2026 (combined 3).pdf");
  });

  it("keeps a marked name apart from the (n) suffix rules", () => {
    const marked = receiptBaseName("Amazon", 3615, { year: 2026, month: 9, day: 4 }, "combined 2");
    expect(splitSuffix(marked)).toEqual({ base: marked, number: null });
    expect(resolveNames([marked], [])).toEqual([marked]);
    expect(comparableName(marked)).toBe(marked);
  });

  it.each(["", "a/b", "a)b"])("rejects the marker %j", (marker) => {
    expect(() => receiptBaseName("Amazon", 3615, { year: 2026, month: 9, day: 4 }, marker)).toThrow(/marker/i);
  });

  it.each([0, -1235, 17.5, Number.NaN])("rejects %s cents", (cents) => {
    expect(() => receiptBaseName("Amazon", cents, { year: 2026, month: 4, day: 20 })).toThrow(/amount/i);
  });

  it.each(["", "Ama/zon", "Ama_zon"])("rejects the vendor %j", (vendor) => {
    expect(() => receiptBaseName(vendor, 1235, { year: 2026, month: 6, day: 20 })).toThrow(/vendor/i);
  });
});

describe("sharedInvoiceBaseName", () => {
  it("uses the invoice total and the earliest linked bank date", () => {
    const dates = [
      { year: 2026, month: 5, day: 12 },
      { year: 2026, month: 5, day: 11 },
    ];
    expect(sharedInvoiceBaseName("Amazon", 11807, dates)).toBe("Amazon_€118.07_11.05.2026.pdf");
  });

  it("finds the earliest across months and years", () => {
    const dates = [
      { year: 2026, month: 1, day: 4 },
      { year: 2025, month: 12, day: 27 },
      { year: 2026, month: 1, day: 3 },
    ];
    expect(sharedInvoiceBaseName("Amazon", 4185, dates)).toBe("Amazon_€41.85_27.12.2025.pdf");
  });

  it("throws on an empty list", () => {
    expect(() => sharedInvoiceBaseName("Amazon", 11807, [])).toThrow(/date/i);
  });

  it("takes the marker too", () => {
    expect(sharedInvoiceBaseName("Amazon", 11807, [{ year: 2026, month: 5, day: 11 }], "combined 2")).toBe("Amazon_€118.07_11.05.2026 (combined 2).pdf");
  });
});

describe("splitSuffix", () => {
  it.each([
    ["Amazon_€83.16_18.06.2026.pdf", "Amazon_€83.16_18.06.2026.pdf", null],
    ["Amazon_€83.16_18.06.2026(1).pdf", "Amazon_€83.16_18.06.2026.pdf", 1],
    ["Amazon_€83.16_18.06.2026(3).pdf", "Amazon_€83.16_18.06.2026.pdf", 3],
    ["X(12).pdf", "X.pdf", 12],
  ])("%s", (name, base, number) => {
    expect(splitSuffix(name)).toEqual({ base, number });
  });

  it.each(["X (3).pdf", "X(0).pdf", "X(01).pdf", "X().pdf", "X(a).pdf", "X(3).pdfk", "X(3)", "X(3).PDF", "X.pdf(3)"])(
    "does not treat %j as a suffix",
    (name) => {
      expect(splitSuffix(name)).toEqual({ base: name, number: null });
    },
  );
});

describe("resolveNames", () => {
  const X = "Amazon_€83.16_18.06.2026";

  it("leaves a lone new name alone", () => {
    expect(resolveNames([`${X}.pdf`], [])).toEqual([`${X}.pdf`]);
  });

  it("numbers identical new names (1) to (n)", () => {
    expect(resolveNames([`${X}.pdf`, `${X}.pdf`, `${X}.pdf`], [])).toEqual([`${X}(1).pdf`, `${X}(2).pdf`, `${X}(3).pdf`]);
  });

  it("counts an unsuffixed existing file as (1)", () => {
    expect(resolveNames([`${X}.pdf`], [`${X}.pdf`])).toEqual([`${X}(2).pdf`]);
  });

  it("counts an existing (1) file as number 1", () => {
    expect(resolveNames([`${X}.pdf`], [`${X}(1).pdf`])).toEqual([`${X}(2).pdf`]);
  });

  it("counts X.pdf and X(1).pdf together as number 1", () => {
    expect(resolveNames([`${X}.pdf`], [`${X}.pdf`, `${X}(1).pdf`])).toEqual([`${X}(2).pdf`]);
  });

  it("continues after the highest existing number in the old (2)-first style", () => {
    expect(resolveNames([`${X}.pdf`, `${X}.pdf`], [`${X}.pdf`, `${X}(2).pdf`])).toEqual([`${X}(3).pdf`, `${X}(4).pdf`]);
  });

  it("numbers several new files after an existing one", () => {
    expect(resolveNames([`${X}.pdf`, `${X}.pdf`], [`${X}.pdf`])).toEqual([`${X}(2).pdf`, `${X}(3).pdf`]);
  });

  it("keeps input order across mixed groups", () => {
    const A = "Amazon_€1.00_01.01.2026";
    const B = "Amazon_€2.00_02.01.2026";
    const C = "Amazon_€3.00_03.01.2026";
    expect(resolveNames([`${A}.pdf`, `${B}.pdf`, `${C}.pdf`, `${A}.pdf`, `${B}.pdf`], [`${B}.pdf`])).toEqual([
      `${A}(1).pdf`,
      `${B}(2).pdf`,
      `${C}.pdf`,
      `${A}(2).pdf`,
      `${B}(3).pdf`,
    ]);
  });

  it("ignores unrelated existing names", () => {
    expect(resolveNames([`${X}.pdf`], ["Amazon_€83.16_19.06.2026.pdf", "Amazon_€83.17_18.06.2026(4).pdf", "notes.txt"])).toEqual([
      `${X}.pdf`,
    ]);
  });

  it("treats names that differ only by case as different", () => {
    expect(resolveNames([`${X}.pdf`], [`${X.toLowerCase()}.pdf`, `${X}.PDF`])).toEqual([`${X}.pdf`]);
    expect(resolveNames(["Amazon_€1.00_01.01.2026.pdf"], ["amazon_€1.00_01.01.2026.pdf"])).toEqual(["Amazon_€1.00_01.01.2026.pdf"]);
  });

  it("returns nothing for no new names", () => {
    expect(resolveNames([], [`${X}.pdf`])).toEqual([]);
  });

  it("rejects a new name that already carries a suffix or is not a .pdf", () => {
    expect(() => resolveNames([`${X}(1).pdf`], [])).toThrow(/suffix/i);
    expect(() => resolveNames([`${X}.txt`], [])).toThrow(/\.pdf/);
  });

  it("gives distinct results, clear of the existing names, for generated cases", () => {
    const bases = ["A.pdf", "B.pdf", "C.pdf"];
    const existingPool = ["A.pdf", "A(1).pdf", "A(2).pdf", "B(3).pdf", "B.pdf", "C(1).pdf", "a.pdf", "Z.pdf"];
    let seed = 12345;
    const next = (n: number) => {
      seed = (seed * 1103515245 + 12345) % 2 ** 31;
      return seed % n;
    };

    for (let round = 0; round < 50; round++) {
      const news = Array.from({ length: next(8) }, () => bases[next(bases.length)]!);
      const existing = existingPool.filter(() => next(2) === 0);
      const result = resolveNames(news, existing);

      expect(result).toHaveLength(news.length);
      expect(new Set(result).size).toBe(result.length);
      for (const name of result) expect(existing).not.toContain(name);
    }
  });
});

describe("comparableName", () => {
  it("drops a (n) suffix, with or without a space", () => {
    expect(comparableName("Amazon_€7.77_13.07.2026(2).pdf")).toBe("Amazon_€7.77_13.07.2026.pdf");
    expect(comparableName("Amazon_€7.77_13.07.2026 (2).pdf")).toBe("Amazon_€7.77_13.07.2026.pdf");
  });

  it("repairs the extension: upper case, pdf.pdf, .pdfk, none", () => {
    expect(comparableName("Amazon_€7.77_13.07.2026.PDF")).toBe("Amazon_€7.77_13.07.2026.pdf");
    expect(comparableName("Amazon_€7.77_13.07.2026.pdf.pdf")).toBe("Amazon_€7.77_13.07.2026.pdf");
    expect(comparableName("Amazon_€7.77_13.07.2026pdf.pdf")).toBe("Amazon_€7.77_13.07.2026.pdf");
    expect(comparableName("Amazon_€7.77_13.07.2026.pdfk")).toBe("Amazon_€7.77_13.07.2026.pdf");
    expect(comparableName("Amazon_€7.77_13.07.2026")).toBe("Amazon_€7.77_13.07.2026.pdf");
  });

  it("keeps the rest of the name exactly", () => {
    expect(comparableName("amazon_€7.77_13.07.2026.pdf")).toBe("amazon_€7.77_13.07.2026.pdf");
    expect(comparableName("Amazon_€44.44_17.11.2026.pdf")).not.toBe(comparableName("Amazon_€54.44_17.11.2026.pdf"));
  });
});

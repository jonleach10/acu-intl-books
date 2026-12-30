// The log's format (#52 §4, door 5): columns A to V in order, the Kind and Where lists, the exact typed form
// undo restores from, and the masking of bank identifiers. Pure; synthetic data, any IBAN is DE00.

import { describe, expect, it } from "vitest";
import {
  LOG_COLUMNS,
  LOG_KINDS,
  LOG_WHERE,
  buildLogRow,
  ITEMS_TAB_LOGGED,
  changeId,
  exactOf,
  formatExact,
  logName,
  parseExact,
  type LogEntry,
} from "../src/shared/log/format";
import { ITEMS_TAB } from "../src/shared/items/line";
import { EMPTY_CELL } from "../src/shared/sheet-cells";

const IBAN = "DE00 1234 5678 9012 3456 78";

function entry(over: Partial<LogEntry> = {}): LogEntry {
  return {
    time: new Date("2026-11-14T14:20:05.000Z"),
    offsetMinutes: 60,
    run: "20261114-152005-a1b2c3",
    person: "The admin (admin@example.org)",
    why: "Filed: exact amount, one open row",
    change: changeId("20261114-152005-a1b2c3", 1),
    kind: "cell",
    where: "Finance sheet",
    via: "CLI receipts-inbox file",
    version: "0.1.0",
    ...over,
  };
}

/** A row as an object keyed by column name. */
function byColumn(row: readonly string[]): Record<string, string> {
  return Object.fromEntries(LOG_COLUMNS.map((c, i) => [c, row[i] ?? ""]));
}

describe("the log's columns", () => {
  it("are A to V, the ticket's twelve first, in order", () => {
    expect(LOG_COLUMNS).toEqual([
      "Time",
      "Run",
      "Person",
      "Why",
      "Tab",
      "Row",
      "Column",
      "Old value",
      "New value",
      "What",
      "From",
      "To",
      "Change",
      "Kind",
      "Where",
      "Via",
      "Row is",
      "Old (exact)",
      "New (exact)",
      "Masked",
      "Undoes",
      "Version",
    ]);
  });

  it("have fixed Kind and Where lists", () => {
    expect(LOG_KINDS).toEqual([
      "cell",
      "row added",
      "tab added",
      "file uploaded",
      "file moved",
      "file properties",
      "folder made",
      "spreadsheet made",
      "log made",
      "label",
      "run started",
      "run finished",
      "undo",
    ]);
    expect(LOG_WHERE).toEqual(["Finance sheet", "Tool spreadsheet", "Drive", "Gmail"]);
  });

  it("names a year's log by the year", () => {
    expect(logName(2026)).toBe("Log 2026");
  });
});

describe("a log row", () => {
  it("fills each column from the entry, with the time in local ISO 8601 and the row as a number's text", () => {
    const row = buildLogRow(
      entry({
        tab: "(10) October 2026",
        row: 14,
        column: "Receipt",
        oldValue: "",
        newValue: "Demo Shop_€12.50_02.10.2026.pdf",
        rowIs: "02.10.2026 · Demo Shop · €12.50",
        oldExact: { kind: "empty" },
        newExact: { kind: "chip", fileId: "demo-file-1" },
      }),
    );

    expect(row).toHaveLength(22);
    expect(byColumn(row)).toEqual({
      Time: "2026-11-14T15:20:05+01:00",
      Run: "20261114-152005-a1b2c3",
      Person: "The admin (admin@example.org)",
      Why: "Filed: exact amount, one open row",
      Tab: "(10) October 2026",
      Row: "14",
      Column: "Receipt",
      "Old value": "",
      "New value": "Demo Shop_€12.50_02.10.2026.pdf",
      What: "",
      From: "",
      To: "",
      Change: "20261114-152005-a1b2c3-1",
      Kind: "cell",
      Where: "Finance sheet",
      Via: "CLI receipts-inbox file",
      "Row is": "02.10.2026 · Demo Shop · €12.50",
      "Old (exact)": "empty",
      "New (exact)": "chip:demo-file-1",
      Masked: "",
      Undoes: "",
      Version: "0.1.0",
    });
  });

  it("masks an IBAN in every text column, blanks the exact form it would hold, and says so", () => {
    const row = byColumn(
      buildLogRow(
        entry({
          why: `Details from the bank line ${IBAN}`,
          tab: "(10) October 2026",
          row: 9,
          column: "Details",
          oldValue: "",
          newValue: `Transfer to ${IBAN}`,
          rowIs: `01.10.2026 · ${IBAN} · €40.00`,
          oldExact: { kind: "empty" },
          newExact: { kind: "text", text: `Transfer to ${IBAN}` },
        }),
      ),
    );

    for (const column of ["Why", "New value", "Row is"]) expect(row[column]).not.toContain("DE00");
    expect(row["New value"]).toBe("Transfer to …");
    expect(row["Old (exact)"]).toBe("empty");
    expect(row["New (exact)"]).toBe("");
    expect(row.Masked).toBe("yes");
    expect(Object.values(row).join(" ")).not.toMatch(/DE00|5678|3456/);
  });

  it("is masked, and keeps both exact forms, when only the Why held an identifier", () => {
    const row = byColumn(
      buildLogRow(
        entry({
          why: "Direct debit, Mandatsreferenz ABC-123",
          oldExact: { kind: "empty" },
          newExact: { kind: "text", text: "Bank Fees" },
          newValue: "Bank Fees",
        }),
      ),
    );

    expect(row.Why).toBe("Direct debit, Mandatsreferenz …");
    expect(row["New (exact)"]).toBe("text:Bank Fees");
    expect(row.Masked).toBe("yes");
  });

  // R2 (#55): a file move can be put back after a folder is renamed.
  it("holds a file move's names before and after, and each folder's path with its ID in brackets", () => {
    const row = byColumn(
      buildLogRow(
        entry({
          kind: "file moved",
          where: "Drive",
          what: "Demo Shop_€12.50_02.10.2026.pdf (demo-file-1)",
          oldValue: "Scan 0001.pdf",
          newValue: "Demo Shop_€12.50_02.10.2026.pdf",
          from: { path: "2026 Demo Finances / Demo scans", id: "demo-inbox" },
          to: { path: "2026 Demo Finances / (10) October 2026 Receipts", id: "demo-oct" },
        }),
      ),
    );

    expect(row.From).toBe("2026 Demo Finances / Demo scans [demo-inbox]");
    expect(row.To).toBe("2026 Demo Finances / (10) October 2026 Receipts [demo-oct]");
    expect(row["Old value"]).toBe("Scan 0001.pdf");
  });

  // Q-D (b): an ID Google gave the run skips the digit-run rule only, so #55 can act on it.
  describe("an ID Google gave the run (Q-D (b))", () => {
    it("keeps a file ID's digit run in What, while the name beside it is scrubbed as any text", () => {
      const row = byColumn(
        buildLogRow(
          entry({
            kind: "file uploaded",
            where: "Drive",
            what: { name: "Ref 123456789.pdf", id: "1aB2345678901cD" },
          }),
        ),
      );
      expect(row.What).toBe("Ref ….pdf (1aB2345678901cD)");
      expect(row.Masked).toBe("yes");
    });

    it("keeps a message ID whole when it stands alone in What, and doesn't call the row masked", () => {
      const row = byColumn(
        buildLogRow(entry({ kind: "label", where: "Gmail", what: { id: "18c0123456789abc" }, to: "Processed/Filed" })),
      );
      expect(row.What).toBe("18c0123456789abc");
      expect(row.To).toBe("Processed/Filed");
      expect(row.Masked).toBe("");
    });

    it("keeps a folder's ID whole in From and To, while its path is scrubbed", () => {
      const row = byColumn(
        buildLogRow(
          entry({
            kind: "file moved",
            where: "Drive",
            from: { path: "Inbox 12345678", id: "0AbC12345678901" },
            to: { path: "2026 Demo Finances", id: "0AbC98765432101" },
          }),
        ),
      );
      expect(row.From).toBe("Inbox … [0AbC12345678901]");
      expect(row.To).toBe("2026 Demo Finances [0AbC98765432101]");
    });

    it("keeps a chip's file ID in the exact form", () => {
      const row = byColumn(
        buildLogRow(
          entry({
            newValue: "Demo Shop.pdf",
            newExact: { kind: "chip", fileId: "1aB2345678901cD" },
            oldExact: { kind: "empty" },
          }),
        ),
      );
      expect(row["New (exact)"]).toBe("chip:1aB2345678901cD");
      expect(row.Masked).toBe("");
    });

    it("keeps a chip's file ID with a digit run when the cell shows the chip's own Drive URL", () => {
      const fileId = "1Qx7Rk20384756291LmNopQrStUvWxYz0";
      const url = `https://drive.google.com/file/d/${fileId}/view`;
      const row = byColumn(
        buildLogRow(
          entry({
            newValue: url,
            newExact: { kind: "chip", fileId },
            oldValue: url,
            oldExact: { kind: "chip", fileId },
          }),
        ),
      );
      expect(row["New (exact)"]).toBe(`chip:${fileId}`);
      expect(row["Old (exact)"]).toBe(`chip:${fileId}`);
      expect(row["New value"]).toBe(url);
      expect(row["Old value"]).toBe(url);
      expect(row.Masked).toBe("");
    });

    it("still scrubs a digit run in what a chip cell shows when it isn't that chip's own URL", () => {
      const row = byColumn(
        buildLogRow(entry({ newValue: "Receipt 12345678.pdf", newExact: { kind: "chip", fileId: "1aB2cD" } })),
      );
      expect(row["New value"]).toBe("Receipt ….pdf");
      expect(row["New (exact)"]).toBe("");
      expect(row.Masked).toBe("yes");
    });

    it("still masks an IBAN shape inside an ID", () => {
      const row = byColumn(
        buildLogRow(entry({ kind: "file uploaded", where: "Drive", what: { id: "DE00123456789012345678" } })),
      );
      expect(row.What).toBe("…");
      expect(row.Masked).toBe("yes");
    });

    it("leaves a plain text What, and cell values, scrubbed as before", () => {
      const row = byColumn(
        buildLogRow(
          entry({
            what: "Note 123456789",
            newValue: "fp 1234567890abcdef",
            newExact: { kind: "text", text: "fp 1234567890abcdef" },
          }),
        ),
      );
      expect(row.What).toBe("Note …");
      expect(row["New value"]).toBe("fp …abcdef");
      expect(row["New (exact)"]).toBe("");
    });
  });

  describe("what the tool itself wrote in an item's line", () => {
    const NINES = "9".repeat(8);
    const cellOf = (column: string, text: string, over: Partial<LogEntry> = {}) => {
      const value = { oldValue: text, newValue: text } as const;
      const exact = { kind: "text", text } as const;
      const at = { where: "Tool spreadsheet", tab: ITEMS_TAB_LOGGED, column } as const;
      return byColumn(buildLogRow(entry({ ...at, ...value, oldExact: exact, newExact: exact, ...over })));
    };

    it("is on the items' own tab", () => {
      expect(ITEMS_TAB_LOGGED).toBe(ITEMS_TAB);
    });

    it.each([
      ["Resolved by", "run 20261114-152005-a1b2c3"],
      ["Change", "20261114-152005-a1b2c3-7"],
      ["Key", "8/row:(11) November 2026|03.11.2026|12345678|1#abcdefg"],
      ["Key", "12/perm:1aB2cD|12345678901234567890#abcdefg"],
    ])("is whole in %s: %s", (column, text) => {
      const row = cellOf(column, text);
      expect([row["Old value"], row["New value"], row.Masked]).toEqual([text, text, ""]);
      expect([row["Old (exact)"], row["New (exact)"]]).toEqual([`text:${text}`, `text:${text}`]);
    });

    it.each([
      ["in the finance sheet", "Change", "20261114-152005-a1b2c3-7", { where: "Finance sheet" }],
      ["on another tab", "Change", "20261114-152005-a1b2c3-7", { tab: "Credits" }],
      ["in another column", "Dismissed because", "20261114-152005-a1b2c3-7", {}],
      ["with other words beside it", "Resolved by", "run 20261114-152005-a1b2c3 and more", {}],
      ["as a longer number", "Change", "20261114-152005-a1b2c3-12345678", {}],
      ["as a time there isn't", "Change", `${NINES}-999999-999999`, {}],
      ["as a month there isn't", "Resolved by", "run 20261314-152005-a1b2c3", {}],
      ["in a key's text part", "Key", `8/row:Tab ${NINES}|03.11.2026|1250|1#abcdefg`, {}],
      ["as a key with something after it", "Key", `8/row:(11) November 2026|03.11.2026|1250|1 ${NINES}`, {}],
      ["as an IBAN in a file's place", "Key", `3/file:${IBAN.replaceAll(" ", "")}`, {}],
    ] as const)("is masked %s", (_what, column, text, over) => {
      const row = cellOf(column, text, over);
      expect([row.Masked, row["Old (exact)"], row["New (exact)"]]).toEqual(["yes", "", ""]);
      expect(row["New value"]).toContain("…");
    });
  });

  // R4 (#55): an undo that keeps a change writes one `undo` row naming it.
  it("names the change an undo row takes back", () => {
    const row = byColumn(
      buildLogRow(entry({ kind: "undo", why: "The cell changed since the run", undoes: "20261114-152005-a1b2c3-3" })),
    );

    expect(row.Kind).toBe("undo");
    expect(row.Undoes).toBe("20261114-152005-a1b2c3-3");
  });
});

describe("change IDs (R6)", () => {
  it("are the run's ID and a number that rises within the run", () => {
    expect(changeId("20261114-152005-a1b2c3", 1)).toBe("20261114-152005-a1b2c3-1");
    expect(changeId("20261114-152005-a1b2c3", 12)).toBe("20261114-152005-a1b2c3-12");
  });

  it("refuse a number below 1", () => {
    expect(() => changeId("20261114-152005-a1b2c3", 0)).toThrow();
  });
});

describe("the exact form", () => {
  it.each([
    [{ kind: "empty" } as const, "empty"],
    [{ kind: "text", text: "Bank Fees" } as const, "text:Bank Fees"],
    [{ kind: "text", text: "" } as const, "text:"],
    [{ kind: "number", value: 12.5 } as const, "number:12.5"],
    [{ kind: "chip", fileId: "demo-file-1" } as const, "chip:demo-file-1"],
    [
      { kind: "link", url: "https://drive.google.com/file/d/demo-file-1/view", label: "Receipt (scan)" } as const,
      "link:https://drive.google.com/file/d/demo-file-1/view Receipt (scan)",
    ],
  ])("writes %j as %s and reads it back", (exact, text) => {
    expect(formatExact(exact)).toBe(text);
    expect(parseExact(text)).toEqual(exact);
  });

  it("refuses text that isn't the exact form", () => {
    expect(() => parseExact("chips:demo")).toThrow();
  });

  it("is read from a cell: a chip, a link, a number, text or empty", () => {
    const chip = { ...EMPTY_CELL, text: "@", chipUris: ["https://drive.google.com/file/d/demo-file-1/view"] };
    const link = { ...EMPTY_CELL, text: "Receipt", links: ["https://example.org/r/1"] };

    expect(exactOf(chip)).toEqual({ kind: "chip", fileId: "demo-file-1" });
    expect(exactOf(link)).toEqual({ kind: "link", url: "https://example.org/r/1", label: "Receipt" });
    expect(exactOf({ ...EMPTY_CELL, text: "€12.50", numberValue: 12.5 })).toEqual({ kind: "number", value: 12.5 });
    expect(exactOf({ ...EMPTY_CELL, text: "Bank Fees" })).toEqual({ kind: "text", text: "Bank Fees" });
    expect(exactOf(EMPTY_CELL)).toEqual({ kind: "empty" });
  });

  it("can't hold a chip that isn't a Drive file, so undo skips it", () => {
    expect(exactOf({ ...EMPTY_CELL, text: "@", chipUris: ["https://example.org/x"] })).toBeNull();
  });
});

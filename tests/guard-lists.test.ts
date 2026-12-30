// The real-data lists: which values each source gives, what is dropped, and that a missing source fails closed.
// Synthetic values only.

import { describe, expect, it } from "vitest";
import { type ListSources, listsFrom, normalise, TermIndex, termHash } from "../scripts/guard/lists";

const CONFIG = JSON.stringify({
  spreadsheetId: "1SyntheticSheetIdAbCdEfGhIjKlMnOpQrStUvWx",
  testSpreadsheetId: null,
  sharedDriveName: "Canary Shared Drive",
  receiptsInboxFolder: "Canary Inbox Folder",
  yearFolderTemplate: "{year} Canary Year Folder",
  monthFolderTemplate: "({n}) {month} {year} Canary Months - CM",
  vendorName: "Canaryshop",
  personalCards: ["4321", 8765, "123", "12345"],
});

const MANIFEST = JSON.stringify({
  entries: [
    {
      fileId: "1SyntheticFileIdOne",
      source: { gmailMessageId: "18cafe00000001" },
      read: { vendor: "Canary Vendor", paidBy: "card" },
      filed: { merged: { fileId: "1SyntheticMergedFile" } },
    },
    { fileId: "1SyntheticFileIdTwo" },
  ],
});

function sources(over: Partial<ListSources> = {}): ListSources {
  return {
    config: CONFIG,
    transferCounterparties: ["Canary Person", "Canary Landlord GmbH", "Canary Shop Musterstadt"],
    isVendor: (c) => c.startsWith("Canary Shop"),
    manifests: [MANIFEST],
    downloadNames: ["302-5550001-0000001", "D01-5550002-0000002-first", "receipts-inbox", "sync"],
    named: "# people\nCanary Admin\n\nCanary Contact  # the finance contact\n",
    ...over,
  };
}

describe("normalise", () => {
  it("folds case, compatibility forms and every run of other characters into one space", () => {
    expect(normalise("  Ünïcode—Straße No.\t12/b ")).toBe("ünïcode straße no 12 b");
  });
});

describe("listsFrom", () => {
  it("lists each source's values by kind, and no vendor or paid-by value", () => {
    const { index, counts, problems } = listsFrom(sources(), []);
    expect(problems).toEqual([]);
    expect(counts).toEqual({
      "sheet-id": 1,
      "drive-name": 4,
      card: 2,
      "file-id": 3,
      "message-id": 1,
      "order-number": 2,
      payee: 2,
      named: 2,
    });
    expect(index!.kindsIn("Canaryshop and Canary Vendor paid by card")).toEqual([]);
    expect(index!.kindsIn("a transfer to Canary Person")).toEqual(["payee"]);
    expect(index!.kindsIn("Canary Shop Musterstadt")).toEqual([]);
    expect(index!.kindsIn("order D01-5550002-0000002")).toEqual(["order-number"]);
    expect(index!.kindsIn("the card ending 4321, then 8765")).toEqual(["card"]);
    expect(index!.kindsIn("the folder Canary Months - CM")).toEqual(["drive-name"]);
    expect(index!.kindsIn("Canary Contact wrote")).toEqual(["named"]);
  });

  it("lists the sheet under every spreadsheet key, and each of the program's other finance sheets", () => {
    const ids = {
      spreadsheetId: "1SyntheticProductionSheet",
      testSpreadsheetId: "1SyntheticTestCopy",
      toolSpreadsheetId: "1SyntheticToolSheet",
      testToolSpreadsheetId: "1SyntheticTestToolSheet",
      otherSpreadsheetIds: ["1SyntheticNextYear-AbC_dEf", "1SyntheticLastYear"],
    };
    const { index, counts, problems } = listsFrom(sources({ config: JSON.stringify(ids) }), []);
    expect(problems).toEqual([]);
    expect(counts["sheet-id"]).toBe(6);
    for (const id of Object.values(ids).flat()) {
      expect(index!.kindsIn(`https://docs.google.com/spreadsheets/d/${id}/edit`), id).toEqual(["sheet-id"]);
    }
    // One ID written without its list: the tools refuse that config, and the guard still knows the sheet.
    const bare = JSON.stringify({ otherSpreadsheetIds: "1SyntheticNextYear" });
    expect(listsFrom(sources({ config: bare }), []).index!.kindsIn("1SyntheticNextYear")).toEqual(["sheet-id"]);
  });

  it("drops a term under four characters, and a card that isn't four digits", () => {
    const { index, dropped } = listsFrom(sources({ named: "Abc\nAbcd" }), []);
    expect(dropped.short).toBe(3);
    expect(index!.kindsIn("Abc said")).toEqual([]);
    expect(index!.kindsIn("Abcd said")).toEqual(["named"]);
    expect(index!.kindsIn("card 123 and 12345")).toEqual([]);
  });

  it("drops an allowed term, matched by the hash of its normal form", () => {
    const { index, dropped } = listsFrom(sources(), [termHash("canary   INBOX folder")]);
    expect(dropped.allowed).toBe(1);
    expect(index!.kindsIn("Canary Inbox Folder")).toEqual([]);
    expect(index!.kindsIn("Canary Shared Drive")).toEqual(["drive-name"]);
  });

  it("fails closed when config.json or the bank exports can't be read, or a source isn't JSON", () => {
    expect(listsFrom(sources({ config: null }), [])).toMatchObject({
      index: null,
      problems: ["config.json can't be read."],
    });
    expect(listsFrom(sources({ transferCounterparties: null }), [])).toMatchObject({
      index: null,
      problems: ["The bank exports can't be read."],
    });
    expect(listsFrom(sources({ manifests: ["{"] }), [])).toMatchObject({
      index: null,
      problems: ["manifest 1 isn't valid JSON."],
    });
  });

  it("needs no names file", () => {
    expect(listsFrom(sources({ named: null }), []).index).not.toBeNull();
  });
});

describe("TermIndex", () => {
  const index = new TermIndex([
    ["canary person", "payee"],
    ["4321", "card"],
  ]);

  it("matches whole words only, across punctuation and line breaks", () => {
    expect(index.kindsIn("to CANARY-person\n")).toEqual(["payee"]);
    expect(index.kindsIn("Canary\nPerson")).toEqual(["payee"]);
    expect(index.kindsIn("canary personal")).toEqual([]);
    expect(index.kindsIn("54321 and 43210")).toEqual([]);
    expect(index.kindsIn("card …4321.")).toEqual(["card"]);
  });

  it("tells terms apart by id, and names a term only through termOf", () => {
    const matches = index.matchesIn("canary person, 4321, canary person");
    expect(matches.map((m) => m.kind)).toEqual(["payee", "card"]);
    expect(JSON.stringify(matches)).not.toContain("canary");
    expect(index.termOf(matches[0]!.id)).toBe("canary person");
  });

  it("masks a run of terms once, and a term split by a line break", () => {
    expect(index.maskIn("Canary Person, 4321 and more", "…")).toBe("… and more");
    expect(index.maskIn("Canary\nPerson", "…")).toBe("…");
  });
});

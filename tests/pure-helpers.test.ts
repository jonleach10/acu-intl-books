// The sandbox's fakes need a few values that lived beside googleapis and Playwright. They live in
// small modules now, and their old modules re-export the very same values, so nothing else changes.
import { describe, expect, it } from "vitest";
import * as wrapper from "../src/shared/google/sheets";
import { EMPTY_CELL, buildUpdateCellsRequest, isCellEmpty } from "../src/shared/sheet-cells";
import { AmazonSessionError } from "../src/tools/amazon-receipts/amazon/errors";
import * as session from "../src/tools/amazon-receipts/amazon/session";

describe("sheet-cells", () => {
  it("is what the Sheets wrapper exports", () => {
    expect(wrapper.EMPTY_CELL).toBe(EMPTY_CELL);
    expect(wrapper.isCellEmpty).toBe(isCellEmpty);
  });

  it("holds the wrapper's write builder, so the fake writes cells with the very request the wrapper sends", () => {
    expect(wrapper.buildUpdateCellsRequest).toBe(buildUpdateCellsRequest);
  });

  it("treats a missing cell, the empty cell and a blank text cell as empty", () => {
    expect(isCellEmpty(undefined)).toBe(true);
    expect(isCellEmpty(EMPTY_CELL)).toBe(true);
    expect(isCellEmpty({ ...EMPTY_CELL, text: "  " })).toBe(true);
  });

  it("treats a cell with text, a link or a chip as filled", () => {
    expect(isCellEmpty({ ...EMPTY_CELL, text: "x" })).toBe(false);
    expect(isCellEmpty({ ...EMPTY_CELL, links: ["https://example.test/a"] })).toBe(false);
    expect(isCellEmpty({ ...EMPTY_CELL, chipUris: ["https://example.test/b"] })).toBe(false);
  });
});

describe("AmazonSessionError", () => {
  it("is the class the session module exports, so instanceof matches either way", () => {
    expect(session.AmazonSessionError).toBe(AmazonSessionError);
    const err = new AmazonSessionError("Not signed in", "signin");
    expect(err).toBeInstanceOf(session.AmazonSessionError);
    expect(err).toBeInstanceOf(Error);
    expect(err.message).toBe("Not signed in");
  });
});

// The run functions the sandbox calls need a few values that lived beside googleapis. They live in
// pure modules now, and the wrappers re-export the very same values, so the entry points, which import
// them from the wrappers, get what they always got.
import { describe, expect, it } from "vitest";
import * as auth from "../src/shared/google/auth";
import * as sheets from "../src/shared/google/sheets";
import { AuthError, describeApiError } from "../src/shared/google-errors";
import { findHeader } from "../src/shared/sheet-cells";

describe("the values moved out of the Google wrappers", () => {
  it("findHeader and describeApiError are what the Sheets wrapper exports", () => {
    expect(sheets.findHeader).toBe(findHeader);
    expect(sheets.describeApiError).toBe(describeApiError);
  });

  it("AuthError is the class the auth module exports, so instanceof matches either way", () => {
    expect(auth.AuthError).toBe(AuthError);
    const err = new AuthError("Run `npm run auth`.");
    expect(err).toBeInstanceOf(auth.AuthError);
    expect(err).toBeInstanceOf(Error);
    expect(err.name).toBe("AuthError");
  });
});

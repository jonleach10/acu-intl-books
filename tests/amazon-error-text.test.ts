import { describe, expect, it } from "vitest";
import { errorText } from "../src/tools/amazon-receipts/error-text";

describe("errorText", () => {
  it("drops Playwright's call log, which carries the request headers and session cookies", () => {
    const err = new Error("apiRequestContext.get: Timeout 30000ms exceeded.\nCall log:\n  - → GET https://www.amazon.de/x\n    - cookie: session-token=SECRET");
    expect(errorText(err)).toBe("apiRequestContext.get: Timeout 30000ms exceeded.");
  });

  it("drops it when the message is on one line too", () => {
    expect(errorText(new Error("read ECONNRESET Call log: - cookie: at-acbde=SECRET"))).toBe("read ECONNRESET");
  });

  it("keeps other messages and stringifies non-errors", () => {
    expect(errorText(new Error("No invoice link"))).toBe("No invoice link");
    expect(errorText("boom")).toBe("boom");
  });
});

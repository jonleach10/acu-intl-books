// The component-test setup (#54 PR 0b): a screen renders in jsdom with Testing Library. Later screen tests (55b,
// 58b, 66b, 77c) build on it. This only proves the setup; it changes no screen. tests/setup-dom.ts clears the screen
// after each test.
//
// To check an upload, read the FormData or File off the fetch stub's call arguments (tests/web-dom-setup.test.tsx
// shows how). Never pass it through new Request(...) or Hono's app.request here: in jsdom the file arrives with the
// name "blob" and no bytes.

import { render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { MonthsView } from "../src/app/api";
import { Months } from "../src/app/web/Months";
import { useMonths } from "../src/app/web/useMonths";
import { NO_CASH, NO_ITEMS } from "./helpers/items-view";
import { MONTHS_ALONE } from "./helpers/months-alone";

const NO_MONTHS: MonthsView = {
  sheet: "test copy",
  readOn: "02.11.2026",
  year: null,
  months: [],
  items: NO_ITEMS,
  finishedYears: [],
  cash: NO_CASH,
};
/** The screen without the shell that keeps its read. */
const MonthsAlone = () => <Months {...MONTHS_ALONE} months={useMonths(0)} />;

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("component tests", () => {
  it("render the months screen from a made-up GET /api/months", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => Response.json(NO_MONTHS)),
    );

    render(<MonthsAlone />);

    expect(await screen.findByText("The sheet has no month tabs yet.")).toBeTruthy();
  });
});

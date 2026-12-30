// What the dom project's setup promises every screen test (#54 PR 0b). Made-up data only.

import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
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

// No cleanup() in this file: tests/setup-dom.ts does it after every test.
describe("each screen test starts with an empty screen", () => {
  it("first test: shows the empty months screen", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => Response.json(NO_MONTHS)),
    );

    render(<MonthsAlone />);

    expect(await screen.findByText("The sheet has no month tabs yet.")).toBeTruthy();
  });

  it("second test: a failed read shows the failure and nothing from the first test", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => Response.json({ error: "The sheet couldn't be read." }, { status: 503 })),
    );

    render(<MonthsAlone />);

    expect(await screen.findByText("The sheet couldn't be read.")).toBeTruthy();
    expect(screen.queryByText("The sheet has no month tabs yet.")).toBeNull();
  });
});

// A made-up export: a header, an umlaut, a euro sign and a comma decimal, as a German bank's CSV has.
const CSV = "Buchungstag;Buchungstext;Betrag;Währung\n02.11.2026;Muster Bäckerei, Beleg 4 €;-12,40;EUR\n";

// A stand-in upload screen: it posts the picked file as form data, as an upload screen does.
function Upload() {
  const [said, setSaid] = useState("");
  return (
    <form>
      <label>
        Bank export
        <input
          type="file"
          accept=".csv"
          onChange={async (e) => {
            const file = e.target.files?.[0];
            if (!file) return;
            const body = new FormData();
            body.append("export", file);
            const res = await fetch("/api/import/preview", { method: "POST", body });
            setSaid(`${((await res.json()) as { rows: number }).rows} new rows`);
          }}
        />
      </label>
      <p>{said}</p>
    </form>
  );
}

type Fetch = (url: string, init?: RequestInit) => Promise<Response>;

// Read the upload off the fetch stub's arguments. Passed through new Request(...) or Hono's app.request in jsdom, the
// file loses its name and bytes, so a screen test never does that.
describe("an upload screen's request", () => {
  it("hands fetch the picked file with its name and text", async () => {
    const fetchMock = vi.fn<Fetch>(async () => Response.json({ rows: 1 }));
    vi.stubGlobal("fetch", fetchMock);
    const user = userEvent.setup();
    render(<Upload />);

    await user.upload(screen.getByLabelText("Bank export"), new File([CSV], "export.csv", { type: "text/csv" }));

    expect(await screen.findByText("1 new rows")).toBeTruthy();
    expect(fetchMock.mock.calls[0]?.[0]).toBe("/api/import/preview");
    const sent = (fetchMock.mock.calls[0]?.[1]?.body as FormData).get("export") as File;
    expect(sent.name).toBe("export.csv");
    expect(await sent.text()).toBe(CSV);
  });
});

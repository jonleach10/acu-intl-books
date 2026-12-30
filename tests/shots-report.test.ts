import { describe, expect, it } from "vitest";
import { shotsReport, type ShotsRun } from "../src/sandbox/shots/report";

// shots.md (docs/sandbox.md, Stage 2): what a sandbox:shots run showed and checked, and whether it passed.
const passed: ShotsRun = {
  seed: 1,
  stamp: "6c68fb3",
  chromium: "141.0.7390.37",
  scenes: [
    {
      name: "months",
      setup: "finished-demo",
      viewport: { width: 1280, height: 800 },
      steps: ["open the launch link", 'see "Each month\'s bank lines"', "shot 01-months.png"],
      shots: ["01-months.png"],
      error: null,
      log: [],
    },
    {
      name: "months-unreadable",
      setup: "sheet-unreadable",
      viewport: { width: 1280, height: 800 },
      steps: ["open the launch link", 'see "Couldn\'t read the sheet."', "shot 02-months-unreadable.png"],
      shots: ["02-months-unreadable.png"],
      error: null,
      log: ["GET /api/months: Sheets is down"],
    },
  ],
  blocked: [],
};

describe("shotsReport", () => {
  it("passes when every scene did, and names the seed, the commit and the browser", () => {
    const { text, ok } = shotsReport(passed);
    expect(ok).toBe(true);
    expect(text).toContain("Seed 1, commit 6c68fb3, Chromium 141.0.7390.37.");
    expect(text).toContain("Result: all 2 scenes passed, 2 shots.");
    expect(text).toContain("| 1 | months | finished-demo | 1280 x 800 | 01-months.png | passed |");
    expect(text).toContain("- GET /api/months: Sheets is down");
    expect(text).toContain("No request was blocked.");
  });

  it("fails when a scene did, and says at which step and why", () => {
    const { text, ok } = shotsReport({
      ...passed,
      scenes: [
        { ...passed.scenes[0]!, shots: [], error: 'Step 2, see "Each month\'s bank lines": not shown in 5 seconds' },
      ],
    });
    expect(ok).toBe(false);
    expect(text).toContain("Result: 1 of 1 scenes failed: months.");
    expect(text).toContain("| 1 | months | finished-demo | 1280 x 800 |  | FAILED |");
    expect(text).toContain('Failed at step 2, see "Each month\'s bank lines": not shown in 5 seconds');
  });

  it("names the shot of the screen as it was when a scene failed, so a reader sees what showed instead", () => {
    const { text } = shotsReport({
      ...passed,
      scenes: [
        {
          ...passed.scenes[0]!,
          shots: [],
          error: 'Step 2, see "Rows tagged Travel": not shown in 5 seconds',
          failedShot: "failed-months.png",
        },
      ],
    });
    expect(text).toContain("| 1 | months | finished-demo | 1280 x 800 | failed-months.png | FAILED |");
    expect(text).toContain("The screen when it failed: failed-months.png.");
  });

  it("fails on any blocked request, Google's fonts included, now the fonts are self-hosted (S2-3)", () => {
    const fonts = shotsReport({ ...passed, blocked: ["fonts.googleapis.com", "fonts.googleapis.com"] });
    expect(fonts.ok).toBe(false);
    expect(fonts.text).toContain("| fonts.googleapis.com | 2 | FAILS the run |");
    expect(fonts.text).toContain("but 2 requests were blocked that fails the run.");

    const other = shotsReport({ ...passed, blocked: ["www.google-analytics.com"] });
    expect(other.ok).toBe(false);
    expect(other.text).toContain("| www.google-analytics.com | 1 | FAILS the run |");
    expect(other.text).toContain("Result: all 2 scenes passed, 2 shots, but 1 request was blocked that fails the run.");
  });
});

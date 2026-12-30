// Which screen an address opens, where a page's link goes, and which clicks change the screen without loading the page
// again. The app's own list is tested with its screens, in web-report.test.tsx.

import { describe, expect, it } from "vitest";
import { linkAddress, pageAt, type PageEntry, problemIn, reportAddress, staysInApp } from "../src/app/web/pages";

const plain = { button: 0, metaKey: false, ctrlKey: false, shiftKey: false, altKey: false };
const PAGES: PageEntry[] = [
  { name: "Months", address: "/", keepsPlace: true },
  { name: "Runs", address: "/runs" },
];

describe("the page an address opens", () => {
  it.each([
    ["/", "Months"],
    ["/runs", "Runs"],
    ["/runs/", "Runs"],
    ["/anything-else", "Months"],
    ["/runs-of-old", "Months"],
  ])("%s opens %s", (path, name) => {
    expect(pageAt(PAGES, path).name).toBe(name);
  });
});

describe("a page's link in the sidebar", () => {
  it("goes back to what was open on a page that keeps its place, and only there", () => {
    const left = { "/": "?month=2026-10", "/runs": "?problem=p1" };
    expect(PAGES.map((p) => linkAddress(p, left))).toEqual(["/?month=2026-10", "/runs"]);
    expect(PAGES.map((p) => linkAddress(p, {}))).toEqual(["/", "/runs"]);
  });
});

describe("the address that opens Report a Problem on one problem", () => {
  it("is read back as that problem, and names none by itself", () => {
    const address = reportAddress("a b&c");
    expect(problemIn(address.slice(address.indexOf("?")))).toBe("a b&c");
    expect([problemIn(""), problemIn("?problem=")]).toEqual([null, null]);
  });
});

describe("a click on a page's link", () => {
  it("changes the screen in place, so a run being followed isn't lost", () => {
    expect(staysInApp(plain, { from: "/", to: "/runs" })).toBe(true);
  });

  it("is the browser's on the page already open, which loads it afresh", () => {
    expect(staysInApp(plain, { from: "/", to: "/" })).toBe(false);
  });

  it.each(["metaKey", "ctrlKey", "shiftKey", "altKey"] as const)(
    "is the browser's with %s, as for a new tab",
    (key) => {
      expect(staysInApp({ ...plain, [key]: true }, { from: "/", to: "/runs" })).toBe(false);
    },
  );

  it("is the browser's with any other mouse button", () => {
    expect(staysInApp({ ...plain, button: 1 }, { from: "/", to: "/runs" })).toBe(false);
  });
});

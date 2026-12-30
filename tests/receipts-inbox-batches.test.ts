import { describe, expect, it } from "vitest";
import type { DriveFile } from "../src/shared/google/drive";
import { WITHDRAWN } from "../src/shared/undo/handlers";
import { batchPagesName, newBatches } from "../src/tools/receipts-inbox/batches";
import { pageNames } from "../src/tools/receipts-inbox/split";
import { DEMO_MARKS } from "./helpers/split-marks";

const file = (id: string, name: string, over: Partial<DriveFile> = {}): DriveFile => ({
  id,
  name,
  webViewLink: "",
  appProperties: {},
  properties: {},
  mimeType: "application/pdf",
  ...over,
});
const ids = (files: readonly DriveFile[]): string[] => newBatches(files, DEMO_MARKS).map((f) => f.id);

describe("newBatches", () => {
  it("gives a batch whose content isn't what it was split at: replaced since, or its mark taken back by undo", () => {
    const at = (md5: string) => DEMO_MARKS.ofBatch({ md5, pages: 4 });
    expect(
      ids([
        file("done", "Scan 1.pdf", { md5Checksum: "m1", properties: at("m1") }),
        file("replaced", "Scan 2.pdf", { md5Checksum: "m2", properties: at("m1") }),
        file("undone", "Scan 3.pdf", { md5Checksum: "m3", properties: at(WITHDRAWN) }),
        file("no-checksum", "Scan 4.pdf", { properties: at("m4") }),
      ]),
    ).toEqual(["replaced", "undone", "no-checksum"]);
  });

  it("leaves out a page that somebody moved up beside the batches, of whichever batch it is", () => {
    const page = DEMO_MARKS.ofPage({ batchId: "gone", md5: "m1", page: 2 });
    expect(ids([file("page", "Scan 1 1AbCdEfG-2.pdf", { properties: page }), file("new", "Scan 2.pdf")])).toEqual([
      "new",
    ]);
  });

  it("gives the PDFs that aren't split yet", () => {
    expect(
      ids([
        file("done", "Scan 1.pdf", { md5Checksum: "m1", properties: { "demo.split": "m1" } }),
        file("new", "Scan 2.pdf"),
        file("photo", "Scan 3.jpg", { mimeType: "image/jpeg" }),
        file("named-like-one", "Scan 4.pdf", { mimeType: "application/vnd.google-apps.document" }),
        file("no-type", "Scan 5.pdf", { mimeType: undefined }),
        file("no-ending", "Scan 6"),
      ]),
    ).toEqual(["new", "no-ending"]);
  });

  it("puts the oldest name first, a number in it read as a number", () => {
    const files = [
      file("c", "Scan 10.pdf"),
      file("b", "Scan 9.pdf"),
      file("a", "Scan 2026-11-02.pdf"),
      file("d", "Scan.pdf"),
    ];
    expect(ids(files)).toEqual(["d", "b", "c", "a"]);
  });

  it("gives one order whatever order Drive lists them in, names used twice too", () => {
    const files = [file("b", "Scan 1.pdf"), file("a", "Scan 1.pdf"), file("d", "scan 1.pdf"), file("c", "Scan 01.pdf")];
    const once = ids(files);
    expect(once.indexOf("a")).toBeLessThan(once.indexOf("b"));
    expect(ids([...files].reverse())).toEqual(once);
    expect(ids([files[2]!, files[0]!, files[3]!, files[1]!])).toEqual(once);
  });

  it("leaves the list it is given as it was", () => {
    const files = [file("b", "Scan 2.pdf"), file("a", "Scan 1.pdf")];
    newBatches(files, DEMO_MARKS);
    expect(files.map((f) => f.id)).toEqual(["b", "a"]);
  });
});

describe("batchPagesName", () => {
  it("is the name without .pdf, a space and the first 8 characters of the file ID", () => {
    expect(batchPagesName("Scan 27.10.pdf", "1AbCdEfGhIjK")).toBe("Scan 27.10 1AbCdEfG");
    expect(batchPagesName("Scan.PDF", "1AbCdEfGhIjK")).toBe("Scan 1AbCdEfG");
    expect(batchPagesName("Scan", "1AbCdEfGhIjK")).toBe("Scan 1AbCdEfG");
  });

  it("gives two files of one name different page names", () => {
    const [one, two] = ["1AbCdEfGhIjK", "1AbCdEfHhIjK"].map((id) => pageNames(batchPagesName("Scan.pdf", id), 2));
    expect(one).toEqual(["Scan 1AbCdEfG-1.pdf", "Scan 1AbCdEfG-2.pdf"]);
    expect(two!.filter((n) => one!.includes(n))).toEqual([]);
  });

  it("can't tell two files of one name apart when their IDs start alike", () => {
    expect(batchPagesName("Scan.pdf", "1AbCdEfGxxxx")).toBe(batchPagesName("Scan.pdf", "1AbCdEfGyyyy"));
  });
});

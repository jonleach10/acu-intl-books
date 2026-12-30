// The marks the split's tests put on pages and batches. The keys are the tests' own: the app's aren't settled yet.

import type { SplitMarks } from "../../src/tools/receipts-inbox/split";

export const DEMO_MARKS: SplitMarks = {
  ofPage: ({ batchId, md5, page }) => ({ "demo.batch": batchId, "demo.md5": md5, "demo.page": String(page) }),
  pageOf: ({ "demo.batch": batchId, "demo.md5": md5, "demo.page": page }) =>
    batchId !== undefined && md5 !== undefined ? { batchId, md5, page: Number(page) } : null,
  ofBatch: ({ md5, pages }) => ({ "demo.split": md5, "demo.pages": String(pages) }),
  splitAt: ({ "demo.split": md5 }) => md5 ?? null,
  otherFolders: [],
};

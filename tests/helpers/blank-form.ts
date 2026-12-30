// The blank Missing Receipt Form isn't in the repo. BLANK_FORM_PDF names its file; without it, the tests that need the
// form are skipped.

import { existsSync } from "node:fs";

export const BLANK_FORM = process.env.BLANK_FORM_PDF ?? "";
export const hasBlankForm = BLANK_FORM !== "" && existsSync(BLANK_FORM);

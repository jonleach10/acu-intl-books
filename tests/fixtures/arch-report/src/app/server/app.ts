// A made-up tree for tests/arch-report.test.ts. Nothing runs it.
import type { Api } from "../api";
import { makeThing } from "../../tools/alpha/run";

export const answer = (): Api => ({ ok: makeThing().cents > 0 });

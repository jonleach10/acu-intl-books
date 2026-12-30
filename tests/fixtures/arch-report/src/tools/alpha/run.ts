// A made-up tree for tests/arch-report.test.ts. Nothing runs it.
import { toCents } from "../../shared/money";
import { betaName } from "../beta/names";

export type Thing = { name: string; cents: number };

export const makeThing = (): Thing => ({ name: betaName, cents: toCents(1.5) });

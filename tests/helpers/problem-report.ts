// The problems an app on the fakes keeps, and the report the admin would see on one.

import { expect } from "vitest";
import type { ReportPreview } from "../../src/app/api";
import type { AppProblem } from "../../src/app/server/problems";
import { type Built, post } from "./app-context";

export const problemsOf = ({ ctx }: Pick<Built, "ctx">): AppProblem[] =>
  (ctx.problems as unknown as { problems: AppProblem[] }).problems;

/** The report on this problem, as Report a Problem shows it. */
export async function reportOn({ app }: Pick<Built, "app">, problemId: string): Promise<string> {
  const res = await post(app, "/api/problems/report/preview", { problemId, words: "" });
  expect(res.status).toBe(200);
  return ((await res.json()) as ReportPreview).text;
}

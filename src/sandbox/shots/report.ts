// shots.md (docs/sandbox.md, Stage 2): what a sandbox:shots run showed and checked, and whether it passed. Pure:
// run.ts gathers the results and index.ts writes the file.

import { MarkdownReport } from "../../shared/report";
import type { Viewport } from "./browser";

export interface SceneResult {
  name: string;
  setup: string;
  viewport: Viewport;
  /** Each step in words, in order. */
  steps: string[];
  /** The PNG files it took, by name in the shot folder. */
  shots: string[];
  /** Why it failed, naming the step; null when it passed. */
  error: string | null;
  /** When it failed: the PNG of the screen as it was then, if one could be taken. */
  failedShot?: string;
  /** What the server logged while the scene ran. */
  log: string[];
}

export interface ShotsRun {
  seed: number;
  /** The commit the shots show (stamp.ts). */
  stamp: string;
  chromium: string;
  scenes: SceneResult[];
  /** The host of every request the browser's filter aborted, in order. */
  blocked: string[];
}

/** The screens load only their own files (S2-3 self-hosts the fonts), so any blocked request fails the run. */
export function shotsReport(run: ShotsRun): { text: string; ok: boolean } {
  const failed = run.scenes.filter((s) => s.error !== null);
  const counts = new Map<string, number>();
  for (const host of run.blocked) counts.set(host, (counts.get(host) ?? 0) + 1);
  const failing = run.blocked.length;
  const shots = run.scenes.reduce((n, s) => n + s.shots.length, 0);

  const result =
    failed.length > 0
      ? `Result: ${failed.length} of ${run.scenes.length} scenes failed: ${failed.map((s) => s.name).join(", ")}.`
      : `Result: all ${run.scenes.length} scenes passed, ${shots} shots${failing > 0 ? `, but ${failing} ${failing === 1 ? "request was" : "requests were"} blocked that fails the run` : ""}.`;

  const report = new MarkdownReport()
    .heading(1, "Sandbox shots")
    .paragraph(
      `Seed ${run.seed}, commit ${run.stamp}, Chromium ${run.chromium}. Demo data only: each scene served the app on a fresh sandbox run's fake ports, on 127.0.0.1, and the browser could reach nothing else.`,
    )
    .paragraph(result)
    .heading(2, "Scenes")
    .table(
      ["#", "Scene", "Setup", "Window", "Shots", "Result"],
      run.scenes.map((s, i) => [
        i + 1,
        s.name,
        s.setup,
        `${s.viewport.width} x ${s.viewport.height}`,
        [...s.shots, ...(s.failedShot === undefined ? [] : [s.failedShot])].join(", "),
        s.error === null ? "passed" : "FAILED",
      ]),
    );
  for (const scene of run.scenes) {
    report.heading(3, scene.name).paragraph(scene.steps.map((step, i) => `${i + 1}. ${step}`).join("\n"));
    if (scene.error !== null) report.paragraph(`Failed at ${lowerFirst(scene.error)}`);
    if (scene.failedShot !== undefined) report.paragraph(`The screen when it failed: ${scene.failedShot}.`);
    if (scene.log.length > 0) report.paragraph("What the server logged:").bullets(scene.log);
  }
  report.heading(2, "Blocked requests");
  if (counts.size === 0) report.paragraph("No request was blocked.");
  else
    report.table(
      ["Host", "Requests", "What it means"],
      [...counts].map(([host, n]) => [host, n, "FAILS the run"]),
    );

  return { text: report.toString(), ok: failed.length === 0 && failing === 0 };
}

function lowerFirst(text: string): string {
  return text.charAt(0).toLowerCase() + text.slice(1);
}

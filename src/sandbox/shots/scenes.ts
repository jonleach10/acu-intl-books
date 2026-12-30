// The screenshot stage's scenes (docs/sandbox.md, Stage 2): what sandbox:shots shows, as data. A scene is a setup on
// the finished demo state, a window size and steps. run.ts follows the steps in the fenced browser: an expectText
// that doesn't come makes the scene fail, so each scene is a check as well as pictures. The first shots are Months and
// the run panel.
//
// The scenes are one file per feature in scenes/ (steps.ts holds what they share), listed in SCENES below.

import type { Role, Viewport } from "./browser";
import { AMAZON_SCENES } from "./scenes/amazon";
import { BANK_IMPORT_SCENES } from "./scenes/bank-import";
import { BRING_IN_SCENES } from "./scenes/bring-in";
import { CASH_SCENES } from "./scenes/cash";
import { CASH_RECEIPT_SCENES } from "./scenes/cash-receipt";
import { CASH_WAITING_SCENES } from "./scenes/cash-waiting";
import { FORM_SCENES } from "./scenes/forms";
import { ITEM_SCENES } from "./scenes/items";
import { LIFETIME_SCENES } from "./scenes/lifetime";
import { LINE_FORM_SCENES } from "./scenes/line-form";
import { MONTH_PAGE_SCENES } from "./scenes/month-page";
import { MONTH_STATUS_SCENES } from "./scenes/month-status";
import { MONTHS_SCENES, MONTHS_UNREADABLE_SCENES } from "./scenes/months";
import { RECEIPT_SCENES } from "./scenes/receipts";
import { REPORT_SCENES, SEND_AGAIN_SCENES } from "./scenes/report";
import { RULE_OFFER_SCENES } from "./scenes/rule-offer";
import { RULES_SCENES } from "./scenes/rules";
import { RUN_PANEL_SCENES } from "./scenes/run-panel";
import { RUNS_SCENES } from "./scenes/runs";
import { SETTINGS_SCENES } from "./scenes/settings";
import { SETUP_SCENES } from "./scenes/setup";
import { STUCK_SCENES } from "./scenes/stuck";
import { TWO_MACS_SCENES } from "./scenes/two-macs";
import { FINISHED_YEAR_SCENES, YEARS_SCENES } from "./scenes/years";
import type { MadeUpFile } from "./made-up-file";
import type { DemoForFiles, Setup } from "./stage";

export type SceneStep =
  /** The launch link, as the launcher opens it. */
  | { do: "open" }
  | { do: "click"; role: Role; name: string }
  /** Types the text into the field with this role and name, replacing what it held. */
  | { do: "fill"; role: Role; name: string; text: string }
  /**
   * Clicks the button that opens the Mac's file window, and answers it with a file made up from the demo data. `what` says
   * what the file is, for shots.md. A ticket's scene file (scene-file.ts) can't have this step.
   */
  | { do: "giveFile"; button: string; what: string; file: (demo: DemoForFiles) => MadeUpFile }
  /** Waits for the text to show; the scene fails if it doesn't. `withinMs`: for one that comes only after a while. */
  | { do: "expectText"; text: string; withinMs?: number }
  /**
   * Holds the app's next run in this step (1-based) until a `release`. Bring In Receipts is held at this `receipt`, the
   * first when it isn't given. A ticket's scene file (scene-file.ts) can't give one.
   */
  | { do: "hold"; step: number; receipt?: number }
  | { do: "release" }
  /** A PNG of the whole page. */
  | { do: "shot"; name: string };

export interface Scene {
  name: string;
  setup: Setup;
  viewport: Viewport;
  steps: SceneStep[];
}

/**
 * Every scene, in the order sandbox:shots takes and numbers them. The order is the shots' file names, so a new
 * feature's scenes go at the end, in one line.
 */
export const SCENES: Scene[] = [
  ...MONTHS_SCENES,
  ...RUN_PANEL_SCENES,
  ...MONTHS_UNREADABLE_SCENES,
  ...AMAZON_SCENES,
  ...MONTH_STATUS_SCENES,
  ...CASH_SCENES,
  ...LIFETIME_SCENES,
  ...SETUP_SCENES,
  ...RUNS_SCENES,
  ...TWO_MACS_SCENES,
  ...REPORT_SCENES,
  ...STUCK_SCENES,
  ...SETTINGS_SCENES,
  ...MONTH_PAGE_SCENES,
  ...ITEM_SCENES,
  ...LINE_FORM_SCENES,
  ...RULES_SCENES,
  ...BANK_IMPORT_SCENES,
  ...SEND_AGAIN_SCENES,
  ...RECEIPT_SCENES,
  ...YEARS_SCENES,
  ...FORM_SCENES,
  ...BRING_IN_SCENES,
  ...FINISHED_YEAR_SCENES,
  ...RULE_OFFER_SCENES,
  ...CASH_RECEIPT_SCENES,
  ...CASH_WAITING_SCENES,
];

/**
 * What breaks the rules every scene keeps, listed or a ticket's (scene-file.ts): it opens the app first, waits for
 * text before every shot, so a shot is never of a screen still loading, releases every hold after it, and ends in
 * a shot. Empty when it keeps them.
 */
export function sceneProblems(scene: Scene): string[] {
  const problems: string[] = [];
  const { steps } = scene;
  if (steps[0]?.do !== "open") problems.push(`${scene.name} doesn't open the app first.`);
  if (steps.at(-1)?.do !== "shot") problems.push(`${scene.name} doesn't end in a shot.`);
  steps.forEach((step, i) => {
    if (step.do === "shot" && steps[i - 1]?.do !== "expectText")
      problems.push(`${scene.name} takes the shot ${step.name} without waiting for text first.`);
  });
  const holds = steps.flatMap((s, i) => (s.do === "hold" ? [i] : []));
  const releases = steps.flatMap((s, i) => (s.do === "release" ? [i] : []));
  if (holds.length !== releases.length || holds.some((h, n) => releases[n]! < h))
    problems.push(`${scene.name} doesn't release each hold after it.`);
  return problems;
}

/** Each shot's PNG file name, numbered across the run in scene order: "01-months.png". */
export function shotFiles(scenes: readonly Scene[]): string[] {
  const names = scenes.flatMap((s) => s.steps.flatMap((step) => (step.do === "shot" ? [step.name] : [])));
  return names.map((name, i) => `${String(i + 1).padStart(2, "0")}-${name}.png`);
}

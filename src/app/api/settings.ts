// The Settings page: the program's settings as the app reads them. Re-exported by src/app/api.ts. Every string is ready
// to show; a file's ID is only in its link's address.

import type { Refused } from "./problems";

/** What a setting says. */
export type SettingValue =
  /** `figure`: an amount, a number of days, card digits or a format, which a screen sets in figures. */
  | { kind: "text"; text: string; figure: boolean }
  /** The Drive file the setting names. */
  | { kind: "link"; url: string }
  /** Left blank in the Settings tab, and the app has no value for it from elsewhere. */
  | { kind: "not-set" }
  /** One of `toFix` says why. */
  | { kind: "needs-fixing" };

export interface SettingView {
  /** As the Settings tab names it. */
  name: string;
  value: SettingValue;
}

/**
 * GET /api/settings: every setting, in the order set-up writes the tab, from the read every other route goes by;
 * `?read=again` reads the tab first. A 502 (SettingsUnread) when the tab couldn't be read at all.
 */
export interface SettingsView {
  /** The app's version. */
  version: string;
  /** The sheet the app works on; null while the setting that says so needs fixing. */
  sheet: "finance sheet" | "test copy" | null;
  settings: SettingView[];
  /** What to fix, each a sentence that names its setting or the Finance sheets tab. Empty when both are in order. */
  toFix: string[];
  /**
   * Why runs can't start: the settings to fix, or a shared drive that Google couldn't check. `message` says it in a
   * sentence. Null when all is well.
   */
  problem: { message: string; problemId: string } | null;
}

/** GET /api/settings when no setting could be read. */
export interface SettingsUnread extends Refused {
  version: string;
}

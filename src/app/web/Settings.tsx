// The Settings page: the program's settings as the app reads them, one list to read down under a few headings, with what
// needs fixing first. It draws what settings-view.ts says and decides nothing itself. No button here writes a setting. Last,
// in the installed app, support's way to another tool spreadsheet (setup-view.ts), also while no setting can be read.

import { type ReactNode, useId } from "react";
import { SETTING_SECTIONS, type SettingRow, SETTINGS_WORDS, type SettingsPageView } from "./settings-view";
import type { SetupScreenView } from "./setup-view";
import { StuckPanel, type StuckPanelLinks } from "./StuckPanel";
import { useSettings } from "./useSettings";
import type { Setup } from "./useSetup";

interface PageSection {
  heading: string;
  /** What stands under the heading; null leaves the heading out too. */
  content: (view: SettingsPageView) => ReactNode;
}

/** The page's sections, in order: each heading's settings. A section of another kind, such as a sign-in, is one line here. */
const SECTIONS: readonly PageSection[] = [
  ...SETTING_SECTIONS.map(({ heading }) => ({
    heading,
    content: ({ settings }: SettingsPageView) => settings && <Rows rows={settings[heading]} />,
  })),
];

interface SettingsProps {
  links: StuckPanelLinks;
  setup: Setup;
  /** Updates that don't come (lifetime-view.ts). */
  updateFailed: string | null;
  children?: ReactNode;
}

export function Settings({ links, setup, updateFailed, children }: SettingsProps) {
  const { change } = setup.view;
  const { view, readAgain } = useSettings();
  const { app, loading, notice, stuck } = view;

  return (
    <main className="main stack-lg settings-page">
      <div className="page-head">
        <div>
          <h1 className="title">{SETTINGS_WORDS.title}</h1>
          <p className="lede">{SETTINGS_WORDS.lede}</p>
          {app && <p className="settings-app">{app}</p>}
          {updateFailed && <p className="settings-app">{updateFailed}</p>}
        </div>
        <div className="settings-read">
          <button type="button" className="btn btn--secondary" onClick={readAgain}>
            {SETTINGS_WORDS.readAgain}
          </button>
          <span className="muted-note" role="status">
            {loading}
          </span>
        </div>
      </div>

      {children}

      {notice && <Notice notice={notice} />}
      <StuckPanel {...stuck} links={links} level={notice?.heading ? 3 : 2} />

      <div className="settings-sections">
        {SECTIONS.map(({ heading, content }) => {
          const body = content(view);
          return body && <Section key={heading} heading={heading} body={body} />;
        })}
        {change && (
          <Section
            heading={change.heading}
            body={<ChangeTool change={change} onPress={() => setup.press("change")} />}
          />
        )}
      </div>
    </main>
  );
}

function Notice({ notice: { heading, sentences } }: { notice: NonNullable<SettingsPageView["notice"]> }) {
  return (
    <div className="notice settings-notice" role="alert">
      {heading && <h2>{heading}</h2>}
      {sentences.map((sentence) => (
        <p key={sentence}>{sentence}</p>
      ))}
    </div>
  );
}

function ChangeTool({ change, onPress }: { change: NonNullable<SetupScreenView["change"]>; onPress: () => void }) {
  const { text, button, problem } = change;
  return (
    <div className="settings-change">
      <p>{text}</p>
      {problem && (
        <p className="notice" role="alert">
          {problem}
        </p>
      )}
      <button type="button" className="btn btn--secondary" disabled={button.disabled} onClick={onPress}>
        {button.label}
      </button>
    </div>
  );
}

function Section({ heading, body }: { heading: string; body: ReactNode }) {
  const id = useId();
  return (
    <section className="settings-section" aria-labelledby={id}>
      <h2 id={id}>{heading}</h2>
      {body}
    </section>
  );
}

function Rows({ rows }: { rows: readonly SettingRow[] }) {
  return (
    <dl className="settings-rows">
      {rows.map((row) => (
        <Row key={row.name} row={row} />
      ))}
    </dl>
  );
}

const LOOKS = { words: undefined, figure: "data", blank: "muted", wrong: "settings-wrong" } as const;

function Row({ row: { name, value } }: { row: SettingRow }) {
  const id = useId();
  return (
    <div>
      <dt id={id}>{name}</dt>
      <dd>
        {"link" in value ? (
          // More than one link is named Open: its setting says which it is.
          <a className="link" href={value.link} target="_blank" rel="noreferrer" aria-describedby={id}>
            {SETTINGS_WORDS.open}
          </a>
        ) : (
          <span className={LOOKS[value.look]}>{value.text}</span>
        )}
      </dd>
    </div>
  );
}

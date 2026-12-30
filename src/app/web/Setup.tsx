// First run's screen: one card at a time, in place of the screens until Google takes this Mac's sign-in and a
// tool spreadsheet is picked. It draws what setup-view.ts says and decides nothing itself.

import type { Setup as SetupHook } from "./useSetup";
import { LINK } from "./setup-view";

export function Setup({ setup }: { setup: SetupHook }) {
  const { screen } = setup.view;
  if (screen === null) return null;
  const { pick } = screen;
  return (
    <main className="setup">
      <section className="card setup__card" aria-labelledby="setup-title">
        <span className="crest-mark" aria-hidden="true">
          ACU
        </span>
        <h1 className="card-title" id="setup-title">
          {screen.title}
        </h1>
        {screen.text.map((line) => (
          <p key={line}>{line}</p>
        ))}
        {screen.signInLink && (
          <p>
            <a className="link" href={screen.signInLink.url} target="_blank" rel="noreferrer">
              {screen.signInLink.label}
            </a>
          </p>
        )}
        {pick && (
          <fieldset className="setup__pick">
            <legend className="label">Tool spreadsheets</legend>
            {pick.reading && (
              <p className="muted" role="status">
                {pick.reading}
              </p>
            )}
            {pick.empty && <p className="muted">{pick.empty}</p>}
            {pick.choices.map((choice) => (
              <label key={choice.id} className="setup__choice">
                <input
                  type="radio"
                  name="tool-spreadsheet"
                  value={choice.id}
                  checked={choice.checked}
                  onChange={() => setup.select(choice.id)}
                />
                <span className="setup__choice-text">
                  <span>
                    {choice.name}
                    {choice.mark && <span className="tag tag--brass setup__mark">{choice.mark}</span>}
                  </span>
                  {choice.folder && <span className="muted-note">{choice.folder}</span>}
                </span>
              </label>
            ))}
            <label className="setup__choice">
              <input
                type="radio"
                name="tool-spreadsheet"
                value={LINK}
                checked={pick.link.checked}
                onChange={() => setup.select(LINK)}
              />
              <span className="setup__choice-text">{pick.link.label}</span>
            </label>
            <input
              className="input setup__link"
              type="url"
              aria-label={pick.link.label}
              placeholder={pick.link.placeholder}
              value={pick.link.value}
              onChange={(e) => setup.typeLink(e.target.value)}
            />
          </fieldset>
        )}
        {screen.problem && (
          <p className="notice setup__problem" role="alert">
            {screen.problem}
          </p>
        )}
        {screen.buttons.length > 0 && (
          <div className="setup__actions">
            {screen.buttons.map((b) => (
              <button
                key={b.action}
                type="button"
                className={`btn ${b.primary ? "btn--primary" : "btn--secondary"}`}
                disabled={b.disabled}
                onClick={() => setup.press(b.action)}
              >
                {b.label}
              </button>
            ))}
          </div>
        )}
      </section>
    </main>
  );
}

// Undo on the Runs screen: the button that opens one, the open undo with its preview, confirm and result, and Undo Last
// Run at the top of the page while it goes and once it has ended. It draws what runs-view.ts and undo-view.ts say and
// decides nothing itself.

import { type RefObject, useEffect, useId, useRef } from "react";
import { RunFollowed } from "./RunPanel";
import { RUNS_WORDS, type RunsView, type UndoButton } from "./runs-view";
import { StuckPanel, type StuckPanelLinks } from "./StuckPanel";
import type { ChangeList, UndoFocus, UndoPanel } from "./undo-view";
import type { RunsForUndo, UndoClicks } from "./useRunHistory";

export type UndoPlaces = Record<UndoFocus, RefObject<HTMLElement | null>>;

/** Moves the focus where the view says, once each time it says so, and not for a move from before the page was opened. */
export function useUndoFocus(focus: { n: number; at: UndoFocus } | null): UndoPlaces {
  const places = useRef<UndoPlaces>({
    panel: { current: null },
    result: { current: null },
    run: { current: null },
    opener: { current: null },
    home: { current: null },
  });
  const n = focus?.n;
  const at = focus?.at;
  const moved = useRef(n);
  useEffect(() => {
    if (n === undefined || at === undefined || n === moved.current) return;
    moved.current = n;
    places.current[at].current?.focus();
  }, [n, at]);
  return places.current;
}

/** What every undo on the page gets. */
export interface UndoParts {
  clicks: UndoClicks;
  places: UndoPlaces;
  links: StuckPanelLinks;
}

/** Opens an undo's preview. In a table it reads as a link, as the table's other buttons do. */
export function OpenUndo({ button, quiet, parts }: { button: UndoButton; quiet?: boolean; parts: UndoParts }) {
  return (
    <button
      type="button"
      className={quiet ? "link link-button undo-link" : "btn btn--secondary"}
      aria-label={button.name}
      aria-describedby={button.describedBy ?? undefined}
      disabled={button.disabled}
      ref={button.returns ? (parts.places.opener as RefObject<HTMLButtonElement | null>) : undefined}
      onClick={() => parts.clicks.open(button)}
    >
      {button.label}
    </button>
  );
}

/** The open undo: what it looks for, what it would do and the confirm, or what it did. */
export function UndoBox({ panel, parts }: { panel: UndoPanel; parts: UndoParts }) {
  const { clicks, places, links } = parts;
  const headingId = useId();
  return (
    <section className="undo-box" aria-labelledby={headingId}>
      <h3 id={headingId} className="undo-box__title" tabIndex={-1} ref={places.panel as RefObject<HTMLHeadingElement>}>
        {panel.title}
      </h3>
      {panel.changed && (
        <p className="notice" role="alert">
          {panel.changed}
        </p>
      )}
      {panel.run && <p className="muted-note">{panel.run}</p>}
      {panel.notes.map((note) => (
        <p key={note}>{note}</p>
      ))}
      {panel.problem && (
        <>
          <p className="notice" role="alert">
            {panel.problem.message}
          </p>
          <StuckPanel problemId={panel.problem.problemId} said={panel.problem.message} links={links} retry level={3} />
        </>
      )}
      {panel.nothing && <p>{panel.nothing}</p>}
      {panel.result && (
        <p className="undo-box__result" tabIndex={-1} ref={places.result as RefObject<HTMLParagraphElement>}>
          {panel.result}
        </p>
      )}
      <ChangeLists lists={panel.lists} />
      {/* The page's status line says it to a screen reader. */}
      {panel.progress && (
        <p className="muted" aria-hidden="true">
          {panel.progress}
        </p>
      )}
      <div className="run-actions undo-box__actions">
        {panel.problem?.tryAgain && (
          <button type="button" className="btn btn--primary" onClick={() => clicks.again(panel)}>
            {panel.problem.tryAgain}
          </button>
        )}
        {panel.confirm && (
          <button
            type="button"
            className="btn btn--primary"
            disabled={panel.confirm.disabled}
            aria-disabled={panel.confirm.saving || undefined}
            onClick={clicks.confirm}
          >
            {panel.confirm.label}
          </button>
        )}
        <button
          type="button"
          className="btn btn--secondary"
          aria-disabled={panel.cancel.saving || undefined}
          onClick={() => clicks.cancel(panel)}
        >
          {panel.cancel.label}
        </button>
      </div>
    </section>
  );
}

/** What an undo puts back, keeps or missed, each under its heading. */
export function ChangeLists({ lists }: { lists: ChangeList[] }) {
  return lists.map(({ heading, lines }) => (
    <div key={heading} className="undo-list">
      <h4 className="undo-list__heading">{heading}</h4>
      <ul>
        {lines.map(({ what, note }, i) => (
          <li key={i}>
            {what}
            {note && <span className="month-note">{note}</span>}
          </li>
        ))}
      </ul>
    </div>
  ));
}

/** At the top of the page: Undo Last Run as any run, with Stop, its end and what is left to finish. */
export function UndoRunCard({
  undoRun,
  runs,
  parts,
}: {
  undoRun: NonNullable<RunsView["undoRun"]>;
  runs: RunsForUndo;
  parts: UndoParts;
}) {
  const { undo: view, stop } = runs;
  const { links, places } = parts;
  const refused = view.stuck?.under === "notice" ? view.stuck.problemId : null;
  return (
    <section className="card" aria-labelledby="undo-run-h">
      <div className="card__head">
        <h2
          id="undo-run-h"
          className="card-title undo-run__title"
          tabIndex={-1}
          ref={places.run as RefObject<HTMLHeadingElement>}
        >
          {RUNS_WORDS.undoRun}
        </h2>
      </div>
      {undoRun.stopped && <p>{undoRun.stopped}</p>}
      {view.notice && (
        <p className="notice" role="alert">
          {view.notice}
        </p>
      )}
      <StuckPanel problemId={refused} said={view.notice} links={links} level={3} />
      <RunFollowed view={view} done="Steps done" links={links} />
      {view.stop.shown && (
        <div className="run-actions undo-run__actions">
          <button type="button" className="btn btn--secondary" disabled={view.stop.disabled} onClick={stop}>
            {view.stop.label}
          </button>
        </div>
      )}
      {undoRun.finish && (
        <div className="run-actions undo-run__actions">
          <OpenUndo button={undoRun.finish} parts={parts} />
        </div>
      )}
      {undoRun.panel && <UndoBox panel={undoRun.panel} parts={parts} />}
    </section>
  );
}

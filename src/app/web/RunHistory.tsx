// The Runs screen: the last run, open, and Run History, one line for each run or change, which opens to its changes.
// The last run and each change have their undo, in place. A log that can't be read shows the stuck panel. It draws what
// runs-view.ts says and decides nothing itself. No button here writes but an undo's confirm.

import { Fragment, type ReactNode, type RefObject } from "react";
import {
  type ChangeRow,
  type EntryLine,
  type HistoryRow,
  HOME_LAST,
  HOME_TITLE,
  NO_UNDO_ID,
  type Problem,
  RUNS_WORDS,
  UNDO_REASON_ID,
} from "./runs-view";
import { StuckPanel, type StuckPanelLinks } from "./StuckPanel";
import { OpenUndo, UndoBox, type UndoParts, UndoRunCard, useUndoFocus } from "./Undo";
import { type KeptRuns, type RunsForUndo, useRunHistory } from "./useRunHistory";

/** The one tag tint that isn't a month state's: olive reads as Done, blue as Waiting and leather as Needs You. */
const TAG = "tag tag--brass";

export interface RunHistoryProps {
  readCount: number;
  runs: RunsForUndo;
  /** Kept by the app's shell. */
  kept: KeptRuns;
  links: StuckPanelLinks;
  children?: ReactNode;
}

export function RunHistory({ readCount, runs, kept, links, children }: RunHistoryProps) {
  const read = useRunHistory(readCount, runs, kept);
  const { view, undo, readAgain, readEarlier, press, readChangesAgain, pressGroup } = read;
  const { last, history, earlier } = view;
  const { entryColumns } = RUNS_WORDS;
  const places = useUndoFocus(view.focus);
  const parts: UndoParts = { clicks: undo, places, links };
  /** For the one the focus comes home to. */
  const homeAt = <T extends HTMLElement>(place: string) =>
    view.focus?.home === place ? (places.home as RefObject<T | null>) : undefined;

  return (
    <main className="main stack-lg">
      <div className="page-head">
        <div>
          <h1 className="title undo-home" tabIndex={-1} ref={homeAt<HTMLHeadingElement>(HOME_TITLE)}>
            {RUNS_WORDS.title}
          </h1>
          <p className="lede">{RUNS_WORDS.lede}</p>
        </div>
      </div>

      {children}

      {/* Always there, so a screen reader says what changes in it. */}
      <p className="only-spoken" role="status">
        {view.undoStatus}
      </p>
      {view.undoReason && (
        <p id={UNDO_REASON_ID} className="notice">
          {view.undoReason}
        </p>
      )}
      {view.undoRun && <UndoRunCard undoRun={view.undoRun} runs={runs} parts={parts} />}
      {view.loosePanel && (
        <div className="card">
          <UndoBox panel={view.loosePanel} parts={parts} />
        </div>
      )}

      {view.loading && (
        <p className="muted" role="status">
          {view.loading}
        </p>
      )}
      {view.problem && <ProblemNotice problem={view.problem} onTryAgain={readAgain} links={links} level={2} />}
      {view.empty && <p className="muted">{view.empty}</p>}
      {view.nothingToUndo && <p className="muted">{view.nothingToUndo}</p>}

      {last && (
        <section className="card card--brass" aria-labelledby="last-run-h">
          <div className="card__head">
            <div>
              <h2 id="last-run-h" className="label undo-home" tabIndex={-1} ref={homeAt<HTMLHeadingElement>(HOME_LAST)}>
                {RUNS_WORDS.lastRun}
              </h2>
              <span className="card-title">{last.what}</span> <Tags entry={last} />
            </div>
            <span className="amt muted">{last.when}</span>
          </div>
          {last.later && <p className="muted">{last.later}</p>}
          <p>{last.result && <Result result={last.result} />}</p>
          <p className="muted-note">{last.who}</p>
          {last.undo && (
            <div className="run-actions">
              <OpenUndo button={last.undo} parts={parts} />
            </div>
          )}
          {last.noUndo && (
            <p id={NO_UNDO_ID} className="muted-note">
              {last.noUndo}
            </p>
          )}
          {last.panel && <UndoBox panel={last.panel} parts={parts} />}
          <Changes rows={last.rows} onGroup={pressGroup} parts={parts} />
        </section>
      )}

      {history.length > 0 && (
        <section className="card" aria-labelledby="run-history-h">
          <div className="card__head">
            <h2 id="run-history-h" className="card-title">
              {RUNS_WORDS.history}
            </h2>
            <span className="muted-note">{RUNS_WORDS.historyHint}</span>
          </div>
          <table className="table table--stack">
            <thead>
              <tr>
                <th>{entryColumns.what}</th>
                <th>{entryColumns.when}</th>
                <th>{entryColumns.result}</th>
              </tr>
            </thead>
            <tbody>
              {history.map((row) => (
                <Fragment key={row.id}>
                  {/* The whole line takes the click. The button is for the keyboard, and its click comes up to the line. */}
                  <tr onClick={() => press(row.id)}>
                    <td data-label={entryColumns.what}>
                      <span>
                        <button
                          type="button"
                          className="link link-button"
                          aria-expanded={row.open}
                          ref={homeAt<HTMLButtonElement>(row.id)}
                        >
                          {row.what}
                        </button>{" "}
                        <Tags entry={row} />
                      </span>
                    </td>
                    <td data-label={entryColumns.when}>
                      <span className="amt">{row.when}</span>
                    </td>
                    <td data-label={row.result ? entryColumns.result : undefined}>
                      {row.result && <Result result={row.result} />}
                    </td>
                  </tr>
                  {row.details && (
                    <tr className="run-details">
                      <td colSpan={3}>
                        <Details
                          details={row.details}
                          onTryAgain={() => readChangesAgain(row.id)}
                          onGroup={pressGroup}
                          parts={parts}
                        />
                      </td>
                    </tr>
                  )}
                </Fragment>
              ))}
            </tbody>
          </table>
          {earlier?.problem && (
            <p className="notice" role="alert">
              {earlier.problem}
            </p>
          )}
          {earlier && (
            <StuckPanel
              problemId={earlier.problemId}
              besides={[earlier.beside]}
              said={earlier.problem}
              links={links}
              retry={earlier.retry}
              level={3}
            />
          )}
          {earlier && (
            <p>
              <button
                type="button"
                className="btn btn--secondary"
                disabled={earlier.disabled}
                onClick={() => readEarlier(earlier.before)}
              >
                {earlier.label}
              </button>
            </p>
          )}
        </section>
      )}

      {view.logUrl && (
        <p>
          <a className="link link--arrow" href={view.logUrl} target="_blank" rel="noreferrer">
            {RUNS_WORDS.openLog}
          </a>
        </p>
      )}
    </main>
  );
}

function Tags({ entry }: { entry: EntryLine }) {
  return entry.tags.map((tag) => (
    <Fragment key={tag}>
      <span className={TAG}>{tag}</span>{" "}
    </Fragment>
  ));
}

function Result({ result }: { result: NonNullable<EntryLine["result"]> }) {
  return <span className={result.muted ? "muted" : undefined}>{result.text}</span>;
}

interface ProblemNoticeProps {
  problem: Problem;
  onTryAgain: () => void;
  links: StuckPanelLinks;
  level: 2 | 3;
}

function ProblemNotice({ problem, onTryAgain, links, level }: ProblemNoticeProps) {
  return (
    <div>
      <p className="notice" role="alert">
        {problem.message}
      </p>
      <StuckPanel
        problemId={problem.problemId}
        said={problem.message}
        links={links}
        retry={problem.retry}
        level={level}
      />
      {problem.tryAgain && (
        <button type="button" className="btn btn--secondary" onClick={onTryAgain}>
          {problem.tryAgain}
        </button>
      )}
    </div>
  );
}

/** An opened line of Run History: who made it, and its changes. */
function Details({
  details,
  onTryAgain,
  onGroup,
  parts,
}: {
  details: NonNullable<HistoryRow["details"]>;
  onTryAgain: () => void;
  onGroup: ChangesProps["onGroup"];
  parts: UndoParts;
}) {
  return (
    <div>
      <p className="muted-note">{details.who}</p>
      {details.loading && (
        <p className="muted" role="status">
          {details.loading}
        </p>
      )}
      {details.problem && (
        <ProblemNotice problem={details.problem} onTryAgain={onTryAgain} links={parts.links} level={3} />
      )}
      {details.nothing && <p className="muted">{details.nothing}</p>}
      {details.noUndo && <p className="muted-note">{details.noUndo}</p>}
      <Changes rows={details.rows} onGroup={onGroup} parts={parts} />
    </div>
  );
}

interface ChangesProps {
  rows: ChangeRow[];
  onGroup: (group: { key: string; place: string }) => void;
  parts: UndoParts;
}

/** A run's changes, with a line for each group that Show opens in place, and an open undo under its change. */
function Changes({ rows, onGroup, parts }: ChangesProps) {
  const { changeColumns } = RUNS_WORDS;
  if (rows.length === 0) return null;
  return (
    <table className="table table--stack">
      <thead>
        <tr>
          <th>{changeColumns.time}</th>
          <th>{changeColumns.what}</th>
          <th>{changeColumns.why}</th>
          <th>
            <span className="only-spoken">{changeColumns.undo}</span>
          </th>
        </tr>
      </thead>
      <tbody>
        {rows.map((row, i) =>
          row.kind === "more" ? (
            <tr key={i}>
              <td />
              <td colSpan={3}>
                <span>
                  {row.words}{" "}
                  <button
                    type="button"
                    className="link link-button"
                    aria-expanded={row.open}
                    onClick={() => onGroup(row)}
                  >
                    {row.label}
                  </button>
                </span>
              </td>
            </tr>
          ) : (
            <Fragment key={i}>
              <tr>
                <td data-label={changeColumns.time}>
                  <span className="amt">{row.time}</span>
                </td>
                <td data-label={changeColumns.what}>
                  <span>
                    {row.what} {row.undone && <span className={TAG}>{row.undone.tag}</span>}
                  </span>
                </td>
                <td data-label={changeColumns.why}>
                  <span>
                    {row.why}
                    {row.undone && <span className="month-note">{row.undone.when}</span>}
                    {row.noUndo && <span className="month-note">{row.noUndo}</span>}
                  </span>
                </td>
                <td className="undo-cell">{row.undo && <OpenUndo button={row.undo} quiet parts={parts} />}</td>
              </tr>
              {row.panel && (
                <tr className="run-details">
                  <td colSpan={4}>
                    <UndoBox panel={row.panel} parts={parts} />
                  </td>
                </tr>
              )}
            </Fragment>
          ),
        )}
      </tbody>
    </table>
  );
}

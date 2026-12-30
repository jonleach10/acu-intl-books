// The Bank Import screen: choose the bank's file, see what it would add, import it, and follow the import to its end. When
// an earlier import stopped, that one is finished here first. It draws what bank-import-view.ts says and decides nothing
// itself. Only the click on Import, or on Finish the Last Import, changes anything.

import { type MouseEvent, type ReactNode, type Ref, useEffect, useRef } from "react";
import {
  type FileView,
  IMPORT_REASON_ID,
  IMPORT_WORDS,
  type ImportScreen,
  type RowView,
  type SendView,
} from "./bank-import-view";
import { RunFollowed } from "./RunPanel";
import { StuckPanel, type StuckPanelLinks } from "./StuckPanel";
import { type BankImport as Import, type KeptImport, type RunsForImport, useBankImport } from "./useBankImport";

export interface BankImportProps {
  runs: RunsForImport;
  /** Kept by the app's shell. */
  kept: KeptImport;
  links: StuckPanelLinks;
  /** A click on a link to another page, with its address. */
  onGo: (event: MouseEvent, address: string) => void;
  children?: ReactNode;
}

export function BankImport({ runs, kept, links, onGo, children }: BankImportProps) {
  const read = useBankImport(kept, runs);
  const { view } = read;
  const heading = useHeadingFocus(view.moves);
  const input = useRef<HTMLInputElement>(null);
  const parts: Parts = { heading, links, read, pick: () => input.current?.click() };

  return (
    <main className="main stack-lg import-page">
      <div className="page-head">
        <div>
          <h1 className="title">{IMPORT_WORDS.title}</h1>
          <p className="lede">{IMPORT_WORDS.lede}</p>
        </div>
      </div>

      {children}

      <input
        ref={input}
        type="file"
        accept=".csv,text/csv"
        aria-label={IMPORT_WORDS.file}
        hidden
        onChange={(event) => {
          const [chosen] = event.target.files ?? [];
          // So that the same file can be chosen again.
          event.target.value = "";
          if (chosen) read.choose(chosen);
        }}
      />
      {/* Always there, so a screen reader says what changes in it. */}
      <p className="only-spoken" role="status">
        {view.status}
      </p>
      <Screen screen={view.screen} runs={runs} onGo={onGo} parts={parts} />
    </main>
  );
}

/** What every state of the screen gets. */
interface Parts {
  heading: Ref<HTMLHeadingElement>;
  links: StuckPanelLinks;
  read: Import;
  /** Opens the Mac's own file window. */
  pick: () => void;
}

/** Moves the focus to the new heading when what is on screen gave way to it, and not when the page is opened. */
function useHeadingFocus(moves: number): Ref<HTMLHeadingElement> {
  const heading = useRef<HTMLHeadingElement>(null);
  const moved = useRef(moves);
  useEffect(() => {
    if (moves === moved.current) return;
    moved.current = moves;
    heading.current?.focus();
  }, [moves]);
  return heading;
}

function Screen({
  screen,
  runs,
  onGo,
  parts,
}: Pick<BankImportProps, "runs" | "onGo"> & { screen: ImportScreen; parts: Parts }) {
  switch (screen.at) {
    case "choose":
    case "checking":
      return <Choose checking={screen.at === "checking" ? screen.words : null} parts={parts} />;
    case "stuck":
      return <Stuck screen={screen} parts={parts} />;
    case "preview":
      return <Preview screen={screen} parts={parts} />;
    case "nothing":
      return <Nothing screen={screen} parts={parts} />;
    case "unfinished":
      return <Unfinished screen={screen} parts={parts} />;
    case "run":
      return <ImportRun screen={screen} runs={runs} onGo={onGo} parts={parts} />;
  }
}

function Choose({ checking, parts: { heading, read, pick } }: { checking: string | null; parts: Parts }) {
  return (
    <section className="card" aria-labelledby="import-h">
      <h2 id="import-h" className="card-title import-title" tabIndex={-1} ref={heading}>
        {IMPORT_WORDS.chooseTitle}
      </h2>
      <ol className="import-how">
        {IMPORT_WORDS.how.map(({ heading: step, text }) => (
          <li key={step}>
            <h3 className="label">{step}</h3>
            <p>{text}</p>
          </li>
        ))}
      </ol>
      <div className="run-actions import-actions">
        {checking === null ? (
          <button type="button" className="btn btn--primary" onClick={pick}>
            {IMPORT_WORDS.choose}
          </button>
        ) : (
          <>
            {/* The page's status line says it to a screen reader. */}
            <span className="muted" aria-hidden="true">
              {checking}
            </span>
            <button type="button" className="btn btn--secondary" onClick={read.cancel}>
              {IMPORT_WORDS.cancel}
            </button>
          </>
        )}
      </div>
    </section>
  );
}

function Stuck({
  screen,
  parts: { heading, links, read, pick },
}: {
  screen: Extract<ImportScreen, { at: "stuck" }>;
  parts: Parts;
}) {
  const { title, message, problemId, tryAgain, support } = screen;
  return (
    <section className="card" aria-labelledby="import-h">
      <div className="card__head">
        <h2 id="import-h" className="card-title import-title" tabIndex={-1} ref={heading}>
          {title}
        </h2>
      </div>
      <p className="notice" role="alert">
        {message}
      </p>
      <StuckPanel problemId={problemId} said={message} links={links} retry={tryAgain !== null} level={3} />
      {support && (
        <p className="report-contact import-support">
          <span className="label">{IMPORT_WORDS.support}</span> {support.name && <span>{support.name}</span>}{" "}
          {support.email && <span>{support.email}</span>}
        </p>
      )}
      <div className="run-actions import-actions">
        {tryAgain && (
          <button type="button" className="btn btn--primary" onClick={read.again}>
            {tryAgain}
          </button>
        )}
        <button type="button" className={`btn ${tryAgain ? "btn--secondary" : "btn--primary"}`} onClick={pick}>
          {IMPORT_WORDS.chooseAnother}
        </button>
      </div>
    </section>
  );
}

/** Which file it is, in the page's one brass frame: the thing to be sure of before anything is imported. */
function TheFile({ file, heading, children }: { file: FileView; heading: Parts["heading"]; children?: ReactNode }) {
  return (
    <section className="card card--brass import-file" aria-labelledby="import-h">
      <h2 id="import-h" className="label import-title" tabIndex={-1} ref={heading}>
        {IMPORT_WORDS.file}
      </h2>
      <p className="card-title import-file__name">{file.name}</p>
      <p className="import-file__facts">
        <span>{file.dates}</span> <span>{file.account}</span>
      </p>
      {children}
    </section>
  );
}

function Notes({ title, notes }: { title: string; notes: string[] }) {
  if (notes.length === 0) return null;
  return (
    <section aria-labelledby="import-notes-h">
      <h2 id="import-notes-h" className="label slips__head">
        {title}
      </h2>
      <ul className="import-notes">
        {notes.map((note, i) => (
          <li key={i}>{note}</li>
        ))}
      </ul>
    </section>
  );
}

function Nothing({ screen, parts }: { screen: Extract<ImportScreen, { at: "nothing" }>; parts: Parts }) {
  const { changed, keep } = screen;
  return (
    <>
      <Changed words={changed} />
      <TheFile file={screen.file} heading={parts.heading}>
        <p className="import-file__says">{screen.says}</p>
        {screen.kept && <p className="import-file__kept">{screen.kept}</p>}
        {keep && <Refused refused={keep.refused} links={parts.links} />}
        {keep && <Reason reason={keep.reason} />}
        <div className="run-actions import-actions">
          {keep && <Send send={keep} read={parts.read} />}
          <button
            type="button"
            className={`btn ${keep ? "btn--secondary" : "btn--primary"}`}
            aria-disabled={keep?.saving || undefined}
            onClick={keep?.saving ? undefined : parts.pick}
          >
            {IMPORT_WORDS.chooseAnother}
          </button>
        </div>
      </TheFile>
      <Notes title={IMPORT_WORDS.notesNothing} notes={screen.notes} />
    </>
  );
}

/** This preview took the place of the one that was confirmed. */
function Changed({ words }: { words: string | null }) {
  if (words === null) return null;
  return (
    <p className="notice" role="alert">
      {words}
    </p>
  );
}

/** Why the last click started nothing. */
function Refused({ refused, links }: { refused: SendView["refused"]; links: StuckPanelLinks }) {
  if (refused === null) return null;
  return (
    <div className="import-refused">
      <p className="notice" role="alert">
        {refused.message}
      </p>
      <StuckPanel problemId={refused.problemId} said={refused.message} links={links} retry level={3} />
    </div>
  );
}

function Reason({ reason }: { reason: string | null }) {
  if (reason === null) return null;
  return (
    <p id={IMPORT_REASON_ID} className="import-reason">
      {reason}
    </p>
  );
}

/** The button that sends the file. `about`: the ID of what it says beside it. */
function Send({ send, read, about = null }: { send: SendView; read: Import; about?: string | null }) {
  return (
    <>
      {send.progress && (
        <span className="muted" aria-hidden="true">
          {send.progress}
        </span>
      )}
      <button
        type="button"
        className="btn btn--primary"
        disabled={send.disabled}
        aria-disabled={send.saving || undefined}
        aria-describedby={[about, send.describedBy].filter((id) => id !== null).join(" ") || undefined}
        onClick={read.confirm}
      >
        {send.label}
      </button>
    </>
  );
}

function Preview({ screen, parts }: { screen: Extract<ImportScreen, { at: "preview" }>; parts: Parts }) {
  const { file, changed, tiles, notes, rows } = screen;
  return (
    <>
      <Changed words={changed} />
      <TheFile file={file} heading={parts.heading} />
      <div className="counts">
        {tiles.map(({ label, value, note }) => (
          <div key={label} className="card count">
            <span className="label">{label}</span>
            <span className="stat__value">{value}</span>
            {note !== "" && <span className="note">{note}</span>}
          </div>
        ))}
      </div>
      <Notes title={IMPORT_WORDS.notes} notes={notes} />
      <Rows rows={rows} />
      <Confirm send={screen.confirm} words={IMPORT_WORDS.noUndo} also={screen.confirm.also} parts={parts} />
    </>
  );
}

/** An earlier import that stopped: what became of its rows, the ones to look for, and the button that finishes it. */
function Unfinished({ screen, parts }: { screen: Extract<ImportScreen, { at: "unfinished" }>; parts: Parts }) {
  const { finish: words } = IMPORT_WORDS;
  const { changed, imports, look, finish } = screen;
  return (
    <>
      <Changed words={changed} />
      <section className="card card--brass import-file" aria-labelledby="import-h">
        <h2 id="import-h" className="card-title import-title" tabIndex={-1} ref={parts.heading}>
          {words.title}
        </h2>
        <p className="import-file__kept">{words.says}</p>
        {imports.map(({ key, heading, months }) => (
          <div key={key} className="import-stopped">
            <h3 className="label">{heading}</h3>
            <ul className="import-notes">
              {months.map(({ name, effect }) => (
                <li key={name}>
                  {name}: {effect}
                </li>
              ))}
            </ul>
          </div>
        ))}
      </section>
      {look.length > 0 && (
        <section aria-labelledby="import-look-h">
          <h2 id="import-look-h" className="label slips__head">
            {words.look}
          </h2>
          <p className="import-look">{words.lookText}</p>
          <ul className="import-notes">
            {look.map(({ key, month, date, amount }) => (
              <li key={key}>
                <span className="amt">{date}</span> <span className="amt">{amount}</span>{" "}
                <span className="muted">{month}</span>
              </li>
            ))}
          </ul>
        </section>
      )}
      <Confirm send={finish} words={words.also} also={null} parts={parts} />
    </>
  );
}

/** The new rows, on the paper a month's bank lines are on. */
function Rows({ rows }: { rows: RowView[] }) {
  const { columns } = IMPORT_WORDS;
  return (
    <section className="import-rows" aria-labelledby="import-rows-h">
      <h2 id="import-rows-h" className="label slips__head">
        {IMPORT_WORDS.rows}
      </h2>
      <div className="card ledger">
        <table className="table">
          <thead>
            <tr>
              <th className="ledger__date">{columns.date}</th>
              <th className="import-month">{columns.month}</th>
              <th className="ledger__line">{columns.vendor}</th>
              <th className="import-category">{columns.category}</th>
              <th className="num import-amount">{columns.amount}</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row.key}>
                <td className="ledger__date">
                  <CellHead words={columns.date} />
                  <span className="amt">{row.date}</span>
                </td>
                <td className="import-month muted">
                  <CellHead words={columns.month} />
                  {row.month}
                </td>
                <td className="ledger__line">
                  <CellHead words={columns.vendor} />
                  {row.vendor}
                </td>
                <td>
                  <CellHead words={columns.category} />
                  <span className={row.category.muted ? "muted" : undefined}>{row.category.text}</span>
                  {row.note && <span className="month-note">{row.note}</span>}
                </td>
                <td className="num ledger__amount import-amount">
                  <CellHead words={columns.amount} />
                  {row.amount}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

/** A cell's own head, shown and said where the window is too narrow for the columns' (app.css). */
function CellHead({ words }: { words: string }) {
  return (
    <>
      <span className="ledger__head">{words}</span>{" "}
    </>
  );
}

/** What the click does and can't undo, beside the button that does it. */
function Confirm({
  send,
  words,
  also,
  parts: { links, read },
}: {
  send: SendView;
  words: string;
  also: string | null;
  parts: Parts;
}) {
  return (
    <section className="import-confirm" aria-label={send.label}>
      <Refused refused={send.refused} links={links} />
      <div className="import-confirm__row">
        <div className="import-confirm__words">
          <p id="import-no-undo">{words}</p>
          {also && <p className="muted-note">{also}</p>}
          <Reason reason={send.reason} />
        </div>
        <div className="run-actions import-actions">
          <Send send={send} read={read} about="import-no-undo" />
          <button
            type="button"
            className="btn btn--secondary"
            aria-disabled={send.saving || undefined}
            onClick={read.cancel}
          >
            {IMPORT_WORDS.cancel}
          </button>
        </div>
      </div>
    </section>
  );
}

/** The import as any run, and what comes after it. */
function ImportRun({
  screen,
  runs,
  onGo,
  parts: { heading, links, pick },
}: Pick<BankImportProps, "runs" | "onGo"> & { screen: Extract<ImportScreen, { at: "run" }>; parts: Parts }) {
  const { importing } = runs;
  const lost = importing.stuck?.under === "notice" ? importing.stuck.problemId : null;
  return (
    <section className="card" aria-labelledby="import-h">
      <div className="card__head">
        <h2 id="import-h" className="card-title import-title" tabIndex={-1} ref={heading}>
          {screen.title}
        </h2>
      </div>
      {screen.notice && (
        <p className="notice" role="alert">
          {screen.notice}
        </p>
      )}
      <StuckPanel problemId={lost} said={screen.notice} links={links} level={3} />
      {screen.keepOpen && <p>{screen.keepOpen}</p>}
      <RunFollowed view={importing} done="Steps done" links={links} />
      {screen.next && (
        <div className="run-actions import-actions">
          {/* Also when an import didn't finish: the rows may be in, and Mark rows that need no receipt starts there. */}
          {screen.next === "months" && (
            <a className="btn btn--primary" href="/" onClick={(event) => onGo(event, "/")}>
              {IMPORT_WORDS.openMonths}
            </a>
          )}
          <button
            type="button"
            className={`btn ${screen.next === "months" ? "btn--secondary" : "btn--primary"}`}
            onClick={pick}
          >
            {IMPORT_WORDS.choose}
          </button>
        </div>
      )}
    </section>
  );
}

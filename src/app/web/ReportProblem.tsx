// Report a Problem: who support is, the problem the report is about and the admin's own words, then the report exactly
// as it will be saved, with Send to Support and Cancel, then where it is and the email draft, and the reports still on
// this Mac, with Send Again. It draws what report-view.ts says and decides nothing itself. The draft opens only when the
// admin clicks it: the app sends no email.

import { type Dispatch, type ReactNode, type RefObject, useEffect, useId, useLayoutEffect, useRef } from "react";
import {
  type FocusAt,
  type ListedReport,
  REPORT_WORDS,
  type ReportAction,
  type ReportState,
  type ReportView,
} from "./report-view";
import { type Report, useReport } from "./useReport";

interface PageProps {
  /** Kept by the app's shell. */
  state: ReportState;
  dispatch: Dispatch<ReportAction>;
  children?: ReactNode;
}

export interface ReportProblemProps extends PageProps {
  /** The problem in the page's address, which the stuck panel's link carries. */
  asked: string | null;
  /** The problem a stuck panel showed last. */
  met: string | null;
}

/** Opens the page, for the problem it is asked about, before anything is drawn. Each opening is a new page. */
export function ReportProblem({ asked, met, ...page }: ReportProblemProps) {
  const { state, dispatch } = page;
  useLayoutEffect(() => {
    dispatch({ type: "opened", asked, met });
    return () => dispatch({ type: "left" });
  }, [asked, met, dispatch]);
  return state.page === "open" ? <Page key={state.visit} {...page} /> : null;
}

function Page({ state, dispatch, children }: PageProps) {
  const report = useReport(state, dispatch);
  const { view } = report;
  const at = useFocus(view.focus);

  return (
    <main className="main stack-lg report-page">
      <div className="page-head">
        <div>
          <h1 className="title" tabIndex={-1} ref={at.title}>
            {REPORT_WORDS.title}
          </h1>
          <p className="lede">{REPORT_WORDS.lede}</p>
          {view.contact && <Contact contact={view.contact} />}
        </div>
      </div>

      {children}

      {view.problem && (
        <div>
          <p className="notice" role="alert">
            {view.problem.message}
          </p>
          <button type="button" className="btn btn--secondary" onClick={report.readAgain}>
            {view.problem.tryAgain}
          </button>
        </div>
      )}

      {view.form && <Form form={view.form} report={report} at={at} />}
      {/* Always there, so a screen reader says what changes in it. */}
      <p className="only-spoken" role="status">
        {view.status}
      </p>
      <p className="only-spoken" role="status">
        {view.againStatus}
      </p>
      {view.report && <Preview shown={view.report} report={report} at={at} />}
      {view.sent && <Sent sent={view.sent} report={report} at={at} />}
      {view.onThisMac && <OnThisMac list={view.onThisMac} report={report} at={at} />}
    </main>
  );
}

interface Places {
  title: RefObject<HTMLHeadingElement | null>;
  words: RefObject<HTMLTextAreaElement | null>;
  show: RefObject<HTMLButtonElement | null>;
  report: RefObject<HTMLHeadingElement | null>;
  sent: RefObject<HTMLHeadingElement | null>;
  revealed: RefObject<HTMLParagraphElement | null>;
  answered: RefObject<HTMLParagraphElement | null>;
}

/**
 * Moves the focus where the view says, once each time it says so. The browser puts it on the page's body when the button
 * that had it is gone.
 */
function useFocus(focus: ReportView["focus"]): Places {
  const places: Places & Record<FocusAt, RefObject<HTMLElement | null>> = {
    title: useRef<HTMLHeadingElement>(null),
    words: useRef<HTMLTextAreaElement>(null),
    show: useRef<HTMLButtonElement>(null),
    report: useRef<HTMLHeadingElement>(null),
    sent: useRef<HTMLHeadingElement>(null),
    revealed: useRef<HTMLParagraphElement>(null),
    answered: useRef<HTMLParagraphElement>(null),
  };
  const latest = useRef(places);
  const n = focus?.n;
  const at = focus?.at;
  const ifLost = focus?.ifLost;
  useEffect(() => {
    if (n === undefined || at === undefined) return;
    if (ifLost && document.activeElement !== document.body) return;
    latest.current[at].current?.focus();
  }, [n, at, ifLost]);
  return places;
}

function Contact({ contact }: { contact: NonNullable<ReportView["contact"]> }) {
  if (contact.none) return <p className="muted">{contact.none}</p>;
  return (
    <p className="report-contact">
      <span className="label">{REPORT_WORDS.support}</span> {contact.name && <span>{contact.name}</span>}{" "}
      {contact.email && <span className="report-contact__email">{contact.email}</span>}
    </p>
  );
}

function Form({ form, report, at }: { form: NonNullable<ReportView["form"]>; report: Report; at: Places }) {
  return (
    <section className="card" aria-labelledby="report-form-h">
      <div className="card__head">
        <h2 id="report-form-h" className="card-title">
          {REPORT_WORDS.form}
        </h2>
      </div>
      {form.loading && (
        <p className="muted" role="status">
          {form.loading}
        </p>
      )}
      {form.noProblem && <p id="report-no-problem">{form.noProblem}</p>}
      {form.about && (
        <div className="report-about">
          <p>
            <span className="report-about__title">{form.about.title}</span>
            {form.about.stuck}
          </p>
          <label className="report-about__include">
            <input type="checkbox" checked={form.about.included} disabled={form.locked} onChange={report.include} />
            {REPORT_WORDS.include}
          </label>
        </div>
      )}
      <div className="report-words">
        <label htmlFor="report-words">{REPORT_WORDS.words}</label>
        <p id="report-words-hint" className="muted-note">
          {REPORT_WORDS.hint}
        </p>
        <textarea
          id="report-words"
          className="input"
          rows={4}
          value={form.words}
          readOnly={form.locked}
          aria-describedby={form.refused ? "report-words-hint report-refused" : "report-words-hint"}
          ref={at.words}
          onChange={(event) => report.type(event.target.value)}
        />
      </div>
      {form.refused && (
        <p id="report-refused" className="notice" role="alert">
          {form.refused}
        </p>
      )}
      {form.show && (
        <button
          type="button"
          className="btn btn--primary"
          disabled={form.show.disabled}
          aria-describedby={form.needs ? "report-needs" : form.noProblem ? "report-no-problem" : undefined}
          ref={at.show}
          onClick={report.show}
        >
          {form.show.label}
        </button>
      )}
      {form.needs && (
        <p id="report-needs" className="muted-note report-needs">
          {form.needs}
        </p>
      )}
    </section>
  );
}

function Preview({ shown, report, at }: { shown: NonNullable<ReportView["report"]>; report: Report; at: Places }) {
  return (
    <section className="card card--brass" aria-labelledby="report-h">
      <div className="card__head">
        <h2 id="report-h" className="card-title" tabIndex={-1} ref={at.report}>
          {REPORT_WORDS.report}
        </h2>
        {shown.exactly && <span className="muted-note">{shown.exactly}</span>}
      </div>
      {shown.lookAgain && (
        <p className="notice" role="alert">
          {shown.lookAgain}
        </p>
      )}
      {shown.wordsChanged && <p className="notice">{shown.wordsChanged}</p>}
      {shown.nameUnchecked && <p className="notice">{shown.nameUnchecked}</p>}
      {shown.text !== null && (
        <pre className={shown.old ? "report-text report-text--old" : "report-text"}>{shown.text}</pre>
      )}
      {shown.notSaved && (
        <p className="notice" role="alert">
          {shown.notSaved}
        </p>
      )}
      <div className="run-actions">
        <button
          type="button"
          className="btn btn--primary"
          disabled={shown.send.disabled}
          aria-disabled={shown.send.saving || undefined}
          onClick={report.send}
        >
          {shown.send.label}
        </button>
        <button type="button" className="btn btn--secondary" disabled={shown.cancel.disabled} onClick={report.cancel}>
          {shown.cancel.label}
        </button>
        {shown.progress && (
          <span className="muted" aria-hidden="true">
            {shown.progress}
          </span>
        )}
      </div>
    </section>
  );
}

function Sent({ sent, report, at }: { sent: NonNullable<ReportView["sent"]>; report: Report; at: Places }) {
  return (
    <section className="card card--brass" aria-labelledby="report-sent-h">
      <div className="card__head">
        <h2 id="report-sent-h" className="card-title" tabIndex={-1} ref={at.sent}>
          {REPORT_WORDS.sentTitle}
        </h2>
      </div>
      <p role={sent.failed ? "alert" : undefined}>{sent.message}</p>
      <dl className="report-facts">
        <dt className="label">{REPORT_WORDS.reportName}</dt>
        <dd>{sent.reportName}</dd>
        {sent.draft && (
          <>
            <dt className="label">{REPORT_WORDS.support}</dt>
            <dd>{sent.draft.email}</dd>
          </>
        )}
      </dl>
      {(sent.again || sent.draft) && (
        <div className="run-actions">
          {sent.again && (
            <button
              type="button"
              className="btn btn--primary"
              disabled={sent.again.disabled}
              aria-disabled={sent.again.saving || undefined}
              onClick={() => report.sendAgain(sent.reportName)}
            >
              {sent.again.label}
            </button>
          )}
          {sent.draft && (
            <a className={sent.again ? "btn btn--secondary" : "btn btn--primary"} href={sent.draft.href}>
              {REPORT_WORDS.openDraft}
            </a>
          )}
          {sent.progress && (
            <span className="muted" aria-hidden="true">
              {sent.progress}
            </span>
          )}
        </div>
      )}
      {sent.draft && <p className="muted-note report-no-draft">{REPORT_WORDS.noDraftOpened}</p>}
    </section>
  );
}

interface OnThisMacProps {
  list: NonNullable<ReportView["onThisMac"]>;
  report: Report;
  at: Places;
}

function OnThisMac({ list, report, at }: OnThisMacProps) {
  return (
    <section aria-labelledby="on-this-mac-h">
      <h2 id="on-this-mac-h" className="label">
        {REPORT_WORDS.onThisMac}
      </h2>
      <p className="muted-note">{list.note}</p>
      <ul className="report-names">
        {list.reports.map((listed) => (
          <Listed
            key={listed.name}
            listed={listed}
            place={listed.name === list.answered ? at.answered : listed.name === list.revealed ? at.revealed : null}
            onSendAgain={() => report.sendAgain(listed.name)}
          />
        ))}
      </ul>
      {list.all && (
        <button type="button" className="link link-button" onClick={report.showAllReports}>
          {list.all}
        </button>
      )}
    </section>
  );
}

interface ListedProps {
  listed: ListedReport;
  /** Where the focus can go: the report's name. */
  place: RefObject<HTMLParagraphElement | null> | null;
  onSendAgain: () => void;
}

function Listed({ listed, place, onSendAgain }: ListedProps) {
  const id = useId();
  return (
    <li>
      <p id={`${id}-name`} className="report-names__name" tabIndex={place ? -1 : undefined} ref={place}>
        {listed.name}
      </p>
      {listed.again && (
        <button
          type="button"
          id={`${id}-again`}
          className="btn btn--secondary"
          disabled={listed.again.disabled}
          aria-disabled={listed.again.saving || undefined}
          // Every row has a Send Again, so each is named with its report.
          aria-labelledby={`${id}-again ${id}-name`}
          onClick={onSendAgain}
        >
          {listed.again.label}
        </button>
      )}
      {listed.draft && (
        <a
          id={`${id}-draft`}
          className="btn btn--secondary"
          href={listed.draft.href}
          aria-labelledby={`${id}-draft ${id}-name`}
        >
          {REPORT_WORDS.openDraft}
        </a>
      )}
      {listed.message && (
        <p className="report-names__said" role={listed.failed ? "alert" : undefined}>
          {listed.message}
        </p>
      )}
    </li>
  );
}

// The finished years: a line each under the list of months, which opens to the year's months, and a month's
// page with all its bank lines. They are for reading, but for a month that is open for changes: its lines open to the form
// for their Category and Tag, as any other month's do. It draws what finished-view.ts and open-month-view.ts say.

import { Fragment, type ReactNode, type RefObject, useState } from "react";
import type { FinishedYear, MonthsView } from "../api";
import { FINISHED_WORDS, finishedMonthPage, type FinishedRow, yearCard } from "./finished-view";
import { LineForm, SaveApart } from "./LineForm";
import { MONTH_WORDS } from "./month-view";
import type { ReadFailure } from "./months-view";
import { openMonthView } from "./open-month-view";
import { OpenMonth } from "./OpenMonth";
import { ReportButton, type StuckPanelLinks } from "./StuckPanel";
import type { FinishedYears } from "./useFinishedYears";
import { usePageShown } from "./useItemClicks";
import type { LineClicks } from "./useLineForm";
import { useOpenMonth } from "./useOpenMonth";

interface FinishedYearsProps {
  view: MonthsView;
  years: FinishedYears;
  links: StuckPanelLinks;
  onSelect: (key: string) => void;
}

export function FinishedYearsList({ view, years, links, onSelect }: FinishedYearsProps) {
  if (view.finishedYears.length === 0) return null;
  return (
    <section aria-labelledby="finished-h">
      <div className="shelf__head">
        <h2 id="finished-h" className="label">
          {FINISHED_WORDS.heading}
        </h2>
        <span className="muted-note">{FINISHED_WORDS.note}</span>
      </div>
      <div className="stack-lg">
        {view.finishedYears.map((year) => {
          const card = yearCard(year, years.open.includes(year.year), years.reads[year.year]);
          return (
            <div key={card.name} className="card year">
              <div className="year__spine" onClick={() => years.press(year.year)}>
                {/* The whole line takes the click. The button is for the keyboard, and its click comes up to the line. */}
                <button type="button" className="link link-button fold-button year__name" aria-expanded={card.open}>
                  {card.name}
                </button>
                <span className="muted-note">{card.finished}</span>
                {card.changing && <span className="year__open">{card.changing}</span>}
              </div>
              {card.inside?.loading && (
                <p className="muted year__loading" role="status">
                  {card.inside.loading}
                </p>
              )}
              {card.inside?.failure && (
                <Failure failure={card.inside.failure} links={links} onAgain={years.readAgain} />
              )}
              {card.inside && card.inside.months.length > 0 && (
                <ul className="year__months">
                  {card.inside.months.map((month) => (
                    <li key={month.key}>
                      <button type="button" className="link link-button" onClick={() => onSelect(month.key)}>
                        {month.name}
                      </button>
                      <span className="month-note">{month.note}</span>
                      {month.open && <span className="month-note year__open">{month.open}</span>}
                    </li>
                  ))}
                </ul>
              )}
            </div>
          );
        })}
      </div>
    </section>
  );
}

function Failure({
  failure,
  links,
  onAgain,
}: {
  failure: ReadFailure;
  links: StuckPanelLinks;
  onAgain: (() => void) | null;
}) {
  return (
    <div className="notice year__failure">
      <p role="alert">{failure.message}</p>
      <div className="item-buttons">
        {onAgain && (
          <button type="button" className="btn btn--secondary" onClick={onAgain}>
            {FINISHED_WORDS.tryAgain}
          </button>
        )}
        <ReportButton problemId={failure.problemId} links={links} />
      </div>
    </div>
  );
}

export interface FinishedMonthProps {
  year: FinishedYear;
  /** The month the address asks for. */
  asked: string;
  years: FinishedYears;
  lines: LineClicks;
  /** Why no click may change anything now. */
  held: string | null;
  links: StuckPanelLinks;
  titleRef: RefObject<HTMLHeadingElement | null>;
  onBack: () => void;
  onReadAgain: () => void;
  /** What every page says above its own. */
  notices: ReactNode;
}

export function FinishedMonth({
  year,
  asked,
  years,
  lines,
  held,
  links,
  titleRef,
  onBack,
  onReadAgain,
  notices,
}: FinishedMonthProps) {
  const page = finishedMonthPage(year, asked, years.reads[year.year]);
  const clicks = useOpenMonth(asked, onReadAgain);
  const opening = page.month && openMonthView(year, { key: asked, name: page.title }, clicks.state, held);
  // One at a time, by its key.
  const [line, setLine] = useState<string | null>(null);
  const press = (key: string) => {
    if (line !== null) lines.closed(line);
    setLine(line === key ? null : key);
  };
  usePageShown(lines, asked);
  const rows = page.month?.rows ?? [];
  const canShow = (key: string) => rows.some((row) => row.opens && "line" in row.opens && row.opens.line === key);
  const shown = line !== null && canShow(line) ? [line] : [];
  return (
    <main className="main stack-lg">
      <div className="page-head">
        <div>
          <h1 className="title page-title" tabIndex={-1} ref={titleRef}>
            {page.title}
          </h1>
          {page.lede && <p className="lede">{page.lede}</p>}
        </div>
        <div className="tiles-head__actions">
          <button type="button" className="btn btn--secondary" onClick={onBack}>
            {MONTH_WORDS.back}
          </button>
          {/* The months are read again, and this year with them. */}
          <button type="button" className="btn btn--secondary" onClick={onReadAgain}>
            Read Again
          </button>
        </div>
      </div>
      {notices}
      {page.loading && (
        <p className="muted" role="status">
          {page.loading}
        </p>
      )}
      {page.failure && <Failure failure={page.failure} links={links} onAgain={null} />}
      {page.month && (
        <>
          <div>
            <p className="finish__words">
              <span className="finish__big">{page.month.big}</span> <span>{page.month.rest}</span>
            </p>
            <p className="muted-note finish__lines">{page.month.counts}</p>
          </div>
          {opening && <OpenMonth view={opening} clicks={clicks} links={links} />}
          {lines.apart({ month: asked, opened: shown }).map((save) => {
            const onShow = canShow(save.id) ? () => press(save.id) : null;
            return <SaveApart key={save.id} save={save} lines={lines} links={links} onShow={onShow} title={titleRef} />;
          })}
          {rows.length > 0 && <Ledger rows={rows} open={line} onPress={press} lines={lines} />}
        </>
      )}
    </main>
  );
}

interface LedgerProps {
  rows: FinishedRow[];
  /** The row that is open, by its key. */
  open: string | null;
  onPress: (key: string) => void;
  lines: LineClicks;
}

function Ledger({ rows, open, onPress, lines }: LedgerProps) {
  const { columns } = MONTH_WORDS;
  const head = (words: string) => (
    <>
      <span className="ledger__head">{words}</span>{" "}
    </>
  );
  return (
    <section className="card ledger card--brass" aria-label="Bank Lines">
      <table className="table">
        <thead>
          <tr>
            <th className="ledger__date">{columns.date}</th>
            <th className="ledger__line">{columns.line}</th>
            <th className="num ledger__amount">{columns.amount}</th>
            <th className="ledger__category">{columns.category}</th>
            <th className="ledger__receipt">{columns.receipt}</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => {
            const isOpen = row.opens !== null && row.key === open;
            return (
              <Fragment key={row.key}>
                <tr onClick={row.opens === null ? undefined : () => onPress(row.key)}>
                  <td className="ledger__date">
                    {head(columns.date)}
                    <span className="amt">{row.date}</span>
                  </td>
                  <td className="ledger__line">
                    {head(columns.line)}
                    <span>
                      {row.opens === null ? (
                        row.name
                      ) : (
                        <button type="button" className="link link-button" aria-expanded={isOpen}>
                          {row.name}
                        </button>
                      )}
                      {row.tag && <span className="month-note">{row.tag}</span>}
                    </span>
                  </td>
                  <td className="num ledger__amount">
                    {head(columns.amount)}
                    {row.amount}
                  </td>
                  <td>
                    {head(columns.category)}
                    {row.category}
                  </td>
                  <td>
                    {head(columns.receipt)}
                    {row.receipt.link === null ? (
                      row.receipt.text
                    ) : (
                      <a
                        className="link"
                        href={row.receipt.link}
                        target="_blank"
                        rel="noreferrer"
                        aria-label={`${row.receipt.text}: ${row.name}, ${row.date}`}
                        onClick={(event) => event.stopPropagation()}
                      >
                        {row.receipt.text}
                      </a>
                    )}
                  </td>
                </tr>
                {isOpen && (
                  <tr className="run-details">
                    <td colSpan={5}>
                      <div className="line-opened">
                        {"line" in row.opens! ? (
                          <>
                            <LineForm line={row.opens.line} name={row.name} lines={lines} />
                            {row.opens.file && <p className="muted-note">{row.opens.file}</p>}
                          </>
                        ) : (
                          <p className="muted-note">{row.opens!.notSet}</p>
                        )}
                      </div>
                    </td>
                  </tr>
                )}
              </Fragment>
            );
          })}
        </tbody>
      </table>
    </section>
  );
}

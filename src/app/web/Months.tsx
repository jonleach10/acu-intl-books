// The months screen: the list, with the tiles for the year so far, each month tab with its state and bank lines by state,
// and the items in no month, with the two cards for runs (`children`) above them; or, when the address names a month, that month's
// page (MonthPage.tsx, or FinishedYears.tsx for a finished year's). Both show the shell's one read of GET /api/months (useMonths.ts). Every count, amount, date and
// word comes from the server in the program's format. A read that failed keeps what was read before under its notice,
// with the stuck panel, unless the run panel's shows for the same reason: then its one line is enough.

import { type ReactNode, type RefObject, useEffect, useRef, useState } from "react";
import type { MonthState, MonthsView, Tiles } from "../api";
import { finishedYearAsked } from "./finished-view";
import { FinishedMonth, FinishedYearsList } from "./FinishedYears";
import { ItemApart } from "./ItemPanel";
import { MonthPage, type MonthPageProps } from "./MonthPage";
import {
  askedMonth,
  failureWords,
  monthAddress,
  monthRow,
  noMonthOpened,
  noMonthView,
  pressNoMonth,
} from "./months-view";
import { openNotices } from "./open-month-view";
import { Slip } from "./Slip";
import { monthsProblem, type RunProblems } from "./stuck-view";
import { StuckPanel, type StuckPanelLinks } from "./StuckPanel";
import type { FinishedYears } from "./useFinishedYears";
import { type ItemClicks, usePageShown } from "./useItemClicks";
import type { FormClicks } from "./form-view";
import type { LineClicks } from "./useLineForm";
import type { KeptMonths } from "./useMonths";

const STATE_CLASS: Record<MonthState, string> = {
  done: "state--done",
  waiting: "state--waiting",
  "needs-you": "state--needs",
};

export interface MonthsProps {
  months: KeptMonths;
  /** What the admin can do with an opened item. */
  clicks: ItemClicks;
  /** The finished years, under the list. */
  years: FinishedYears;
  /** A bank line's Category and Tag, on a month's page. */
  lines: LineClicks;
  /** The Missing Receipt Forms, on a month's page. */
  forms: FormClicks;
  /** Why no click may change anything now. */
  held: string | null;
  /** The problems its two cards for runs show. */
  run: RunProblems;
  links: StuckPanelLinks;
  /** A click on a link to another page. */
  onGo: MonthPageProps["onGo"];
  /** What every page says above its own, a month's too. */
  notices?: ReactNode;
  children?: ReactNode;
}

export function Months({
  months,
  years,
  clicks,
  lines,
  forms,
  held,
  run,
  links,
  onGo,
  notices,
  children,
}: MonthsProps) {
  const { read, readAgain, opened } = months;
  const [search, setSearch] = useState(() => window.location.search);
  const asked = askedMonth(search);
  const view = read.state === "shown" ? read.view : null;
  const { ask } = years;
  useEffect(() => {
    ask(asked);
    return () => ask(null);
  }, [ask, asked]);

  useEffect(opened, [opened]);
  useEffect(() => {
    const onBack = () => setSearch(window.location.search);
    window.addEventListener("popstate", onBack);
    return () => window.removeEventListener("popstate", onBack);
  }, []);

  // The month that was clicked is gone from the screen, so the focus goes to the new page's title.
  const title = useRef<HTMLHeadingElement>(null);
  const shownBefore = useRef(asked);
  useEffect(() => {
    if (shownBefore.current !== asked) title.current?.focus();
    shownBefore.current = asked;
  }, [asked]);

  const select = (key: string | null) => {
    const address = monthAddress(key);
    window.history.pushState(null, "", address);
    setSearch(key === null ? "" : address);
  };

  const words = failureWords(read);
  const problemId = (read.state !== "loading" && read.failure?.problemId) || null;
  const failure = words !== null && (
    <div>
      <p className="notice" role="alert">
        {words}
      </p>
      <StuckPanel
        {...(asked === null ? monthsProblem(problemId, run) : { problemId })}
        said={words}
        links={links}
        retry
        level={2}
      />
      {read.state === "failed" && (
        <button type="button" className="btn btn--secondary" onClick={readAgain}>
          Read Again
        </button>
      )}
    </div>
  );

  const finished = finishedYearAsked(view, asked);
  if (finished !== null && asked !== null) {
    return (
      <FinishedMonth
        key={asked}
        year={finished}
        asked={asked}
        years={years}
        lines={lines}
        held={held}
        links={links}
        titleRef={title}
        onBack={() => select(null)}
        onReadAgain={readAgain}
        notices={
          <>
            {notices}
            {failure}
          </>
        }
      />
    );
  }
  if (read.state === "shown" && asked !== null) {
    return (
      <MonthPage
        key={asked}
        view={read.view}
        asked={asked}
        clicks={clicks}
        lines={lines}
        forms={forms}
        titleRef={title}
        onBack={() => forms.leave(() => select(null))}
        onReadAgain={readAgain}
        onGo={onGo}
        notices={
          <>
            {notices}
            {failure}
          </>
        }
      />
    );
  }

  return (
    <main className="main stack-lg">
      <div className="page-head">
        <div>
          <h1 className="title page-title" tabIndex={-1} ref={title}>
            Months
          </h1>
          {read.state === "shown" && (
            <p className="lede">
              Each month's bank lines on the {read.view.sheet}, read on <span className="amt">{read.view.readOn}</span>.
              The tiles and the table count bank lines.
            </p>
          )}
        </div>
        {read.state === "shown" && (
          <button type="button" className="btn btn--secondary" onClick={readAgain}>
            Read Again
          </button>
        )}
      </div>

      {notices}
      {asked === null &&
        openNotices(view?.finishedYears ?? []).map((notice) => (
          <p key={notice.key} className="notice">
            {notice.says}{" "}
            <button type="button" className="link link-button" onClick={() => select(notice.key)}>
              {notice.go}
            </button>
          </p>
        ))}
      {asked === null && children}

      {read.state === "loading" && <p className="muted">Loading months...</p>}
      {failure}
      {read.state === "shown" && (
        <MonthList view={clicks.asRead(read.view)} clicks={clicks} title={title} onSelect={select}>
          <FinishedYearsList view={read.view} years={years} links={links} onSelect={select} />
        </MonthList>
      )}
    </main>
  );
}

interface MonthListProps {
  view: MonthsView;
  clicks: ItemClicks;
  title: RefObject<HTMLHeadingElement | null>;
  onSelect: (key: string) => void;
  /** What comes right under the months. */
  children: ReactNode;
}

function MonthList({ view, clicks, title, onSelect, children }: MonthListProps) {
  const [open, setOpen] = useState<string | null>(null);
  const noMonth = noMonthView(view, open);
  const press = (key: string) => {
    const pressed = pressNoMonth(noMonth, key);
    pressed.closed.forEach(clicks.putAway);
    setOpen(pressed.open);
  };
  usePageShown(clicks, null);
  return (
    <>
      {view.year && (
        <section aria-labelledby="tiles-h">
          <h2 id="tiles-h" className="label tiles-head">
            {view.year.scope}
          </h2>
          <TilesRow tiles={view.year} />
        </section>
      )}

      {view.items.missing && <p className="notice">{view.items.missing}</p>}

      <section className="card" aria-labelledby="months-h">
        <div className="card__head">
          <h2 id="months-h" className="card-title">
            Months
          </h2>
          {view.months.length > 0 && <span className="muted-note">Select a month to open its page.</span>}
        </div>
        {view.months.length === 0 ? (
          <p className="muted-note">The sheet has no month tabs yet.</p>
        ) : (
          <table className="table table--stack">
            <thead>
              <tr>
                <th>Month</th>
                <th>State</th>
                <th className="num">Bank Lines</th>
                <th className="num">Done</th>
                <th className="num">Waiting</th>
                <th className="num">Needs You</th>
                <th className="num">Missing</th>
              </tr>
            </thead>
            <tbody>
              {view.months.map((m) => {
                const row = monthRow(view, m);
                return (
                  <tr key={m.tab}>
                    <td data-label="Month">
                      <span className="month-cell">
                        <button type="button" className="link link-button" onClick={() => onSelect(m.key)}>
                          {m.name}
                        </button>
                        {row.notes.map((note) => (
                          <span key={note} className="month-note">
                            {note}
                          </span>
                        ))}
                      </span>
                    </td>
                    <td data-label="State">
                      <span
                        className={
                          row.state.tint === null ? "tag tag--brass state" : `tag state ${STATE_CLASS[row.state.tint]}`
                        }
                      >
                        {row.state.label}
                      </span>
                    </td>
                    <td className="num" data-label="Bank Lines">
                      {m.bankLines}
                    </td>
                    <td className="num" data-label="Done">
                      {m.done}
                    </td>
                    <td className="num" data-label="Waiting">
                      {m.waiting}
                    </td>
                    <td className="num" data-label="Needs You">
                      {m.needsYou}
                    </td>
                    <td className="num" data-label="Missing">
                      {m.missingAmount}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </section>

      {children}

      {clicks.apart({ month: null, opened: noMonthOpened(noMonth) }).map((item) => (
        <ItemApart key={item.id} item={item} clicks={clicks} title={title} />
      ))}

      {noMonth && (
        <section aria-labelledby="no-month-h">
          <h2 id="no-month-h" className="card-title">
            In No Month
          </h2>
          <p className="muted">{noMonth.says}</p>
          <ul className="slips slips--row">
            {noMonth.slips.map((slip) => (
              <Slip key={slip.key} slip={slip} clicks={clicks} onPress={() => press(slip.key)} />
            ))}
          </ul>
        </section>
      )}
    </>
  );
}

/** The five count tiles: bank lines, done, waiting, needs you and missing receipts. */
function TilesRow({ tiles }: { tiles: Tiles }) {
  return (
    <div className="counts">
      <Tile label="Bank Lines" value={tiles.bankLines} note={tiles.bankLinesNote} />
      <Tile label="Done" value={tiles.done} note={tiles.doneNote}>
        <div className="progress" aria-hidden="true">
          <span style={{ width: `${tiles.donePercent}%` }} />
        </div>
      </Tile>
      <Tile label="Waiting" value={tiles.waiting} note={tiles.waitingNote} />
      <Tile label="Needs You" value={tiles.needsYou} note={tiles.needsYouNote} />
      <Tile label="Missing Receipts" value={tiles.missingAmount} note={tiles.missingNote} />
    </div>
  );
}

function Tile({
  label,
  value,
  note,
  children,
}: {
  label: string;
  value: number | string;
  note: string;
  children?: ReactNode;
}) {
  return (
    <div className="card count">
      <span className="label">{label}</span>
      <span className="stat__value">{value}</span>
      {children}
      {note !== "" && <span className="note">{note}</span>}
    </div>
  );
}

// A month's cash, opened: it draws what cash-view.ts says and decides nothing itself. Nothing here writes: a cash receipt
// that waits is a link to its place on the Receipts screen.

import { Fragment, type MouseEvent, type ReactNode, useId, useState } from "react";
import type { CashSums } from "../api";
import {
  CASH_WORDS,
  type CashLineView,
  type CashOpened,
  type CashPartsView,
  cashPartsView,
  withFolded,
} from "./cash-view";

export interface CashPartsProps extends CashOpened {
  /** A click on a link to another page. */
  onGo: (event: MouseEvent, address: string) => void;
}

export function CashParts({ parts, receipts, onGo }: CashPartsProps) {
  const [folded, setFolded] = useState<readonly number[]>([]);
  const view = cashPartsView({ parts, receipts }, folded);
  const { withdrawals, short, noReceipt, waiting } = view;
  return (
    <div className="cash">
      {withdrawals.length > 0 && (
        <Part heading={CASH_WORDS.withdrawn}>
          <Withdrawals view={view} onFold={(place) => setFolded((was) => withFolded(was, place))} />
        </Part>
      )}
      {short && (
        <Part heading={short.heading}>
          <Lines lines={short.lines} />
        </Part>
      )}
      {noReceipt && (
        <Part heading={noReceipt.heading}>
          <Lines lines={noReceipt.lines} />
          {noReceipt.note && <p className="muted-note">{noReceipt.note}</p>}
        </Part>
      )}
      {waiting && (
        <Part heading={waiting.heading}>
          <ul className="cash__lines">
            {waiting.receipts.map(({ what, address }) => (
              <li key={address}>
                <a className="link" href={address} onClick={(event) => onGo(event, address)}>
                  {what}
                </a>
              </li>
            ))}
          </ul>
          <p className="muted-note">{waiting.note}</p>
        </Part>
      )}
    </div>
  );
}

function Part({ heading, children }: { heading: string; children: ReactNode }) {
  const id = useId();
  return (
    <section aria-labelledby={id}>
      <h3 id={id} className="label">
        {heading}
      </h3>
      {children}
    </section>
  );
}

/** Each withdrawal, and under it what used its cash. */
function Withdrawals({ view, onFold }: { view: CashPartsView; onFold: (place: number) => void }) {
  const { columns, together, unused } = CASH_WORDS;
  return (
    <table className="table cash__table">
      <thead>
        <tr>
          <th>{columns.from}</th>
          <th className="cash__date">{columns.date}</th>
          <th className="num">{columns.withdrawn}</th>
          <th className="num">{columns.used}</th>
          <th className="num">{columns.left}</th>
        </tr>
      </thead>
      <tbody>
        {view.withdrawals.map(({ name, date, open, uses, ...sums }, place) => (
          <Fragment key={place}>
            <tr className="cash__from">
              <td className="cash__name">
                <button
                  type="button"
                  className="link link-button fold-button"
                  aria-expanded={open}
                  aria-label={`${name}, ${date}`}
                  onClick={() => onFold(place)}
                >
                  {name}
                </button>
              </td>
              <td className="cash__date amt">{date}</td>
              <Sums of={sums} />
            </tr>
            {open && uses.length === 0 && (
              <tr className="cash__use">
                <td colSpan={5} className="cash__name muted-note">
                  {unused}
                </td>
              </tr>
            )}
            {open &&
              uses.map((use, i) => (
                <tr key={i} className="cash__use">
                  <td className="cash__name">
                    {use.name}
                    {use.notes.map((note) => (
                      <span key={note} className="month-note">
                        {note}
                      </span>
                    ))}
                  </td>
                  <td className="cash__date amt">{use.date}</td>
                  <td />
                  <td className="num">{use.used}</td>
                  <td />
                </tr>
              ))}
          </Fragment>
        ))}
        {view.together && (
          <tr className="cash__together">
            <td className="cash__name">{together}</td>
            <td className="cash__date" />
            <Sums of={view.together} />
          </tr>
        )}
      </tbody>
    </table>
  );
}

/** Each with its column's name, for where the window is too narrow for the columns' own heads (app.css). */
function Sums({ of: { withdrawn, used, left } }: { of: CashSums }) {
  const { columns } = CASH_WORDS;
  return (
    <>
      <td className="num" data-label={columns.withdrawn}>
        {withdrawn}
      </td>
      <td className="num" data-label={columns.used}>
        {used}
      </td>
      <td className="num" data-label={columns.left}>
        {left}
      </td>
    </>
  );
}

function Lines({ lines }: { lines: readonly CashLineView[] }) {
  return (
    <ul className="cash__lines">
      {lines.map(({ name, date, amount, notes }, i) => (
        <li key={i}>
          <span className="cash__name">
            {name}
            {notes.map((note) => (
              <span key={note} className="month-note">
                {note}
              </span>
            ))}
          </span>
          <span className="amt">{date}</span>
          <span className="amt cash__amount">{amount}</span>
        </li>
      ))}
    </ul>
  );
}

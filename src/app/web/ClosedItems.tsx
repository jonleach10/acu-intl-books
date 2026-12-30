// A month's closed and dismissed items, folded below its page: each with when, by whom and how, and Reopen once it is
// opened. It draws what closed-view.ts says and decides nothing itself.

import { Fragment } from "react";
import { CLOSED_WORDS, type ClosedView } from "./closed-view";
import { ItemDetails } from "./ItemPanel";
import { ReportButton } from "./StuckPanel";
import type { ItemClicks } from "./useItemClicks";

interface ClosedItemsProps {
  view: ClosedView;
  clicks: ItemClicks;
  onFold: () => void;
  onItem: (key: string) => void;
  onReadAgain: () => void;
}

export function ClosedItems({ view, clicks, onFold, onItem, onReadAgain }: ClosedItemsProps) {
  const { title, hint, columns, tryAgain } = CLOSED_WORDS;
  return (
    <section className="card closed-items" aria-label={title}>
      <div className="closed-items__head">
        <h2 className="closed-items__title">
          <button type="button" className="link link-button fold-button" aria-expanded={view.open} onClick={onFold}>
            {title}
          </button>
        </h2>
        <span className="muted-note">{hint}</span>
      </div>
      {view.loading && (
        <p className="muted" role="status">
          {view.loading}
        </p>
      )}
      {view.problem && (
        <div>
          <p className="notice" role="alert">
            {view.problem}
          </p>
          <button type="button" className="btn btn--secondary" onClick={onReadAgain}>
            {tryAgain}
          </button>
          <ReportButton problemId={view.problemId} links={clicks.links} />
        </div>
      )}
      {view.empty && <p className="muted">{view.empty}</p>}
      {view.rows.length > 0 && (
        <table className="table table--stack">
          <thead>
            <tr>
              <th>{columns.item}</th>
              <th>{columns.when}</th>
              <th>{columns.by}</th>
              <th>{columns.how}</th>
            </tr>
          </thead>
          <tbody>
            {view.rows.map((row) => (
              <Fragment key={row.key}>
                {/* The whole line takes the click. The button is for the keyboard, and its click comes up to the line. */}
                <tr onClick={() => onItem(row.key)}>
                  <td data-label={columns.item}>
                    <span>
                      <button type="button" className="link link-button" aria-expanded={row.opened !== null}>
                        {row.name}
                      </button>{" "}
                      <span className="tag tag--brass">{row.tag}</span>
                    </span>
                  </td>
                  <td data-label={columns.when}>
                    <span>{row.when}</span>
                  </td>
                  <td data-label={columns.by}>
                    <span>{row.by}</span>
                  </td>
                  <td data-label={columns.how}>
                    <span>{row.how}</span>
                  </td>
                </tr>
                {row.opened && (
                  <tr className="run-details">
                    <td colSpan={4}>
                      <ItemDetails id={row.id} name={row.name} words={row.opened} on="closed" clicks={clicks} />
                    </td>
                  </tr>
                )}
              </Fragment>
            ))}
          </tbody>
        </table>
      )}
    </section>
  );
}

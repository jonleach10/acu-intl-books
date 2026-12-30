// A receipt's bank lines on the Receipts screen: the one it is filed on, and the choice of another, with the search. It
// draws what line-choice.ts says and decides nothing itself.

import { useId, useRef } from "react";
import { LINE_WORDS, type LineChoiceView, type LinePick } from "./line-choice";
import type { LineView } from "./receipts-view";
import { ReportButton, type StuckPanelLinks } from "./StuckPanel";
import type { Receipts as Clicks } from "./useReceipts";

interface Pick {
  label: string;
  /** What is picked, for a screen reader. */
  name: string;
  /** A click does nothing now. */
  inert?: boolean;
  onPick: () => void;
}

export function PickButton({ pick: { label, name, inert, onPick } }: { pick: Pick }) {
  return (
    <button
      type="button"
      className="btn btn--secondary bank-line__pick"
      aria-label={`${label}: ${name}`}
      aria-disabled={inert || undefined}
      // A key that is held down clicks again and again, and would go on with the next receipt.
      onKeyDown={(event) => event.repeat && event.preventDefault()}
      onClick={onPick}
    >
      {label}
    </button>
  );
}

export function BankLine({ line, pick }: { line: Omit<LineView, "key">; pick?: Pick }) {
  return (
    <li className="card bank-line">
      <p className="label">{line.month}</p>
      <p className="bank-line__row">
        <span className="amt">{line.date}</span>
        <span className="bank-line__vendor">{line.vendor}</span>
        <span className="amt bank-line__amount">{line.amount}</span>
      </p>
      {line.says && <p className="muted-note">{line.says}</p>}
      {pick && <PickButton pick={pick} />}
    </li>
  );
}

interface LineChoiceProps {
  scan: string;
  choose: LineChoiceView;
  onLines: Clicks["lines"];
  links: StuckPanelLinks;
}

export function LineChoice({ scan, choose, onLines, links }: LineChoiceProps) {
  const { lines, text, found, says, failure, problemId } = choose;
  const searchId = useId();
  const field = useRef<HTMLInputElement>(null);
  const onPick = (line: string) => onLines(scan, { type: "picked", line });
  return (
    <div className="line-choice" role="group" aria-label="Other bank lines">
      <Picks picks={lines} onPick={onPick} />
      <div>
        <label htmlFor={searchId} className="label">
          {LINE_WORDS.search}
        </label>
        <input
          ref={field}
          id={searchId}
          className="input"
          type="search"
          value={text}
          autoComplete="off"
          spellCheck={false}
          onChange={(event) => onLines(scan, { type: "typed", text: event.target.value })}
        />
      </div>
      <p className="muted-note" role="status">
        {says}
      </p>
      {failure && (
        <div>
          <p className="notice" role="alert">
            {failure}
          </p>
          <button
            type="button"
            className="btn btn--secondary"
            // The button is gone once it is asked again.
            onClick={() => {
              field.current?.focus();
              onLines(scan, { type: "typed", text });
            }}
          >
            {LINE_WORDS.tryAgain}
          </button>
          <ReportButton problemId={problemId} links={links} />
        </div>
      )}
      <Picks picks={found} onPick={onPick} />
    </div>
  );
}

function Picks({ picks, onPick }: { picks: LinePick[]; onPick: (line: string) => void }) {
  if (picks.length === 0) return null;
  return (
    <ul className="bank-lines">
      {picks.map(({ id, line, says, canPick }) => (
        <BankLine
          key={id}
          line={{ ...line, says }}
          pick={canPick ? { label: LINE_WORDS.pick, name: line.name, onPick: () => onPick(id) } : undefined}
        />
      ))}
    </ul>
  );
}

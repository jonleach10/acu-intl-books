// The card that files a receipt on the Cash tab, in the place of the bank lines on the Receipts screen: its fields, the line
// it goes on and what is written there. It draws what cash-form.ts says and decides nothing itself. The button that files it
// is the screen's own (Receipts.tsx).

import { useId } from "react";
import { CASH_WORDS, type CashView } from "./cash-form";
import { ChoiceField, Notes, Refusal } from "./ChoiceField";
import { ReportButton, type StuckPanelLinks } from "./StuckPanel";
import type { Receipts as Clicks } from "./useReceipts";

interface CashCardProps {
  scan: string;
  cash: CashView;
  onCash: Clicks["cash"];
  links: StuckPanelLinks;
}

export function CashCard({ scan, cash, onCash, links }: CashCardProps) {
  const { texts, category, asks, places, says, note, facts, why, failure, problemId, isPresent } = cash;
  const id = useId();
  const textField = ({ id: field, label, hint, text, refusal }: CashView["texts"][number]) => (
    <div key={field} className={field === "whatFor" ? "cash-card__field cash-card__field--wide" : "cash-card__field"}>
      <label htmlFor={`${id}-${field}`} className="label">
        {label}
      </label>
      <input
        id={`${id}-${field}`}
        className="input"
        value={text}
        autoComplete="off"
        spellCheck={false}
        aria-invalid={refusal !== null || undefined}
        aria-describedby={refusal || hint ? `${id}-${field}-says` : undefined}
        onChange={(event) => onCash(scan, { type: "typed", field, text: event.target.value })}
      />
      <div id={`${id}-${field}-says`}>
        {refusal && <Refusal words={refusal} />}
        <Notes notes={[hint]} />
      </div>
    </div>
  );
  return (
    <div className="cash-card" role="group" aria-label="On the Cash tab">
      <div className="cash-card__fields">
        {texts.filter((t) => t.id !== "whatFor").map(textField)}
        <ChoiceField
          label={CASH_WORDS.category}
          view={category.field}
          locked={false}
          onAct={(does) => onCash(scan, { type: "category", does })}
          refusal={category.refusal}
          notes={[category.says]}
        />
        {texts.filter((t) => t.id === "whatFor").map(textField)}
      </div>
      {places && (
        <div className="filing__reason" role="group" aria-labelledby={`${id}-which`}>
          <p id={`${id}-which`}>{asks}</p>
          <div className="item-buttons">
            {places.map(({ label, isOn }, place) => (
              <button
                // Two lines can have the same words.
                key={place}
                type="button"
                className="choice"
                aria-pressed={isOn}
                onClick={() => onCash(scan, { type: "picked", place })}
              >
                {label}
              </button>
            ))}
          </div>
        </div>
      )}
      <div className={isPresent ? "cash-card__plan" : "cash-card__plan cash-card__plan--old"}>
        {/* Always there: a screen reader says only what is put into a region that is. */}
        <p className="cash-card__says" role="status">
          {isPresent && (says ?? why)}
          {!isPresent && <span aria-hidden="true">{says}</span>}
        </p>
        {note && <p>{note}</p>}
        {facts.length > 0 && (
          <dl className="filing__facts">
            {facts.map(({ term, texts: lines }) => (
              <div key={term}>
                <dt className="label">{term}</dt>
                {lines.map((line) => (
                  <dd key={line}>{line}</dd>
                ))}
              </div>
            ))}
          </dl>
        )}
      </div>
      {failure && (
        <div>
          <p className="notice" role="alert">
            {failure}
          </p>
          <button type="button" className="btn btn--secondary" onClick={() => onCash(scan, { type: "again" })}>
            {CASH_WORDS.tryAgain}
          </button>
          <ReportButton problemId={problemId} links={links} />
        </div>
      )}
    </div>
  );
}

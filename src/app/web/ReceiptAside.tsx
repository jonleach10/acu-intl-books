// "What is it?" on the Receipts screen: the three reasons to set a receipt aside, and what a copy is a copy of. It draws what
// aside-choice.ts says and decides nothing itself.

import { Fragment, useId, useRef } from "react";
import { ASIDE_WORDS, type CopyPick } from "./aside-choice";
import { LINE_WORDS } from "./line-choice";
import { BankLine, PickButton } from "./ReceiptLines";
import type { FrontView } from "./receipts-view";
import { ReportButton, type StuckPanelLinks } from "./StuckPanel";
import type { Receipts as Clicks } from "./useReceipts";

interface AsideProps {
  scan: string;
  aside: NonNullable<FrontView["aside"]>;
  clicks: Pick<Clicks, "aside" | "setAside" | "cash">;
  links: StuckPanelLinks;
}

/** A key that is held down clicks again and again, and would go on with the next receipt. */
const once = (event: { repeat: boolean; preventDefault: () => void }) => event.repeat && event.preventDefault();

export function ReceiptAside({ scan, aside, clicks, links }: AsideProps) {
  const { reasons, copy, inert, waits, toCash } = aside;
  const [headId, waitsId, copyId] = [useId(), useId(), useId()];
  if (reasons.length === 0) return null;
  return (
    <div className="line-choice" role="group" aria-labelledby={headId}>
      <h3 id={headId} className="label">
        {ASIDE_WORDS.title}
      </h3>
      {toCash && (
        <div className="item-buttons">
          <button
            type="button"
            className="btn btn--secondary"
            onClick={() => clicks.cash(scan, { type: "open", isOpen: true })}
          >
            {toCash.label}
          </button>
          <span className="muted-note">{toCash.says}</span>
        </div>
      )}
      {reasons.map(({ reason, label, says, isOpen }) => (
        <div key={reason} className="item-buttons">
          <button
            type="button"
            className="btn btn--secondary"
            // A Copy opens the pick, which sends: that much is never in the way.
            aria-expanded={isOpen ?? undefined}
            aria-controls={isOpen ? copyId : undefined}
            aria-disabled={(isOpen === null && inert) || undefined}
            aria-describedby={isOpen === null && waits !== null ? waitsId : undefined}
            onKeyDown={once}
            onClick={() => (isOpen === null ? clicks.setAside(scan, { reason }) : clicks.aside(scan, { type: "copy" }))}
          >
            {label}
          </button>
          <span className="muted-note">{says}</span>
        </div>
      ))}
      {waits && (
        <p id={waitsId} className="muted-note">
          {waits}
        </p>
      )}
      {copy && (
        <div id={copyId}>
          <Copy scan={scan} copy={copy} inert={inert} clicks={clicks} links={links} />
        </div>
      )}
    </div>
  );
}

type CopyProps = Omit<AsideProps, "aside"> & { copy: NonNullable<AsideProps["aside"]["copy"]>; inert: boolean };

function Copy({ scan, copy, inert, clicks, links }: CopyProps) {
  const { text, says, failure, problemId, lines, saving, receipts } = copy;
  const [headId, searchId] = [useId(), useId()];
  const field = useRef<HTMLInputElement>(null);
  const pick = ({ name, copyOf }: CopyPick) => ({
    label: ASIDE_WORDS.pick,
    name,
    inert,
    onPick: () => clicks.setAside(scan, { reason: "copy", copyOf }),
  });
  return (
    <div className="line-choice" role="group" aria-labelledby={headId}>
      <h3 id={headId} className="label">
        {ASIDE_WORDS.copyTitle}
      </h3>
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
          onChange={(event) => clicks.aside(scan, { type: "typed", text: event.target.value })}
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
              clicks.aside(scan, { type: "typed", text });
            }}
          >
            {LINE_WORDS.tryAgain}
          </button>
          <ReportButton problemId={problemId} links={links} />
        </div>
      )}
      {lines.length > 0 && (
        <>
          <p className="label">{ASIDE_WORDS.lines}</p>
          <ul className="bank-lines">
            {lines.map((of) => (
              <BankLine key={of.id} line={{ ...of.line, says: null }} pick={pick(of)} />
            ))}
          </ul>
        </>
      )}
      {[
        { title: ASIDE_WORDS.saving, those: saving },
        { title: ASIDE_WORDS.receipts, those: receipts },
      ].map(
        ({ title, those }) =>
          those.length > 0 && (
            <Fragment key={title}>
              <p className="label">{title}</p>
              <ul className="bank-lines">
                {those.map((of) => (
                  <li key={of.id} className="card bank-line">
                    <p>{of.name}</p>
                    <p className="item-buttons">
                      <PickButton pick={pick(of)} />
                      <a className="link" href={of.address} download aria-label={`${ASIDE_WORDS.pdf}: ${of.name}`}>
                        {ASIDE_WORDS.pdf}
                      </a>
                    </p>
                  </li>
                ))}
              </ul>
            </Fragment>
          ),
      )}
      <p className="muted-note">{ASIDE_WORDS.sameReason}</p>
    </div>
  );
}

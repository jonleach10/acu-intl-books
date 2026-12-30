// The Receipts screen: one receipt, large, beside the one bank line it belongs to, with Yes, File It; what became of the
// last one; and the end. It draws what receipts-view.ts says and decides nothing itself.

import { type ReactNode, type RefObject, useEffect, useId, useRef } from "react";
import { ASIDE_WORDS } from "./aside-choice";
import { CashCard } from "./CashCard";
import { LINE_WORDS } from "./line-choice";
import { ReceiptAside } from "./ReceiptAside";
import { BankLine, LineChoice } from "./ReceiptLines";
import { type FrontView, RECEIPTS_WORDS, type ReceiptsView } from "./receipts-view";
import { ReportButton, type StuckPanelLinks } from "./StuckPanel";
import { OpenUndo, UndoBox, type UndoParts, useUndoFocus } from "./Undo";
import type { Receipts as Clicks } from "./useReceipts";

interface ReceiptsProps {
  receipts: Clicks;
  /** The receipt the address asks to have in front. */
  asked: string | null;
  links: StuckPanelLinks;
  children?: ReactNode;
}

export function Receipts({ receipts, asked, links, children }: ReceiptsProps) {
  const { view, opened, readAgain, readAhead, takeUpLater } = receipts;
  useEffect(() => opened(asked), [opened, asked]);
  useEffect(readAhead, [readAhead]);
  const places = useUndoFocus(view.undoFocus);
  const parts: UndoParts = { clicks: receipts.undo, places, links };
  const { front, end, other } = view;
  const last = <Last receipts={receipts} parts={parts} />;
  return (
    <main className="main receipts">
      <h1 className="title page-title receipts__title" tabIndex={-1} ref={places.home as RefObject<HTMLHeadingElement>}>
        {view.title}
      </h1>
      <p className="only-spoken" role="status">
        {view.spoken}
      </p>
      {children}
      {view.notices.map((notice) => (
        <p key={notice} className="notice">
          {notice}
        </p>
      ))}
      {!view.failure && <ReportButton problemId={view.pileProblem} links={links} />}
      {view.loading && <p className="muted">{RECEIPTS_WORDS.loading}</p>}
      {view.failure && (
        <div>
          <p className="notice" role="alert">
            {view.failure}
          </p>
          <button type="button" className="btn btn--secondary" onClick={readAgain}>
            {RECEIPTS_WORDS.readAgain}
          </button>
          <ReportButton problemId={view.pileProblem} links={links} />
        </div>
      )}
      {front && (
        <div className="filing">
          <section className="filing__receipt" aria-label="The receipt">
            {view.pictures.map((of) => (
              <Pages key={of.scan} of={of} onPicture={receipts.picture} />
            ))}
            {front.problem && (
              <div className="filing__problem">
                <p className="notice" role="alert">
                  {front.problem}
                </p>
                <button type="button" className="btn btn--secondary" onClick={() => receipts.tryAgain(front.scan)}>
                  {RECEIPTS_WORDS.tryAgain}
                </button>
                <ReportButton problemId={front.problemId} links={links} />
              </div>
            )}
          </section>
          <div className="filing__side">
            <Front key={front.scan} front={front} receipts={receipts} links={links} />
            {last}
          </div>
          <p className="filing__pdfs">
            {front.pdfs.map(({ label, address }) => (
              // The browser would run a script in a stranger's PDF, so it is only ever a download.
              <a key={address} className="link" href={address} download>
                {label}
              </a>
            ))}
          </p>
        </div>
      )}
      {end && (
        <>
          <section className="card card--brass filing-end" aria-labelledby="receipts-end">
            <h2 id="receipts-end" className="card-title">
              {end.title}
            </h2>
            <p>{end.says}</p>
            {end.again && (
              <button type="button" className="btn btn--primary" onClick={takeUpLater}>
                {end.again}
              </button>
            )}
          </section>
          {last}
        </>
      )}
      {other && (
        <div className="filing-other">
          <p>{other.says}</p>
          <button type="button" className="btn btn--secondary" onClick={receipts.goToOther}>
            {other.label}
          </button>
        </div>
      )}
    </main>
  );
}

/** A receipt's pages. The next receipt's first one is there too, hidden, so that it is drawn by the time it comes up. */
function Pages({ of, onPicture }: { of: ReceiptsView["pictures"][number]; onPicture: Clicks["picture"] }) {
  const { scan, hidden, pages } = of;
  useEffect(() => () => onPicture(scan, "gone"), [onPicture, scan]);
  return (
    <div className="filing__pages" hidden={hidden} tabIndex={0} role="group" aria-label="The receipt's pages">
      {pages.map(({ address, alt }, i) => (
        <img
          key={address}
          src={address}
          alt={alt}
          onLoad={i === 0 ? () => onPicture(scan, "shown") : undefined}
          onError={i === 0 ? () => onPicture(scan, "failed") : undefined}
        />
      ))}
    </div>
  );
}

function Front({ front, receipts, links }: { front: FrontView; receipts: Clicks; links: StuckPanelLinks }) {
  const { scan, back, says, said, notes, lines, facts, total, reason, file, focus } = front;
  const { pickedLine, unoffered, another, choose, cash, toOther, aside } = front;
  const waitsId = useId();
  const choiceId = useId();
  const asideId = useId();
  const heading = useRef<HTMLHeadingElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const others = useRef<HTMLDivElement>(null);
  const asides = useRef<HTMLDivElement>(null);
  // The button that picked a line is gone with the choice, so the focus goes to the line that is there now, and back when
  // the receipt can't be filed there. An answer that comes while the admin is in the choice leaves them there.
  const isAsked = choose !== null && another === null;
  useEffect(() => {
    if ([others, asides].some((of) => of.current?.contains(document.activeElement))) return;
    (focus === "file" ? button : heading).current?.focus({ preventScroll: true });
  }, [focus, pickedLine, isAsked]);
  // It stands above the buttons or under them: the key keeps it the same one, with what is in it.
  const choice = choose && (
    <div key="choice" id={choiceId} ref={others}>
      <LineChoice scan={scan} choose={choose} onLines={receipts.lines} links={links} />
    </div>
  );
  // The same, for what it is when it isn't on a line.
  const what = aside && aside.reasons.length > 0 && (
    <div key="aside" id={asideId} ref={asides}>
      <ReceiptAside scan={scan} aside={aside} clicks={receipts} links={links} />
    </div>
  );
  const reads = facts.length > 0 && (
    <dl key="facts" className="filing__facts">
      {facts.map(({ term, texts }) => (
        <div key={term}>
          <dt className="label">{term}</dt>
          {texts.map((text) => (
            <dd key={text}>{text}</dd>
          ))}
        </div>
      ))}
    </dl>
  );
  const isLineless = aside !== null && aside.opener === null;
  return (
    <section className="filing__front" aria-label={cash ? "Its Cash line" : "Its bank line"}>
      {/* Always there: a screen reader says only what is put into a region that is. */}
      <p className="only-spoken" role="status">
        {said}
      </p>
      {back && (
        // The shell's status line says it to a screen reader.
        <div className="notice filing__back">
          <p>{back.says}</p>
          {back.rest.map((sentence) => (
            <p key={sentence}>{sentence}</p>
          ))}
        </div>
      )}
      {back?.report?.after === "words" && <ReportButton problemId={back.report.problemId} links={links} />}
      <h2 className="card-title page-title" tabIndex={-1} ref={heading}>
        {says}
      </h2>
      {lines.length > 0 && (
        <ul className="bank-lines">
          {lines.map((line) => (
            <BankLine key={line.key} line={line} />
          ))}
        </ul>
      )}
      {notes.map((note) => (
        <p key={note}>{note}</p>
      ))}
      {unoffered && pickedLine !== null && (
        <div>
          <p className="notice" role="alert">
            {unoffered}
          </p>
          <button
            type="button"
            className="btn btn--secondary"
            // The button is gone once it is asked again.
            onClick={() => {
              heading.current?.focus({ preventScroll: true });
              receipts.lines(scan, { type: "picked", line: pickedLine });
            }}
          >
            {RECEIPTS_WORDS.tryAgain}
          </button>
          <ReportButton problemId={front.unofferedProblem} links={links} />
        </div>
      )}
      {isLineless && reads}
      {isLineless && what}
      {!another && choice}
      {cash && <CashCard scan={scan} cash={cash} onCash={receipts.cash} links={links} />}
      {reason && <Reason scan={scan} reason={reason} onChoose={receipts.choose} />}
      {total && (
        <div>
          <p>{total.says}</p>
          <label className="filing__check">
            <input
              type="checkbox"
              checked={total.isRight}
              onChange={(event) => receipts.choose(scan, { isTotalRight: event.target.checked })}
            />
            {total.label}
          </label>
        </div>
      )}
      {!isLineless && reads}
      <div className="filing__buttons">
        {file && (
          <button
            type="button"
            className="btn btn--primary"
            aria-disabled={file.inert || undefined}
            aria-describedby={file.waits === null ? undefined : waitsId}
            ref={button}
            // A key that is held down clicks again and again, and would go on with the next receipt.
            onKeyDown={(event) => event.repeat && event.preventDefault()}
            onClick={() => receipts.file(scan)}
          >
            {file.label}
          </button>
        )}
        {another && (
          <button
            type="button"
            className="btn btn--secondary"
            aria-expanded={another.isOpen}
            aria-controls={another.isOpen ? choiceId : undefined}
            onClick={() => receipts.lines(scan, { type: "another" })}
          >
            {LINE_WORDS.another}
          </button>
        )}
        {toOther && (
          <button
            type="button"
            className="btn btn--secondary"
            onClick={() => receipts.cash(scan, { type: "open", isOpen: toOther.isOpen })}
          >
            {toOther.label}
          </button>
        )}
        {aside?.opener && (
          <button
            type="button"
            className="btn btn--secondary"
            aria-expanded={aside.opener.isOpen}
            aria-controls={aside.opener.isOpen ? asideId : undefined}
            onClick={() => receipts.aside(scan, { type: "open" })}
          >
            {ASIDE_WORDS.open}
          </button>
        )}
        <button
          type="button"
          className="btn btn--secondary"
          onKeyDown={(event) => event.repeat && event.preventDefault()}
          onClick={() => receipts.leaveForLater(scan)}
        >
          {RECEIPTS_WORDS.later}
        </button>
      </div>
      {file?.waits && (
        <p id={waitsId} className="muted-note">
          {file.waits}
        </p>
      )}
      {back?.report?.after === "buttons" && <ReportButton problemId={back.report.problemId} links={links} />}
      {another && choice}
      {!isLineless && what}
    </section>
  );
}

interface ReasonProps {
  scan: string;
  reason: NonNullable<FrontView["reason"]>;
  onChoose: Clicks["choose"];
}

/** Why the bank's amount isn't the receipt's. */
function Reason({ scan, reason: { why, text }, onChoose }: ReasonProps) {
  const headId = useId();
  const textId = useId();
  const choice = (of: "tip" | "other", isOn: boolean, label: string) => (
    <button type="button" className="choice" aria-pressed={isOn} onClick={() => onChoose(scan, { why: of })}>
      {label}
    </button>
  );
  return (
    <div className="filing__reason" role="group" aria-labelledby={headId}>
      <p id={headId}>{RECEIPTS_WORDS.why}</p>
      {why && (
        <div className="item-buttons">
          {choice("tip", why.tip, RECEIPTS_WORDS.tip)}
          {choice("other", why.other, RECEIPTS_WORDS.other)}
        </div>
      )}
      {text !== null && (
        <>
          <label htmlFor={textId} className="label">
            {RECEIPTS_WORDS.reason}
          </label>
          <input
            id={textId}
            className="input"
            value={text}
            placeholder={RECEIPTS_WORDS.reasonHint}
            autoComplete="off"
            onChange={(event) => onChoose(scan, { text: event.target.value })}
          />
        </>
      )}
    </div>
  );
}

/** Those that are still being saved, and the last one filed, with its undo. */
function Last({ receipts, parts }: { receipts: Clicks; parts: UndoParts }) {
  const { last, undo, saving } = receipts.view;
  return (
    <div className="filing__last">
      {saving && <StillSaving saving={saving} receipts={receipts} />}
      {last && (
        // The shell's status line says it to a screen reader.
        <p>
          <span className="label">{last.is}</span> <span>{last.name}</span>
          {last.undo && <OpenUndo button={last.undo} quiet parts={parts} />}
          {last.note && (
            <span id={last.undo?.describedBy ?? undefined} className="muted-note">
              {last.note}
            </span>
          )}
        </p>
      )}
      {last && <ReportButton problemId={last.problemId} links={parts.links} />}
      {undo && <UndoBox panel={undo} parts={parts} />}
    </div>
  );
}

function StillSaving({ saving, receipts }: { saving: NonNullable<ReceiptsView["saving"]>; receipts: Clicks }) {
  const { says, list } = saving;
  return (
    <div className="filing__saving">
      <button
        type="button"
        className="link link-button fold-button"
        aria-expanded={list !== null}
        onClick={receipts.pressLine}
      >
        {says}
      </button>
      {list && (
        <ul>
          {list.map(({ n, name, isSent }) => (
            <li key={n}>
              <span>{name}</span>
              {isSent ? (
                <span className="muted-note">{RECEIPTS_WORDS.saving}</span>
              ) : (
                <button
                  type="button"
                  className="link link-button"
                  aria-label={`${RECEIPTS_WORDS.takeOutOfLine}: ${name}`}
                  onClick={() => receipts.takeOutOfLine(n)}
                >
                  {RECEIPTS_WORDS.takeOutOfLine}
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

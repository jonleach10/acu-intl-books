// An opened needs-attention item, the same on a bank line, on a slip and in the list of closed ones: what it says, then
// what the admin can do with it. And one drawn by itself, when a click took it from where it was. It draws what
// item-panel.ts says and decides nothing itself.

import { type ReactNode, type RefObject, useEffect, useId, useRef } from "react";
import { ClickEnd, useEndFocus } from "./ClickEnd";
import { ITEM_WORDS, type ItemPanelView, type StepView } from "./item-panel";
import type { ItemTab, ItemWords } from "./item-view";
import { ReportButton } from "./StuckPanel";
import { ChangeLists } from "./Undo";
import type { ItemClicks } from "./useItemClicks";
import type { LineClicks } from "./useLineForm";

interface ItemDetailsProps {
  /** Null for an item that can't be named: nothing can be done with it here. */
  id: string | null;
  name: string;
  words: ItemWords;
  on: "open" | "closed";
  clicks: ItemClicks;
  /** Where its bank line's form is beside it: a vendor rule's proposal is taken through that line's own save. */
  lines?: Pick<LineClicks, "canSet" | "set">;
  /** The items of its bank line to choose from, when there are more: what can be done is done with the one that shows. */
  tabs?: ItemTab[];
  onTab?: (id: string) => void;
  /** What is shown of it between what it says and what can be done with it, such as what a month's cash is made of. */
  children?: ReactNode;
}

/** What an opened item says and what can be done with it, for every kind and on every page. */
export function ItemDetails(props: ItemDetailsProps) {
  const { id, name, words, on, clicks, lines, tabs = [], onTab, children } = props;
  if (id === null) {
    return (
      <div className="item-details">
        <Words words={words} />
        {children}
      </div>
    );
  }
  const view = clicks.panel({ on, id, words });
  return <OpenedItem {...{ id, name, view, clicks, lines, onTab, children }} tabs={clicks.tabs(tabs)} />;
}

function OpenedItem(props: PanelProps) {
  const { id, view, clicks } = props;
  const { read } = clicks;
  useEffect(() => read(id), [read, id]);
  const { askAgain } = view;
  useEffect(() => {
    if (askAgain) read(id);
  }, [askAgain, read, id]);
  const beside = JSON.stringify(clicks.beside(id));
  useEffect(() => (JSON.parse(beside) as string[]).forEach(read), [beside, read]);
  return <Panel {...props} />;
}

interface ItemApartProps {
  item: { id: string; what: string };
  clicks: ItemClicks;
  /** The page's title, which takes the focus once this is closed. */
  title: RefObject<HTMLElement | null>;
}

/** An item by itself: it isn't open on the page, and what came of the click on it stays until Close. */
export function ItemApart({ item, clicks, title }: ItemApartProps) {
  const { id, what } = item;
  const headingId = useId();
  const close = () => {
    clicks.putAway(id);
    title.current?.focus();
  };
  return (
    <section className="card item-apart" aria-labelledby={headingId}>
      <h2 id={headingId} className="card-title">
        {what}
      </h2>
      <Panel id={id} name={what} view={clicks.panel({ on: "apart", id, what })} clicks={clicks} onClose={close} />
    </section>
  );
}

interface PanelProps extends Pick<ItemDetailsProps, "name" | "clicks" | "lines" | "tabs" | "onTab" | "children"> {
  id: string;
  view: ItemPanelView;
  /** For an item by itself, which is there for what came of the click: that comes first, and Close beside the buttons. */
  onClose?: () => void;
}

function Panel({ id, name, view, clicks, lines, tabs = [], onTab, onClose, children }: PanelProps) {
  const { words, reading, problem, missing, alert, result, missed, labels, opens, step, inert, unavailable } = view;
  const { closes, use } = view;
  const canSet = use && lines ? lines.canSet(use.line, use.set) : null;
  const setWhyId = useId();
  const places = useItemFocus(view);
  const reasonId = useId();
  const labelId = useId();
  const describedBy = unavailable === null ? undefined : reasonId;
  const tabsId = useId();
  const end = (
    <>
      <ClickEnd alert={alert} result={result} at={places.end} problemId={view.alertReport} links={clicks.links} />
      <ChangeLists lists={missed} />
    </>
  );
  return (
    <div className="item-details" role="group" aria-label={name}>
      {onClose && end}
      <Words words={words} />
      {missing && <p className="muted-note">{missing}</p>}
      {children}
      {tabs.length > 0 && (
        <div className="item-tabs" role="group" aria-labelledby={tabsId}>
          <span id={tabsId} className="label">
            {ITEM_WORDS.onLine}
          </span>
          {tabs.map((tab) => (
            <button
              key={tab.id}
              type="button"
              className="link link-button item-tab"
              aria-pressed={tab.on}
              onClick={() => onTab?.(tab.id)}
            >
              {tab.name}
            </button>
          ))}
        </div>
      )}
      {!onClose && end}
      {reading && (
        <p className="muted-note" role="status">
          {reading}
        </p>
      )}
      {problem && (
        <div>
          <p className="notice" role="alert">
            {problem}
          </p>
          <button type="button" className="btn btn--secondary item-again" onClick={() => clicks.read(id)}>
            {ITEM_WORDS.tryAgain}
          </button>
          <ReportButton problemId={view.problemReport} links={clicks.links} />
        </div>
      )}
      {labels && (
        <div className="item-labels" role="group" aria-labelledby={labelId}>
          <span id={labelId} className="label">
            {ITEM_WORDS.label}
          </span>
          {labels.map(({ label, value, on }) => (
            <button
              key={value}
              type="button"
              className="choice"
              aria-pressed={on}
              aria-disabled={inert || undefined}
              aria-describedby={describedBy}
              onClick={() => clicks.label(id, value)}
            >
              {label}
            </button>
          ))}
          <p className="muted-note item-labels__hint">{ITEM_WORDS.labelHint}</p>
        </div>
      )}
      {(opens.length > 0 || closes || canSet) && (
        <div className="item-buttons">
          {use && canSet && (
            <button
              type="button"
              className="btn btn--secondary"
              aria-disabled={inert || canSet.inert || undefined}
              aria-describedby={describedBy ?? (canSet.why === null ? undefined : setWhyId)}
              onClick={() => (inert ? undefined : lines?.set(use.line, use.set))}
            >
              {use.label}
            </button>
          )}
          {opens.map((open) => (
            <button
              key={open.do}
              type="button"
              className="btn btn--secondary"
              aria-disabled={inert || undefined}
              aria-describedby={describedBy}
              ref={places[open.do]}
              onClick={() => (inert ? undefined : clicks.openStep(id, open.do))}
            >
              {open.label}
            </button>
          ))}
          {closes && (
            <button type="button" className="btn btn--secondary" onClick={onClose}>
              {ITEM_WORDS.close}
            </button>
          )}
        </div>
      )}
      {canSet?.why && (
        <p id={setWhyId} className="muted-note">
          {canSet.why}
        </p>
      )}
      {step && <Step id={id} step={step} view={view} clicks={clicks} at={places.step} describedBy={describedBy} />}
      {/* The shell's status line says it to a screen reader. */}
      {view.progress && (
        <p className="muted" aria-hidden="true">
          {view.progress}
        </p>
      )}
      {unavailable && (
        <p id={reasonId} className="muted-note">
          {unavailable}
        </p>
      )}
    </div>
  );
}

function Words({ words }: { words: ItemWords }) {
  return (
    <>
      {words.says.map((sentence) => (
        <p key={sentence}>{sentence}</p>
      ))}
      {words.facts.length > 0 && (
        <dl>
          {words.facts.map(({ term, texts }) => (
            <div key={term}>
              <dt className="label">{term}</dt>
              {texts.map((text, i) => (
                <dd key={i}>{text}</dd>
              ))}
            </div>
          ))}
        </dl>
      )}
    </>
  );
}

interface StepProps {
  id: string;
  step: StepView;
  view: ItemPanelView;
  clicks: ItemClicks;
  at: RefObject<HTMLElement | null>;
  describedBy: string | undefined;
}

/** What a click asks first: the reason for a dismissal, or whether to reopen and what that puts back. */
function Step({ id, step, view, clicks, at, describedBy }: StepProps) {
  const headingId = useId();
  const reasonId = useId();
  const hintId = useId();
  const needsId = useId();
  const { confirm } = step;
  const needs = confirm?.needs ?? null;
  return (
    <form
      className="undo-box item-step"
      aria-labelledby={headingId}
      onSubmit={(event) => {
        event.preventDefault();
        clicks.confirm(id);
      }}
    >
      <h3
        id={headingId}
        className="undo-box__title"
        tabIndex={-1}
        ref={step.do === "reopen" ? (at as RefObject<HTMLHeadingElement>) : undefined}
      >
        {step.title}
      </h3>
      {step.do === "dismiss" ? (
        <>
          <label htmlFor={reasonId}>{ITEM_WORDS.because}</label>
          <textarea
            id={reasonId}
            className="input"
            rows={2}
            value={step.because}
            readOnly={view.progress !== null}
            aria-describedby={hintId}
            ref={at as RefObject<HTMLTextAreaElement>}
            onChange={(event) => clicks.type(id, event.target.value)}
          />
          <p id={hintId} className="muted-note">
            {step.keeps && `${step.keeps} `}
            {ITEM_WORDS.comesBack}
          </p>
        </>
      ) : (
        <>
          {step.says && <p>{step.says}</p>}
          <ChangeLists lists={step.lists} />
        </>
      )}
      <div className="item-buttons">
        {confirm && (
          <button
            type="submit"
            className="btn btn--primary"
            aria-disabled={view.inert || needs !== null || undefined}
            aria-describedby={describedBy ?? (needs === null ? undefined : needsId)}
          >
            {confirm.label}
          </button>
        )}
        <button
          type="button"
          className="btn btn--secondary"
          aria-disabled={view.progress !== null || undefined}
          onClick={() => clicks.cancel(id)}
        >
          {ITEM_WORDS.cancel}
        </button>
      </div>
      {needs && (
        <p id={needsId} className="muted-note">
          {needs}
        </p>
      )}
    </form>
  );
}

interface ItemPlaces {
  end: RefObject<HTMLParagraphElement | null>;
  step: RefObject<HTMLElement | null>;
  dismiss: RefObject<HTMLButtonElement | null>;
  reopen: RefObject<HTMLButtonElement | null>;
}

/**
 * Moves the focus to a step that opens, and back to its button when it is cancelled, but not for a move from before the
 * item was drawn; and to what came of a click.
 */
function useItemFocus({ focus, ended }: ItemPanelView): ItemPlaces {
  const places: ItemPlaces = {
    end: useEndFocus(ended),
    step: useRef<HTMLElement>(null),
    dismiss: useRef<HTMLButtonElement>(null),
    reopen: useRef<HTMLButtonElement>(null),
  };
  const at = useRef(places);
  const n = focus?.n;
  const to = focus?.at;
  const moved = useRef(n);
  useEffect(() => {
    if (n === undefined || to === undefined || n === moved.current) return;
    moved.current = n;
    at.current[to].current?.focus();
  }, [n, to]);
  return places;
}

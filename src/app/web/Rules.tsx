// The Rules page: the vendor, credit and tag rules, each list as an address book to look one up in, and under a rule its
// form and what became of its save. It draws what rules-view.ts says and decides nothing itself.

import { Fragment, type ReactNode, useCallback, useEffect, useId, useRef } from "react";
import type { RuleProblemView } from "../api";
import { type PlaceAt, RulePanel } from "./RulePanel";
import { ReportButton } from "./StuckPanel";
import { type ListView, type RuleCell, type RuleRowView, RULES_WORDS } from "./rules-view";
import type { RuleClicks } from "./useRules";

export interface RulesProps {
  rules: RuleClicks;
  /** Goes up when a run ends: a run can change the rules' bank lines, and somebody the rules. */
  readCount: number;
  children?: ReactNode;
}

export function Rules({ rules, readCount, children }: RulesProps) {
  const { page, read, pageShown } = rules;
  const { loading, problem, problemId, problems, lists, list } = page;
  const title = useRef<HTMLHeadingElement>(null);
  const placeAt = usePlaces(rules.focus, title);

  useEffect(() => read(), [read, readCount]);
  const shown = lists.find((l) => l.on)!.list;
  useEffect(() => {
    pageShown(shown);
    return () => pageShown(null);
  }, [pageShown, shown]);

  return (
    <main className="main stack-lg">
      <div className="page-head">
        <div>
          <h1 className="title page-title" tabIndex={-1} ref={title}>
            {RULES_WORDS.title}
          </h1>
          <p className="lede">{RULES_WORDS.lede}</p>
        </div>
        <div className="settings-read">
          <button type="button" className="btn btn--secondary" onClick={read}>
            {RULES_WORDS.readAgain}
          </button>
          <span className="muted-note" role="status">
            {loading}
          </span>
        </div>
      </div>
      {children}
      {problem && (
        <p className="notice" role="alert">
          {problem}
        </p>
      )}
      <ReportButton problemId={problemId} links={rules.links} />
      <Problems problems={problems} />
      {list && (
        <div>
          <div className="item-tabs rule-lists" role="group" aria-label="Lists of Rules">
            {lists.map(({ list: name, count, toFix, on }) => (
              <button
                key={name}
                type="button"
                className="link link-button item-tab rule-lists__tab"
                aria-pressed={on}
                onClick={() => rules.choose(name)}
              >
                {name} <span className="rule-lists__count">{count}</span>
                {toFix && <span className="tag tag--leather">{toFix}</span>}
              </button>
            ))}
          </div>
          <List list={list} rules={rules} placeAt={placeAt} />
        </div>
      )}
    </main>
  );
}

/** Moves the focus where the view says, once each time it says so, and not for a move from before the page was opened. */
function usePlaces(focus: RuleClicks["focus"], title: { current: HTMLElement | null }): PlaceAt {
  const places = useRef(new Map<string, HTMLElement>());
  const n = focus?.n;
  const to = focus === null ? "" : `${focus.at} ${focus.key}`;
  const moved = useRef(n);
  useEffect(() => {
    if (n === undefined || n === moved.current) return;
    moved.current = n;
    (places.current.get(to) ?? title.current)?.focus();
  }, [n, to, title]);
  return useCallback(
    (key, at) => (element) => {
      if (element === null) return;
      const place = `${at} ${key}`;
      places.current.set(place, element);
      return () => {
        if (places.current.get(place) === element) places.current.delete(place);
      };
    },
    [],
  );
}

function Problems({ problems }: { problems: readonly RuleProblemView[] }) {
  return problems.map(({ text }, i) => (
    <p key={i} className="notice rule-problem">
      {text}
    </p>
  ));
}

interface ListProps {
  list: ListView;
  rules: RuleClicks;
  placeAt: PlaceAt;
}

function List({ list, rules, placeAt }: ListProps) {
  const { says, search, count, showsAll, toFix, heads, rows, last, empty, adding, add, loose } = list;
  const searchId = useId();
  return (
    <section className="card rule-book" aria-label={list.list}>
      <div className="rule-book__head">
        <p className="rule-book__says">{says}</p>
        {search !== null && (
          <label className="search rule-book__search" htmlFor={searchId}>
            <span className="only-spoken">{RULES_WORDS.search}</span>
            <input
              id={searchId}
              type="search"
              placeholder={RULES_WORDS.searchHint}
              autoComplete="off"
              spellCheck={false}
              value={search}
              onChange={(event) => rules.search(event.target.value)}
            />
          </label>
        )}
        <span className="rule-book__count">
          <span role="status">{count}</span>
          {!showsAll && (
            <button type="button" className="link link-button" onClick={() => rules.search("")}>
              {RULES_WORDS.showAll}
            </button>
          )}
        </span>
        {add && (
          <span className="rule-book__add">
            {add.notSaved && <NotSaved />}
            <button
              type="button"
              className="btn btn--secondary"
              ref={placeAt(add.key, "opener")}
              onClick={() => rules.open(add.key, "add")}
            >
              {RULES_WORDS.add}
            </button>
          </span>
        )}
      </div>
      {toFix && (
        <div className="notice rule-book__fix">
          {toFix.says}{" "}
          <button type="button" className="link link-button" onClick={() => rules.showToFix(true)}>
            {toFix.button}
          </button>
        </div>
      )}
      {adding && (
        <div className="rule-book__apart">
          <RulePanel panel={adding} name="" rules={rules} placeAt={placeAt} />
        </div>
      )}
      {loose.map(({ name, panel }) => (
        <div key={panel.key} className="rule-book__apart">
          <h3 className="rule-book__name">{name}</h3>
          <RulePanel panel={panel} name={name} rules={rules} placeAt={placeAt} />
        </div>
      ))}
      {empty && <p className="muted rule-book__empty">{empty}</p>}
      {rows.length > 0 && (
        <table className={`table rule-table rule-table--${list.list.toLowerCase()}`}>
          <thead>
            <tr>
              <th className="rule-table__mark">
                <span className="only-spoken">{list.list === "Credits" ? "Order" : "Letter"}</span>
              </th>
              {heads.map((head) => (
                <th key={head}>{head}</th>
              ))}
              <th className="rule-table__opener">
                <span className="only-spoken">Change</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <Row key={row.at} row={row} span={heads.length + 2} rules={rules} placeAt={placeAt} />
            ))}
            {last && (
              <tr className="rule-table__last">
                <td className="rule-table__mark">{last.mark}</td>
                <td colSpan={heads.length - 1}>{last.says}</td>
                <td data-label={heads.at(-1)}>{last.gives}</td>
                <td />
              </tr>
            )}
          </tbody>
        </table>
      )}
    </section>
  );
}

interface RowProps extends Omit<ListProps, "list"> {
  row: RuleRowView;
  span: number;
}

function Row({ row, span, rules, placeAt }: RowProps) {
  const { mark, cells, off, says, problems, notSaved, opens, panel } = row;
  const press = opens === null ? undefined : () => rules.open(opens.key, opens.task);
  return (
    <Fragment>
      <tr className={rowClass(row)} onClick={press}>
        <td className="rule-table__mark">{mark}</td>
        {cells.map((cell, i) => (
          <td key={cell.label} data-label={cell.label}>
            <Cell cell={cell} />
            {i === 0 && notSaved && <NotSaved />}
            {i === 0 && off && <span className="month-note">{off}</span>}
          </td>
        ))}
        <td className="rule-table__opener">
          {/* The whole row takes the click. The button is for the keyboard, and its click comes up to the row. */}
          {opens && (
            <button
              type="button"
              className="link link-button"
              aria-label={opens.name}
              ref={placeAt(opens.key, "opener")}
            >
              {opens.label}
            </button>
          )}
        </td>
      </tr>
      {(says || problems.length > 0) && (
        <tr className="rule-table__under">
          <td />
          <td colSpan={span - 1}>
            {says && <p className="muted-note">{says}</p>}
            <Problems problems={problems} />
          </td>
        </tr>
      )}
      {panel && (
        <tr className="rule-table__under rule-table__open">
          <td />
          <td colSpan={span - 1}>
            <RulePanel
              panel={panel}
              name={cells.map((c) => c.text).find((t) => t !== "") ?? ""}
              rules={rules}
              placeAt={placeAt}
            />
          </td>
        </tr>
      )}
    </Fragment>
  );
}

function rowClass({ off, opens, panel, problems, says }: RuleRowView): string {
  return [
    ...(off ? ["rule-table__off"] : []),
    ...(opens ? ["rule-table__opens"] : []),
    ...(panel ? ["rule-table__opened"] : []),
    ...(panel || says || problems.length > 0 ? ["rule-table__more"] : []),
  ].join(" ");
}

function Cell({ cell: { text, look } }: { cell: RuleCell }) {
  if (text === "") return null;
  if (look === "gap") return <span className="hole">{text}</span>;
  return <span className={look === "quiet" ? "muted" : undefined}>{text}</span>;
}

function NotSaved() {
  return (
    <>
      {" "}
      <span className="tag tag--brass">{RULES_WORDS.notSaved}</span>
    </>
  );
}

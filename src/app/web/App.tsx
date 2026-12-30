// The app's shell: the sidebar with Quit, the read-only banner every screen shows while a run holds the
// lock, and the screen the address opens, from the one list of pages below. The dialog a Start opens when Amazon is
// signed out shows over any of them. Until the installed app is set up, first run instead, and once the app has stopped,
// the stopped page.

import {
  type Dispatch,
  type MouseEvent,
  type ReactNode,
  useCallback,
  useEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
} from "react";
import type { RunKind } from "../api";
import { AmazonBanner } from "./AmazonBanner";
import { AmazonDialog } from "./AmazonDialog";
import { BankImport } from "./BankImport";
import { cashCount } from "./cash-page";
import { cashCardStatus, cashSending } from "./cash-waiting";
import { CashPage } from "./CashPage";
import { BringIn } from "./BringIn";
import { Months } from "./Months";
import { sendingReason } from "./clicks";
import { openedMonthLines } from "./finished-view";
import { heldReason, itemsStatus } from "./item-panel";
import { type FormClicks, formSending, formsStatus } from "./form-view";
import { linesStatus } from "./line-form";
import { DiscardDialog } from "./MissingReceiptForm";
import { sidebarCount } from "./months-view";
import { type PageEntry, problemIn, receiptAskedFor, RECEIPTS_ADDRESS, REPORT_ADDRESS } from "./pages";
import { offerStatus } from "./offer-view";
import { QuitDialog } from "./QuitDialog";
import { Receipts as ReceiptsScreen } from "./Receipts";
import { receiptSaving, receiptsBack, receiptsCount, receiptsStatus } from "./receipts-view";
import { noReport, type ReportAction, reportReducer, type ReportState } from "./report-view";
import { ReportProblem } from "./ReportProblem";
import { rulesStatus } from "./rule-form";
import { Rules } from "./Rules";
import { RunHistory } from "./RunHistory";
import { RunPanel } from "./RunPanel";
import { BANNER_ID } from "./runs-view";
import { Settings } from "./Settings";
import { Setup } from "./Setup";
import { amazonProblem, bothCards } from "./stuck-view";
import { StuckPanel, type StuckPanelLinks } from "./StuckPanel";
import { isSending } from "./undo-view";
import { type Amazon, useAmazon } from "./useAmazon";
import { type CashClicks, useCashWaiting, useKeptCash } from "./useCashWaiting";
import { type ItemClicks, useItemClicks, useKeptItems } from "./useItemClicks";
import { type FinishedYears, useFinishedYears } from "./useFinishedYears";
import { type Lifetime, useLifetime } from "./useLifetime";
import { type KeptImport, useKeptImport } from "./useBankImport";
import { useForms, useKeptForms } from "./useForms";
import { type LineClicks, useKeptLines, useLineForm } from "./useLineForm";
import { usePage } from "./usePage";
import { type Receipts, useKeptReceipts, useQuit, useReceipts } from "./useReceipts";
import { type RuleClicks, useKeptRules, useRules } from "./useRules";
import { type Runs, useRuns } from "./useRuns";
import { type KeptRuns, useKeptRuns } from "./useRunHistory";
import { type KeptMonths, useMonths } from "./useMonths";
import { type Setup as SetupHook, useSetup } from "./useSetup";

/** What the shell keeps for every screen. */
interface Shell {
  /** What follows the page's address. */
  search: string;
  lifetime: Lifetime;
  amazon: Amazon;
  runs: Runs;
  /** The Runs screen, as the admin left it, with an undo that is still on its way. */
  keptRuns: KeptRuns;
  /** The Bank Import screen, as the admin left it, with an import that is still on its way. */
  keptImport: KeptImport;
  /** The months, for the months screen and the sidebar's count. */
  months: KeptMonths;
  /** The finished years that were opened. */
  years: FinishedYears;
  /** Why no click may change anything now: a run, an undo, or Settings to fix. */
  held: string | null;
  /** What the admin does to an item, with a click that is still on its way. */
  clicks: ItemClicks;
  /** Each bank line's Category and Tag, with a save that is still on its way. */
  lines: LineClicks;
  /** The Missing Receipt Forms, with what was typed on them, and one that is still on its way. */
  forms: FormClicks;
  /** The receipts that wait, with a filing that is still on its way. */
  receipts: Receipts;
  /** The Rules page as the admin left it, with a save that is still on its way. */
  rules: RuleClicks;
  /** The bank's withdrawals that aren't on the Cash tab, with adding them still on its way. */
  cash: CashClicks;
  /** Goes up when a run ends, here or elsewhere: a screen that shows what runs change reads again. */
  readCount: number;
  /** For each stuck panel. */
  links: StuckPanelLinks;
  /** A click on a link inside a screen, to another page. */
  go: (event: MouseEvent, address: string) => void;
  /** The problem a stuck panel showed last, or null when none has. */
  met: string | null;
  /**
   * Report a Problem as the admin left it: the words of a report not sent yet, and a save under way. In the page's memory
   * only, so it is gone once the app closes.
   */
  report: ReportState;
  dispatchReport: Dispatch<ReportAction>;
  /** First run, which is done here: the Settings page has support's way back to its pick. */
  setup: SetupHook;
}

interface AppPage extends PageEntry {
  /** Its link says how many of these need the admin. */
  counts?: "items" | "receipts" | "cash";
  Screen: (shell: Shell) => ReactNode;
}

/** The app's pages, in the sidebar's order. A new page is one line here. */
export const PAGES: readonly AppPage[] = [
  { name: "Months", address: "/", keepsPlace: true, counts: "items", Screen: MonthsPage },
  { name: "Receipts", address: RECEIPTS_ADDRESS, counts: "receipts", Screen: ReceiptsPage },
  { name: "Cash", address: "/cash", counts: "cash", Screen: CashScreen },
  { name: "Bank Import", address: "/bank-import", Screen: BankImportPage },
  { name: "Runs", address: "/runs", Screen: RunsPage },
  { name: "Rules", address: "/rules", Screen: RulesPage },
  { name: "Report a Problem", address: REPORT_ADDRESS, Screen: ReportPage },
  { name: "Settings", address: "/settings", Screen: SettingsPage },
];

function MonthsPage({ lifetime, amazon, runs, months, years, held, clicks, lines, forms, links, go }: Shell) {
  const notices = <QuitRefused lifetime={lifetime} />;
  const run = bothCards(runs.receipts, runs.view);
  return (
    <Months {...{ months, years, held, clicks, lines, forms, run, links, notices }} onGo={go}>
      <UpdateNotice lifetime={lifetime} />
      <AmazonBanner amazon={amazon}>
        <StuckPanel {...amazonProblem(amazon.view.problemId, run)} links={links} level={2} />
      </AmazonBanner>
      <BringIn runs={runs} links={links} />
      <RunPanel runs={runs} links={links} />
    </Months>
  );
}

function ReceiptsPage({ lifetime, search, receipts, links }: Shell) {
  return (
    <ReceiptsScreen receipts={receipts} asked={receiptAskedFor(search)} links={links}>
      <QuitRefused lifetime={lifetime} />
    </ReceiptsScreen>
  );
}

function CashScreen({ lifetime, months, cash, readCount, clicks, links, go }: Shell) {
  return (
    <CashPage months={months} waiting={cash} readCount={readCount} clicks={clicks} links={links} onGo={go}>
      <QuitRefused lifetime={lifetime} />
    </CashPage>
  );
}

function BankImportPage({ lifetime, runs, keptImport, links, go }: Shell) {
  return (
    <BankImport runs={runs} kept={keptImport} links={links} onGo={go}>
      <QuitRefused lifetime={lifetime} />
    </BankImport>
  );
}

function RunsPage({ lifetime, runs, keptRuns, readCount, links }: Shell) {
  return (
    <RunHistory readCount={readCount} runs={runs} kept={keptRuns} links={links}>
      <QuitRefused lifetime={lifetime} />
    </RunHistory>
  );
}

function RulesPage({ lifetime, rules, readCount }: Shell) {
  return (
    <Rules rules={rules} readCount={readCount}>
      <QuitRefused lifetime={lifetime} />
    </Rules>
  );
}

function ReportPage({ lifetime, search, met, report, dispatchReport }: Shell) {
  return (
    <ReportProblem asked={problemIn(search)} met={met} state={report} dispatch={dispatchReport}>
      <QuitRefused lifetime={lifetime} />
    </ReportProblem>
  );
}

function SettingsPage({ lifetime, links, setup }: Shell) {
  return (
    <Settings links={links} setup={setup} updateFailed={lifetime.view.updateFailed}>
      <QuitRefused lifetime={lifetime} />
    </Settings>
  );
}

export function App() {
  const lifetime = useLifetime();
  const setup = useSetup();
  if (lifetime.view.stopped) return <Stopped words={lifetime.view.stopped} />;
  // First run: the screens read nothing until Google takes this Mac's sign-in and a tool spreadsheet is
  // picked. Under npm run app, setup answers ready at once.
  if (!setup.view.ready) return <Setup setup={setup} />;
  return <Workspace lifetime={lifetime} setup={setup} />;
}

function Workspace({ lifetime, setup }: { lifetime: Lifetime; setup: SetupHook }) {
  // Leaving a page asks first while something is typed on a form. The forms are made after the pages.
  const leaveRef = useRef<FormClicks["leave"]>((then) => then());
  const { page, search, follow, go } = usePage(PAGES, leaveRef);
  // Run Without Amazon starts its run through the run panel, which is made after the Amazon hook.
  const startRef = useRef<Runs["start"]>(() => {});
  const startRun = useCallback((kind: RunKind, opts: { amazon: "skip" }) => startRef.current(kind, opts), []);
  const amazon = useAmazon(startRun);

  // A run that ends changes the sheet and the log, so the open screen reads again, and may have used Amazon.
  const [runsEnded, setRunsEnded] = useState(0);
  const { read: readAmazon } = amazon;
  const runEnded = useCallback(() => {
    setRunsEnded((n) => n + 1);
    readAmazon();
  }, [readAmazon]);
  const keptRuns = useKeptRuns();
  const keptImport = useKeptImport();
  const keptItems = useKeptItems();
  const keptLines = useKeptLines();
  const keptForms = useKeptForms();
  const keptReceipts = useKeptReceipts();
  const keptRules = useKeptRules();
  const keptCash = useKeptCash();
  const runs = useRuns(runEnded, {
    onAmazonRefused: amazon.runRefused,
    startBlocked: amazon.view.startBlocked,
    // A click on an item or an offer, a line's or a rule's save, adding cash withdrawals, or the filing
    // of a form, holds back every other: `heldReason` below has it from here.
    clicksBlocked:
      sendingReason(keptItems.state) ??
      sendingReason(keptLines.state) ??
      formSending(keptForms.state) ??
      sendingReason(keptLines.offer.state) ??
      sendingReason(keptRules.state) ??
      cashSending(keptCash.state),
    // The receipts' line holds none of them back: the server does all clicks one after the other, each checks afresh what it
    // changes, and one from the line lets the others go first.
    receiptsSaving: receiptSaving(keptReceipts.state),
  });
  // So does a run on another Mac or the command line: the open screen reads again when one of those ends too.
  const readCount = runsEnded + runs.view.endedElsewhere;
  const months = useMonths(readCount);
  const monthsView = months.read.state === "shown" ? months.read.view : null;
  const years = useFinishedYears(monthsView);
  const openedLines = useMemo(() => openedMonthLines(monthsView, years.reads), [monthsView, years.reads]);
  const counts = {
    items: sidebarCount(months.read),
    receipts: receiptsCount(keptReceipts.state),
    cash: cashCount(months.read),
  };
  const undoing = isSending(keptRuns.state.undo) || isSending(keptReceipts.state.undo);
  const held = heldReason(runs.click, undoing, runs.view.banner);
  // The problems the stuck panels and the report buttons showed, in the order they came: one drawn again on the way back to
  // its screen isn't a new one. The sidebar's Report a Problem opens on the last.
  const [metProblems, setMetProblems] = useState<readonly string[]>([]);
  const onMet = useCallback((id: string) => setMetProblems((ids) => (ids.includes(id) ? ids : [...ids, id])), []);
  const links = useMemo(() => ({ onReport: go, onMet }), [go, onMet]);
  const around = { months, held, refresh: runs.refresh, links };
  const clicks = useItemClicks(keptItems, around);
  const lines = useLineForm(keptLines, { ...around, opened: openedLines });
  const forms = useForms(keptForms, around);
  const receipts = useReceipts(keptReceipts, readCount, runs, undoing);
  const quitting = useQuit(keptReceipts, lifetime);
  const rules = useRules(keptRules, around);
  const cash = useCashWaiting(keptCash, around);
  useEffect(() => {
    startRef.current = runs.start;
  }, [runs.start]);
  useEffect(() => {
    leaveRef.current = forms.leave;
  });

  // Sign In Now's run starts on the server once signed in: the run panel looks for it, or says why it didn't start.
  const { refresh, notice } = runs;
  const { runStarted, runRefused, runProblemId } = amazon.view;
  useEffect(() => {
    if (runStarted) void refresh();
  }, [runStarted, refresh]);
  useEffect(() => {
    if (runRefused) notice(runRefused, runProblemId);
  }, [runRefused, runProblemId, notice]);

  const [report, dispatchReport] = useReducer(reportReducer, noReport);

  const isOnReceipts = page.Screen === ReceiptsPage;
  const cameBack = receiptsBack(keptReceipts.state);
  const { dispatch: dispatchReceipts } = keptReceipts;
  const isSeen = isOnReceipts && cameBack !== null;
  useEffect(() => {
    if (isSeen) dispatchReceipts({ type: "back-seen" });
  }, [isSeen, dispatchReceipts]);

  return (
    <div className="app">
      <aside className="sidebar" aria-label="Main">
        <div className="sidebar__crest" aria-hidden="true">
          <span className="crest-mark">ACU</span>
          <span className="label">Int'l Books</span>
        </div>
        {PAGES.map((to) => {
          const count = to.counts && counts[to.counts];
          return (
            <a
              key={to.address}
              className="nav-item"
              href={to.address}
              aria-current={to === page ? "page" : undefined}
              onClick={(event) => follow(event, to)}
            >
              {to.name}
              {count && (
                <>
                  {" "}
                  <span className="nav-item__count" aria-hidden="true">
                    {count.shown}
                  </span>
                  <span className="only-spoken">{count.said}</span>
                </>
              )}
            </a>
          );
        })}
        <button
          type="button"
          className="sidebar__quit"
          disabled={lifetime.view.quit.disabled}
          onClick={() => forms.leave(quitting.ask)}
        >
          {lifetime.view.quit.label}
        </button>
      </aside>
      <div className="workspace">
        {runs.view.banner && (
          <p id={BANNER_ID} className="run-banner" role="status">
            {runs.view.banner}
          </p>
        )}
        {/* The status line below says it to a screen reader. */}
        {!isOnReceipts && cameBack && (
          <p className="run-banner">
            {cameBack.says}{" "}
            <a className="link" href="/receipts" onClick={(event) => go(event, "/receipts")}>
              {cameBack.open}
            </a>
          </p>
        )}
        {/* Here, so that a click's end is said on whichever page the admin is by then. */}
        <p className="only-spoken" role="status">
          {itemsStatus(keptItems.state)}
        </p>
        <p className="only-spoken" role="status">
          {linesStatus(keptLines.state)}
        </p>
        <p className="only-spoken" role="status">
          {formsStatus(keptForms.state)}
        </p>
        <p className="only-spoken" role="status">
          {offerStatus(keptLines.offer.state, keptLines.state)}
        </p>
        <p className="only-spoken" role="status">
          {rulesStatus(keptRules.state)}
        </p>
        <p className="only-spoken" role="status">
          {cashCardStatus(keptCash.state)}
        </p>
        <p className="only-spoken" role="status">
          {receiptsStatus(keptReceipts.state)}
        </p>
        <page.Screen
          search={search}
          lifetime={lifetime}
          amazon={amazon}
          runs={runs}
          keptRuns={keptRuns}
          keptImport={keptImport}
          months={months}
          years={years}
          held={held}
          clicks={clicks}
          lines={lines}
          forms={forms}
          receipts={receipts}
          rules={rules}
          cash={cash}
          readCount={readCount}
          links={links}
          go={go}
          met={metProblems.at(-1) ?? null}
          report={report}
          dispatchReport={dispatchReport}
          setup={setup}
        />
      </div>
      <AmazonDialog amazon={amazon} />
      <DiscardDialog question={forms.question} />
      <QuitDialog quitting={quitting} />
    </div>
  );
}

/** Why Quit was refused, on every screen: Quit is in the sidebar. */
function QuitRefused({ lifetime }: { lifetime: Lifetime }) {
  const { problem } = lifetime.view;
  if (!problem) return null;
  return (
    <p className="notice" role="alert">
      {problem}
    </p>
  );
}

/** What this launch's update did, with Dismiss. */
function UpdateNotice({ lifetime }: { lifetime: Lifetime }) {
  const { notice } = lifetime.view;
  if (!notice) return null;
  return (
    <section className="notice update-notice" aria-label="Update" role="status">
      <div className="update-notice__text">
        <p>{notice.text}</p>
        {notice.releases.map((release) => (
          <div key={release.heading ?? "only"}>
            {release.heading && <p className="label update-notice__version">{release.heading}</p>}
            <ul className="update-notice__notes">
              {release.notes.map((note) => (
                <li key={note}>{note}</li>
              ))}
            </ul>
          </div>
        ))}
      </div>
      <button
        type="button"
        className="btn btn--secondary"
        disabled={notice.dismiss.disabled}
        onClick={lifetime.dismiss}
      >
        {notice.dismiss.label}
      </button>
    </section>
  );
}

/** Instead of the screens once the app has stopped: after Quit, the idle stop, or a page from an earlier launch. */
function Stopped({ words }: { words: { title: string; text: string } }) {
  return (
    <main className="stopped">
      <section className="card stopped__card" role="status">
        <span className="crest-mark" aria-hidden="true">
          ACU
        </span>
        <h1 className="card-title">{words.title}</h1>
        <p className="muted">{words.text}</p>
      </section>
    </main>
  );
}

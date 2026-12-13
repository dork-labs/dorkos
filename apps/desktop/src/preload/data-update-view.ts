/**
 * What the start-up page says ("Updating your data", "Starting DorkOS"), worked out from what the shell
 * sends ({@link describeDataUpdateView}), and the thin step that writes it into
 * the page ({@link applyDataUpdatePage}).
 *
 * Imported only by `data-update.ts`, so the sandboxed preload stays one file.
 *
 * @module preload/data-update-view
 */
import { STARTUP_TIMEOUT_MS } from '../shared/boot-timeouts';
import {
  DATA_UPDATE_STEP_NAMES,
  failedTitle,
  type DataUpdateView,
  type StartKind,
} from '../shared/data-update-page';

/**
 * How long a start with no update runs before its window shows the clock. A
 * plain start is usually quick, and a counting clock makes a short wait look long.
 *
 * @internal Exported for testing.
 */
export const PLAIN_START_CLOCK_DELAY_MS = 5_000;

/** One segment of the step bar: done, the step running now, or still to come. */
type StepSegment = 'done' | 'now' | 'todo';

/** Everything the page shows, as text and flags. */
export interface DataUpdatePage {
  state: 'running' | 'failed';
  /** The running screen's heading: "Updating your data", or "Starting DorkOS" with no update. */
  runningTitle: string;
  /** "This happens once after an update…", only while data is updated. */
  note: string;
  /** The step's name, "Backing up", or `null` while the step is unknown. */
  stepName: string | null;
  /**
   * "Step 2 of 4", or `null` while the step is unknown and whenever no data is
   * updated (hides it and the bar).
   */
  step: string | null;
  /**
   * Time since the window opened: "12 s", "2 min", "2 min 10 s", "1 h 4 min".
   * Empty while a start with no update is under {@link PLAIN_START_CLOCK_DELAY_MS}.
   */
  elapsed: string;
  /** One segment per step; empty while the step is unknown. */
  segments: StepSegment[];
  /** The failed screen's heading: an update, a new install's first setup, or the start. */
  title: string;
  /**
   * What became of the data: "Nothing was changed. Your data is as it was."
   * or "Your data was updated."; empty when no update ran.
   */
  dataNote: string;
  /** The failed screen's notice line, by cause. */
  notice: string;
  /**
   * The raw error's first line (Copy details carries the rest). Empty when the
   * shell stopped the update: its words would only repeat the notice.
   */
  detail: string;
}

/**
 * Elapsed time as the page writes it: seconds, then minutes and seconds, then
 * hours and minutes, a zero part dropped ("2 min", "1 h"). The same words as
 * the CLI's (the server's `formatElapsed`).
 *
 * @param ms - Milliseconds elapsed; negative counts as none.
 * @internal Exported for testing.
 */
export function formatElapsed(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  if (s < 60) return `${s} s`;
  if (s < 3600) return s % 60 ? `${Math.floor(s / 60)} min ${s % 60} s` : `${s / 60} min`;
  const h = Math.floor(s / 3600);
  const min = Math.floor((s % 3600) / 60);
  return min ? `${h} h ${min} min` : `${h} h`;
}

/**
 * The failed screen's notice: what happened, naming the step when it is known.
 * A stop in the last step, the server's own start, is the start's to explain,
 * not the data's: it uses the start-up watchdog's words. So does any stop in a
 * start with no update.
 *
 * @param cause - Why the start stopped.
 * @param step - "Step 3 of 4", or `null`.
 * @param starting - Whether it stopped in the last step, starting DorkOS.
 * @param kind - The kind of start: it names what stopped when the step is unknown.
 * @internal Exported for testing.
 */
export function failedNotice(
  cause: 'error' | 'stalled' | 'too-long',
  step: string | null,
  starting = false,
  kind: StartKind = 'update'
): string {
  const start = starting || kind === 'start';
  if (start && cause === 'stalled') return 'DorkOS stopped responding while starting.';
  if (start && cause === 'too-long') {
    return `DorkOS took over ${STARTUP_TIMEOUT_MS / 60_000} minutes to start, so it was stopped.`;
  }
  if (kind === 'start') return 'DorkOS stopped with an error while starting.';
  const what = step ?? (kind === 'setup' ? 'Setup' : 'The update');
  if (cause === 'stalled') return `${what} stopped responding.`;
  if (cause === 'too-long') return `${what} took too long, so it was stopped.`;
  return `${what} stopped with an error.`;
}

/** What the failed screen says became of the data, only when an update ran. */
function dataNote(view: Extract<DataUpdateView, { state: 'failed' }>): string {
  if (view.kind !== 'update') return '';
  return view.changed ? 'Your data was updated.' : 'Nothing was changed. Your data is as it was.';
}

/** The first non-empty line of an error: the message, without a stack under it. */
function firstLine(error: string): string {
  return error.split(/\r?\n/).find((line) => line.trim() !== '') ?? '';
}

/**
 * Work out what the page shows.
 *
 * @param view - What the shell sent.
 * @param now - The current time, in the same clock as `view.openedAt`.
 */
export function describeDataUpdateView(view: DataUpdateView, now: number): DataUpdatePage {
  const known = view.step !== null && view.total !== null && view.total > 0;
  const total = known ? view.total! : 0;
  const step = known ? Math.min(Math.max(view.step!, 1), total) : 0;
  const stepText = known ? `Step ${step} of ${total}` : null;
  // Names fit only the four steps the server sends; any other count shows numbers alone.
  const names: readonly string[] = DATA_UPDATE_STEP_NAMES;
  const failed = view.state === 'failed' ? view : null;
  const starting = known && total === names.length && step === total;
  // Only an update counts its steps and draws the bar. Any other start names
  // just the server's own two steps, which it runs whatever else happened.
  const counted = view.kind === 'update' && known;
  const ownStep = view.step === 3 || view.step === 4 ? names[view.step - 1]! : null;
  const runningTitle = view.kind === 'update' ? 'Updating your data' : 'Starting DorkOS';
  const named = counted ? (total === names.length ? names[step - 1]! : null) : ownStep;
  // A step named like the title says nothing new: "Starting DorkOS / 1 min 15 s".
  const stepName = named === runningTitle ? null : named;
  const sinceOpened = now - view.openedAt;
  // An update counts from the start; a plain start only once it is slow.
  const clock = view.kind === 'update' || sinceOpened >= PLAIN_START_CLOCK_DELAY_MS;
  return {
    state: view.state,
    runningTitle,
    note:
      view.kind === 'update' ? 'This happens once after an update. It can take a few minutes.' : '',
    stepName,
    step: counted ? stepText : null,
    elapsed: clock ? formatElapsed(sinceOpened) : '',
    segments: counted
      ? Array.from({ length: total }, (_, i) =>
          i + 1 < step ? 'done' : i + 1 === step ? 'now' : 'todo'
        )
      : [],
    title: failed ? failedTitle(failed) : '',
    dataNote: failed ? dataNote(failed) : '',
    notice: failed ? failedNotice(failed.cause, stepText, starting, failed.kind) : '',
    detail: failed?.cause === 'error' ? firstLine(failed.error) : '',
  };
}

/** Write `text` only when it changed, so a live region never repeats itself. */
function setText(el: HTMLElement | null, text: string): void {
  if (el && el.textContent !== text) el.textContent = text;
}

/**
 * Write {@link DataUpdatePage} into the page. Touches only what changed: the
 * step line is a live region, and rewriting it every second would announce it
 * every second.
 *
 * @param doc - The page's document.
 * @param page - What to show.
 */
export function applyDataUpdatePage(doc: Document, page: DataUpdatePage): void {
  const byId = (id: string) => doc.getElementById(id);
  byId('running')!.hidden = page.state !== 'running';
  byId('failed')!.hidden = page.state !== 'failed';

  setText(byId('running-title'), page.runningTitle);
  setText(byId('note'), page.note);
  byId('note')!.hidden = page.note === '';

  // The step line stays in the page while empty: a live region has to exist
  // before its first words, or a screen reader may never read them.
  const stepKnown = page.step !== null;
  byId('step-name-separator')!.hidden = page.stepName === null || !stepKnown;
  // With no step or no clock there is nothing to separate: the line stays empty.
  byId('step-separator')!.hidden = (page.stepName === null && !stepKnown) || page.elapsed === '';
  setText(byId('step-name'), page.stepName ?? '');
  setText(byId('step-count'), page.step ?? '');
  setText(byId('elapsed'), page.elapsed);
  byId('elapsed')!.hidden = page.elapsed === '';

  const bar = byId('bar')!;
  bar.hidden = !stepKnown;
  if (stepKnown) {
    const total = page.segments.length;
    while (bar.children.length < total) bar.append(doc.createElement('span'));
    while (bar.children.length > total) bar.lastElementChild!.remove();
    page.segments.forEach((segment, i) => {
      const className = segment === 'todo' ? '' : segment;
      if (bar.children[i]!.className !== className) bar.children[i]!.className = className;
    });
    bar.setAttribute('aria-valuemax', String(total));
    bar.setAttribute('aria-valuenow', String(page.segments.filter((s) => s === 'done').length));
    bar.setAttribute('aria-valuetext', page.step!);
  }

  setText(byId('failed-title'), page.title);
  setText(byId('data-note'), page.dataNote);
  byId('data-note')!.hidden = page.dataNote === '';
  setText(byId('failed-notice'), page.notice);
  setText(byId('detail'), page.detail);
  byId('detail')!.hidden = page.detail === '';
}

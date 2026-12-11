/**
 * What the "Updating your data" page says, worked out from what the shell
 * sends ({@link describeDataUpdateView}), and the thin step that writes it into
 * the page ({@link applyDataUpdatePage}).
 *
 * Imported only by `data-update.ts`, so the sandboxed preload stays one file.
 *
 * @module preload/data-update-view
 */
import { STARTUP_TIMEOUT_MS } from '../shared/boot-timeouts';
import { DATA_UPDATE_STEP_NAMES, type DataUpdateView } from '../shared/data-update-page';

/** One segment of the step bar: done, the step running now, or still to come. */
export type StepSegment = 'done' | 'now' | 'todo';

/** Everything the page shows, as text and flags. */
export interface DataUpdatePage {
  state: 'running' | 'failed';
  /** The step's name, "Backing up your data", or `null` while the step is unknown. */
  stepName: string | null;
  /** "Step 2 of 4", or `null` while the step is unknown (hides it, its name and the bar). */
  step: string | null;
  /** Time since the window opened: "12 s", "2 min", "2 min 10 s", "1 h 4 min". */
  elapsed: string;
  /** One segment per step; empty while the step is unknown. */
  segments: StepSegment[];
  /** The failed screen's heading: an update, or a new install's first setup. */
  title: string;
  /** "Nothing was changed. Your data is as it was.", or empty when that is not true. */
  unchanged: string;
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
 * not the data's: it uses the start-up watchdog's words.
 *
 * @param cause - Why the update stopped.
 * @param step - "Step 3 of 4", or `null`.
 * @param starting - Whether it stopped in the last step, starting DorkOS.
 */
export function failedNotice(
  cause: 'error' | 'stalled' | 'too-long',
  step: string | null,
  starting = false
): string {
  if (starting && cause === 'stalled') return 'DorkOS stopped responding while starting.';
  if (starting && cause === 'too-long') {
    return `DorkOS took over ${STARTUP_TIMEOUT_MS / 60_000} minutes to start, so it was stopped.`;
  }
  if (cause === 'stalled') return `${step ?? 'The update'} stopped responding.`;
  if (cause === 'too-long') return `${step ?? 'The update'} took too long, so it was stopped.`;
  return `${step ?? 'The update'} stopped with an error.`;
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
  const stepName = known && total === names.length ? names[step - 1]! : null;
  const failed = view.state === 'failed' ? view : null;
  const starting = known && total === names.length && step === total;
  return {
    state: view.state,
    stepName,
    step: stepText,
    elapsed: formatElapsed(now - view.openedAt),
    segments: Array.from({ length: total }, (_, i) =>
      i + 1 < step ? 'done' : i + 1 === step ? 'now' : 'todo'
    ),
    title: failed?.firstBoot ? 'Couldn’t set up your data' : 'Couldn’t update your data',
    // Not on a first install, which had nothing to keep, nor once the data was updated.
    unchanged:
      failed && !failed.firstBoot && !failed.changed
        ? 'Nothing was changed. Your data is as it was.'
        : '',
    notice: failed ? failedNotice(failed.cause, stepText, starting) : '',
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

  // The step line stays in the page while empty: a live region has to exist
  // before its first words, or a screen reader may never read them.
  const stepKnown = page.step !== null;
  byId('step-name-separator')!.hidden = page.stepName === null;
  byId('step-separator')!.hidden = !stepKnown;
  setText(byId('step-name'), page.stepName ?? '');
  setText(byId('step-count'), page.step ?? '');
  setText(byId('elapsed'), page.elapsed);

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
  setText(byId('unchanged'), page.unchanged);
  byId('unchanged')!.hidden = page.unchanged === '';
  setText(byId('failed-notice'), page.notice);
  setText(byId('detail'), page.detail);
  byId('detail')!.hidden = page.detail === '';
}

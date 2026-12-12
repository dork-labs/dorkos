/**
 * Singleton TanStack Query client — shared across the app and importable
 * by non-React code (e.g. the SSE reconnection handler) via dynamic import.
 *
 * Error handling strategy:
 * - QueryCache.onError: Logs all query errors for telemetry. Shows toast only
 *   when the query opts in via `meta.showToastOnError`.
 * - MutationCache.onError: Shows a toast for all failed mutations, unless the
 *   mutation opts out via `meta.suppressErrorToast`. A mutation's own `onError`
 *   does NOT replace this one — TanStack awaits the cache handler and then the
 *   mutation's, so both fire. Opt out via `meta` when the surface already
 *   renders the failure itself (e.g. an inline form error), or the user sees
 *   the same problem reported twice in two different voices.
 *
 *   A surface that renders ONE specific failure itself (with a way out) opts
 *   out of that failure alone via `meta.isShownInline(error)`, asked when the
 *   failure lands. It must answer false once the surface is gone (closed
 *   before the server answered), or nobody sees the failure at all; every other
 *   failure of the same mutation still toasts.
 *
 *   A mutation that can offer a way forward sets `meta.errorAction(error,
 *   variables)`, whose answer replaces the toast's "Report" button.
 *
 *   Prefer `meta.errorLabel` over opting out. This handler is the only failure
 *   report that always reaches the user: it runs on the mutation itself
 *   (`mutation.js:148`), whereas a `mutate(…, { onError })` callback is
 *   dispatched only while the observer still has listeners
 *   (`mutationObserver.js:77`) — so it is skipped when the component unmounted
 *   or a second `mutate()` superseded the first. A surface that opts out and
 *   handles the error at the call site is a surface that can fail in silence.
 *
 * throwOnError is NOT set globally — it's opt-in per query:
 * - Background/polling queries: never throw (stale data > crashed page)
 * - Critical page content: use throwOnError + QueryErrorResetBoundary
 * - Optional widget data: handle isError inline in the component
 *
 * @module shared/lib/query-client
 */
import {
  QueryClient,
  QueryCache,
  MutationCache,
  type QueryClientConfig,
} from '@tanstack/react-query';
import { toast } from 'sonner';
import { STEP_UP_REQUIRED_CODE } from '@dorkos/shared/step-up';

import { QUERY_TIMING } from './constants';
import { addBreadcrumb } from './breadcrumbs';
import { awayFromTheComputerSentence } from './server-sentence';
import { STEP_UP_NOT_CONFIRMED_MESSAGE } from './action-step-up-signal';

/**
 * Open the feedback dialog as a bug report from an error toast's "Report" action.
 *
 * The toast handlers run OUTSIDE React (they are cache callbacks, not
 * components), so they reach the dialog through its shared store. The store is
 * imported lazily — a static import from this widely-imported module into
 * `shared/model` risks an import cycle (`shared/model` re-exports code that
 * imports this file), the same reason `event-stream-context.tsx` reaches back
 * here with a dynamic import. `getState()` is the store's out-of-React seam.
 *
 * @param message - A prefilled message stub (the action name plus the error).
 */
function reportBugFromToast(message: string): void {
  void import('@/layers/shared/model/feedback-dialog/feedback-dialog-store').then((m) =>
    m.useFeedbackDialogStore.getState().openFeedback({ kind: 'bug', message })
  );
}

/** A button on a failure toast. */
interface ToastAction {
  /** What the button says. */
  label: string;
  /** What pressing it does. */
  onClick: () => void;
}

/** The "Report" toast action that opens a prefilled bug report. */
function reportAction(message: string): ToastAction {
  return { label: 'Report', onClick: () => reportBugFromToast(message) };
}

/**
 * Is this cache entry kept current by a durable subscription of its own?
 *
 * A query that declares `meta.streamOwned` is hydrated once by its read and
 * written from then on by a stream that resumes from a cursor and is gap-free.
 * Re-reading it is not a re-sync but a step backwards: the GET answers with
 * whatever page the server returns — a room's history read returns only the
 * TRAILING page — and it lands over anything the socket delivered while it was
 * in flight, which nothing re-delivers.
 *
 * So a broom that sweeps the whole cache has to be told what to leave alone.
 * `installReconnectInvalidation` is the one that does, and the flag is checked
 * rather than the key so `shared` never has to name a key an upper layer owns.
 *
 * @param query - Any query the cache holds.
 * @returns True when only its own stream may write it.
 */
export function isStreamOwnedQuery(query: { meta?: Record<string, unknown> }): boolean {
  return query.meta?.streamOwned === true;
}

/**
 * Whether an error is the browser's own "this request was abandoned" signal
 * rather than something the request did wrong.
 *
 * Checked by name, not `instanceof DOMException`: the undici polyfill under
 * jsdom throws a plain `Error` with the same name.
 */
function isAbortError(error: unknown): boolean {
  return error instanceof Error && error.name === 'AbortError';
}

/**
 * Build the app's QueryClient configuration.
 *
 * A factory rather than a shared object because a QueryCache and a MutationCache
 * are stateful — handing the same instances to two clients would let one leak
 * into the other.
 *
 * Exported so a test can stand up a throwaway client carrying the *real* error
 * policy instead of re-declaring it. Re-declaring it is how a test that asserts
 * "this surface never shows the generic toast" quietly stops asserting anything.
 *
 * @returns A fresh configuration, caches included.
 * @internal Exported for testing.
 */
export function createQueryClientConfig(): QueryClientConfig {
  return {
    queryCache: new QueryCache({
      onError: (error, query) => {
        // A fetch the BROWSER cut off is not a failure. Chrome rejects every
        // in-flight request with `AbortError` ("The user aborted a request.")
        // when the document is reloaded, navigated away from, or put to sleep,
        // and nothing in DorkOS aborts without a timeout — which throws under
        // its own name and gets its own sentence in `http-client.ts`. TanStack
        // already drops its own cancellations before this handler; the
        // browser's deserve the same silence. Logging them made every reload
        // print one red line per polling query, and the operator read them as
        // a bug in the app (DOR-1832).
        if (isAbortError(error)) return;
        console.error('[dorkos:query-error]', {
          queryKey: query.queryKey,
          error: error.message,
        });
        addBreadcrumb('query_error', `${String(query.queryKey[0] ?? 'query')}: ${error.message}`);
        if (query.meta?.showToastOnError) {
          const label = (query.meta.errorLabel as string) ?? 'Couldn’t load that. Try again.';
          toast.error(label, { action: reportAction(`${label}: ${error.message}`) });
        }
      },
    }),
    mutationCache: new MutationCache({
      onError: (error, variables, _onMutateResult, mutation) => {
        console.error('[dorkos:mutation-error]', { error: error.message });
        // Recorded under `query_error`, which the breadcrumb enum uses for any
        // failed data operation (query or mutation) — the bug-report trail only
        // needs "a data call failed here", not the query/mutation distinction,
        // so the enum stays small. The message is prefixed with the mutation key.
        addBreadcrumb(
          'query_error',
          `${String(mutation.options?.mutationKey?.[0] ?? 'mutation')}: ${error.message}`
        );
        if (mutation.meta?.suppressErrorToast) return;
        // "Confirm it's you" closed without confirming (DOR-3234): the person
        // chose not to, and nothing changed, so it is not a failure to report.
        // A change that reports through this toast (it names an `errorLabel`)
        // still says nothing changed, calmly and with no Report action: saying
        // nothing left the control looking as if the change went through
        // (DOR-4909). One with no label, or one that shows it inline, says it
        // in its own words, so it is never said twice.
        const isShownInline = mutation.meta?.isShownInline as
          ((error: Error) => boolean) | undefined;
        if ((error as Error & { code?: unknown }).code === STEP_UP_REQUIRED_CODE) {
          if (typeof mutation.meta?.errorLabel === 'string' && !isShownInline?.(error)) {
            toast(STEP_UP_NOT_CONFIRMED_MESSAGE);
          }
          return;
        }
        if (isShownInline?.(error)) return;
        // `errorLabel` names the action in the user's terms; the server's own
        // sentence says why. The authored line is the HEADLINE and the raw text
        // is the description under it (DOR-1755): they used to be joined with an
        // em dash into one line, which put "ENOENT: no such file or directory"
        // in the same breath as the sentence written for a person, and the house
        // rule bans the dash anyway.
        // Refused because of where this device is (the network, or away from the
        // computer DorkOS runs on): by design, not a fault, so said calmly
        // with no Report action.
        const away = awayFromTheComputerSentence(error);
        if (away) {
          toast(away);
          return;
        }
        const label = mutation.meta?.errorLabel as string | undefined;
        // `errorToastId` collapses repeats. A mutation a person can only fire
        // once wants one toast per failure; a mutation they can fire ten times
        // in three seconds — tapping a reaction in a room that has stopped
        // answering — wants the tenth failure to REPLACE the first line rather
        // than stack a column of identical ones. Sonner keys on the id.
        const id = mutation.meta?.errorToastId as string | undefined;
        const headline = label ?? 'That didn’t work. Try again.';
        // Every failure toast now carries a "Report" action that opens a
        // prefilled bug report — the highest-intent moment to capture one. The
        // report still gets both halves on one line, because that is a bug
        // report and not something a person has to read at a glance.
        //
        // The `id` (when set) still collapses repeats; it is merged into the
        // same options object as the action.
        //
        // `errorAction` lets a mutation offer something better than a report:
        // a send that failed because the server was down wants "Retry", which
        // only the mutation knows how to do (DOR-3481). It is asked with the
        // failed call's own variables, and answering `undefined` keeps Report.
        const errorAction = mutation.meta?.errorAction as
          ((error: Error, variables: unknown) => ToastAction | undefined) | undefined;
        toast.error(headline, {
          description: error.message,
          action: errorAction?.(error, variables) ?? reportAction(`${headline}: ${error.message}`),
          ...(id !== undefined ? { id } : {}),
        });
      },
    }),
    defaultOptions: {
      queries: {
        staleTime: QUERY_TIMING.DEFAULT_STALE_TIME_MS,
        retry: QUERY_TIMING.DEFAULT_RETRY,
        // **Coming back to the tab is not a reason to ask again (DOR-2896).**
        // TanStack's default re-reads every mounted query older than its
        // staleTime each time the tab is shown, so one glance back at DorkOS
        // after half a minute fired a request per mounted list, row and badge.
        // The two ways data really goes stale are covered without it: while the
        // event stream is up, its events update or invalidate what they own;
        // and a tab hidden past the stream's grace period
        // (`SSE_RESILIENCE.VISIBILITY_GRACE_MS`) drops the stream, so showing it
        // again reconnects, and the reconnect invalidates every non-stream query
        // once (`event-stream-context.tsx`). A query whose data changes outside
        // DorkOS with no event to say so opts back in with
        // `refetchOnWindowFocus: true`. A polling query now catches up on its
        // next tick rather than the moment the tab is shown.
        refetchOnWindowFocus: false,
      },
    },
  };
}

/** Application-wide QueryClient singleton. */
export const queryClient = new QueryClient(createQueryClientConfig());

/**
 * A page older than its server sends no change (DOR-5515).
 *
 * A tab left open across an update keeps running the old app. If the update
 * renamed an API path, the old page's next change goes to a path that is gone,
 * and the button says something wrong about what happened (the hold's Cancel
 * read a `404` as "Too late to cancel" while the action still ran).
 *
 * The server names its version on every `/api` answer
 * (`@dorkos/shared/app-version`). This window's `fetch` remembers the first one
 * it heard and, once an answer names another, holds every change (POST, PUT,
 * PATCH, DELETE) without sending it and asks the person to reload. Reads still
 * go: they change nothing, and they are how a quiet tab finds out. Each change
 * also carries the remembered version, so a change that is the very first call
 * after an update is refused by the server before any route runs, and is held
 * the same way. The two `XMLHttpRequest` uploads (they need upload progress)
 * ask the same state through {@link appVersionHeadersForChange} and
 * {@link noteAppVersionAnswer}.
 *
 * A held change never settles. Rejecting it would hand every caller an error to
 * word, and a wrong sentence is what this exists to stop; the page is reloading
 * or asking to. The baseline is this page's own first answer, never the build's
 * number, so a dev server (always `0.0.0`) and a desktop app (app and server
 * update together, and the window reloads with them) never trip it.
 *
 * Plain module state with a `useSyncExternalStore`-compatible pair, like
 * `./person-step-up-signal`, so the base layer stays free of React.
 *
 * @module shared/lib/app-version-guard
 */
import {
  APP_VERSION_CHANGED_CODE,
  APP_VERSION_HEADER,
  EXPECTED_APP_VERSION_HEADER,
} from '@dorkos/shared/app-version';

/** Methods that change nothing; everything else is a change. */
const READ_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

/** The server version this page first heard, or `null` before any answer. */
let baseline: string | null = null;
let outdated = false;
const listeners = new Set<() => void>();

/** Whether this page is older than its server, so changes wait for a reload. */
export function getAppOutdated(): boolean {
  return outdated;
}

/** Subscribe to {@link getAppOutdated}; returns the unsubscribe. */
export function subscribeAppOutdated(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function markOutdated(): void {
  if (outdated) return;
  outdated = true;
  listeners.forEach((listener) => listener());
}

/**
 * Forget what this page heard. Tests only.
 *
 * @internal Exported for testing.
 */
export function resetAppVersionForTests(): void {
  baseline = null;
  outdated = false;
}

/** A promise that never settles: the held change waits for the reload. */
function held(): Promise<Response> {
  return new Promise<Response>(() => {});
}

/** Remember the version an answer names, and mark this page outdated when it moved. */
function noteVersion(version: string | null): void {
  if (version === null) return;
  if (baseline === null) baseline = version;
  else if (version !== baseline) markOutdated();
}

/** Whether a refusal is the server's "this page is older" one, reading a copy. */
async function refusedAsOutdated(res: Response): Promise<boolean> {
  if (res.status !== 409) return false;
  const body = (await res
    .clone()
    .json()
    .catch(() => null)) as { code?: unknown } | null;
  return body?.code === APP_VERSION_CHANGED_CODE;
}

/**
 * The headers for a change sent without this window's `fetch` (an
 * `XMLHttpRequest` upload), or `null` while this page is outdated: then the
 * caller sends nothing and never settles, as a held `fetch` change does.
 */
export function appVersionHeadersForChange(): Record<string, string> | null {
  if (outdated) return null;
  return baseline === null ? {} : { [EXPECTED_APP_VERSION_HEADER]: baseline };
}

/**
 * Note a change's answer heard without this window's `fetch`.
 *
 * @param version - The answer's {@link APP_VERSION_HEADER}, or `null`.
 * @param status - Its HTTP status.
 * @param body - Its parsed body, or `undefined`.
 * @returns Whether it is the refusal for an outdated page: the caller then holds the change.
 */
export function noteAppVersionAnswer(
  version: string | null,
  status: number,
  body: unknown
): boolean {
  noteVersion(version);
  const code = (body as { code?: unknown } | null | undefined)?.code;
  if (status !== 409 || code !== APP_VERSION_CHANGED_CODE) return false;
  markOutdated();
  return true;
}

/**
 * Wrap a `fetch` so a page older than its own server holds its changes.
 *
 * @param base - The `fetch` to wrap.
 * @param origin - This page's origin; calls anywhere else pass through untouched.
 * @internal Exported for testing.
 */
export function appVersionAwareFetch(base: typeof fetch, origin: string): typeof fetch {
  return async (input, init) => {
    let target: URL;
    try {
      target = new URL(input instanceof Request ? input.url : String(input), origin);
    } catch {
      return base(input, init);
    }
    if (target.origin !== origin || !target.pathname.startsWith('/api/')) return base(input, init);
    const method = (
      init?.method ?? (input instanceof Request ? input.method : 'GET')
    ).toUpperCase();
    const change = !READ_METHODS.has(method);
    if (change && outdated) return held();

    let sendInit = init;
    if (change && baseline !== null) {
      const headers = new Headers(input instanceof Request ? input.headers : undefined);
      new Headers(init?.headers).forEach((value, name) => headers.set(name, value));
      headers.set(EXPECTED_APP_VERSION_HEADER, baseline);
      sendInit = { ...init, headers };
    }
    const res = await base(input, sendInit);
    noteVersion(res.headers.get(APP_VERSION_HEADER));
    if (change && (await refusedAsOutdated(res))) {
      markOutdated();
      return held();
    }
    return res;
  };
}

let installed = false;

/** Wrap this window's `fetch`, once, at startup. */
export function installAppVersionGuard(): void {
  if (installed || typeof window === 'undefined') return;
  installed = true;
  window.fetch = appVersionAwareFetch(window.fetch.bind(window), window.location.origin);
}

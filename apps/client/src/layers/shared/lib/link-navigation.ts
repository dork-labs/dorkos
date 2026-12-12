/**
 * Link seam — the single place that decides whether a link stays inside DorkOS
 * or leaves for the system browser, and dispatches it either way.
 *
 * Before this module every call site guessed. The command palette's "Open in
 * New Tab" built a URL from `window.location.href` and handed it to
 * `window.open`; in the packaged desktop app that is our own
 * `http://localhost:<port>` origin, so the shell's window-open guard — doing
 * exactly its job — sends the cockpit to Chrome. Classification now happens
 * once, here, and every navigation the app's own code initiates routes through
 * it — **markdown links in chat and in `MarkdownContent` included**, since
 * DOR-547. `MarkdownLink` confirms a click and then hands the href to
 * {@link openExternalLink}, so there is one link policy in the product rather
 * than two that disagree (see {@link DISPATCHABLE_PROTOCOLS}).
 *
 * An internal link can land in three places, chosen by
 * {@link OpenLinkOptions.target}: in place (the default), in another tab, or in
 * a second cockpit window. `tab` and `window` stay separate on purpose —
 * "another tab" and "another window" are different requests, and the tab strip
 * must not quietly eat the only way to ask for the second one.
 *
 * - **Internal** — relative, hash-only, query-only, or absolute at the app's own
 *   origin *and* landing on a route the cockpit actually serves
 *   ({@link APP_ROUTE_PATHS}). Dispatched through TanStack Router, never as a
 *   document load: a full load in the desktop renderer remounts the whole SPA
 *   and drops streaming state.
 * - **External** — everything else: other origins, `mailto:`, and same-origin
 *   paths the router does not serve (`/api/…`, `/dev`). Dispatched with
 *   `window.open`, which is what the desktop shell's `will-navigate` /
 *   window-open guards watch for; they hand it to the system browser, which is
 *   the right home for it.
 * - **Blocked** — unparsable input, and any scheme outside
 *   {@link DISPATCHABLE_PROTOCOLS}. Nothing opens, and the person is told why
 *   in one sentence rather than left watching a click do nothing. This matters
 *   because untrusted surfaces (gen-ui widgets, MCP App iframes, MCP
 *   elicitation, and every link an agent writes in chat) ask us to open links.
 *
 * @module shared/lib/link-navigation
 */
import { toast } from 'sonner';
import { APP_ROUTE_PATHS } from '@dorkos/shared/app-route-paths';
import { dorkUriFromLink } from '@dorkos/shared/dork-ref';
import { isDesktopShell } from './platform';
import { parseExtensionPagePath } from './extension-page-path';

/**
 * One toast slot for every refusal anywhere in the app. A second refused click
 * replaces the first message instead of stacking a near-identical one beside it.
 */
const REFUSAL_TOAST_ID = 'dorkos-link-refused';

/**
 * Every path the app's router serves — the definition of "internal". Lives in
 * `@dorkos/shared/app-route-paths` so the server checks the links an extension
 * hands core against the same list (spec `flow-multiproject` §7.1).
 * `app-route-paths.test.ts` builds the real router and fails if the two ever
 * drift. Static paths only; see the shared module.
 */
export { APP_ROUTE_PATHS };

const APP_ROUTE_SET: ReadonlySet<string> = new Set(APP_ROUTE_PATHS);

/**
 * The router path that serves `/r/<dork-uri>` links (DOR-5046), the second
 * family matched by shape. The route-list drift guard names it.
 *
 * @internal Exported for testing.
 */
export const DORK_LINK_ROUTE_PATHS = ['/r/$'] as const;

/**
 * Whether the router serves this pathname: one of {@link APP_ROUTE_PATHS}, an
 * extension page under `/x/<extensionId>/…` (spec `flow-multiproject` §6.5),
 * or a `/r/<dork-uri>` link. The last two are the parameterised families, so
 * they are matched by shape rather than listed; whether the extension, the
 * page or the linked thing exists is the route's question, and it answers
 * with an empty state or the not-found page.
 */
function isAppRoutePath(pathname: string): boolean {
  return (
    APP_ROUTE_SET.has(pathname) ||
    parseExtensionPagePath(pathname) !== null ||
    dorkUriFromLink(pathname) !== null
  );
}

/**
 * Schemes the seam will dispatch from any surface. Everything else is refused
 * unless {@link isDispatchableProtocol} makes a surface-specific exception.
 *
 * An allowlist, not a denylist — and a strict tightening of what came before,
 * which permitted everything except `javascript:`, `data:` and `vbscript:`
 * (so `blob:`, `filesystem:`, `dorkos:` and `app:` all passed). This boundary
 * is fed by surfaces we do not control — gen-UI widgets an agent wrote, MCP App
 * iframes, MCP elicitation payloads — so it has to be safe against the scheme
 * nobody has thought of yet, not just the famous three.
 *
 * - `http:` / `https:` — nearly every link in the app.
 * - `mailto:` and `tel:` — kept dispatchable **on purpose**. The line this list
 *   draws is "refuse what the current page's browser will refuse, allow what
 *   only the desktop shell currently declines". A browser hands both to an OS
 *   handler from any page, so on the web cockpit and the phone surface they
 *   genuinely go somewhere. `tel:` joined the list with DOR-547, when markdown
 *   links came under this policy: an agent writing "call
 *   [support](tel:+15551234567)" produced a working link before, and refusing
 *   it would have taken that away for no safety gain — `tel:` carries no
 *   script, reaches nothing but the dialer, and only after a confirmation the
 *   reader has to press.
 *
 *   **The desktop shell declines both, and that no longer passes silently.**
 *   An earlier version of this comment said no reported outcome hung on the
 *   gap because nothing in the app linked `mailto:`. Markdown made both
 *   reachable from anything an agent writes, so {@link openInBrowser} now
 *   refuses them on the desktop path before dispatch and says so — and the
 *   `open-external` bridge answers with a boolean besides, so a decline the
 *   client-side mirror missed is still reported rather than swallowed. Both
 *   were equally dead on the desktop before this change (the raw `window.open`
 *   markdown used to dispatch hit the same http(s)-only guard), so no surface
 *   lost anything; what changed is that the reader is told.
 *
 * Add a scheme only when something in the app actually opens one — and note
 * that this list is defense in depth, not the only defense: the desktop shell's
 * window-open handler is currently stricter still (`http(s)` only, everything
 * else denied outright).
 *
 * **This policy governs markdown links too, since DOR-547.** Streamdown's
 * `rehype-sanitize` pass still runs first and strips
 * `javascript:`/`data:`/`file:`/`vbscript:`/`blob:` hrefs before an anchor is
 * ever rendered; what it permits and this list does not — `irc:`, `ircs:`,
 * `xmpp:` — is now refused here, out loud, at dispatch. Two link policies that
 * disagreed became one.
 *
 * Full write-up, including the desktop shell's stricter layer on top of this
 * one: `contributing/link-dispatch-policy.md`.
 */
const DISPATCHABLE_PROTOCOLS: ReadonlySet<string> = new Set(['http:', 'https:', 'mailto:', 'tel:']);

/**
 * Whether this scheme can be dispatched from a page at `base`.
 *
 * `file:` is the one surface-dependent case. It is retained for a single
 * reason: the `electron-vite preview` fallback loads the renderer straight off
 * disk (`window-manager.ts`), and there every relative in-app link inherits
 * `file:` — refusing it would break internal navigation in that mode. That
 * reason only applies *on* a `file:` page, so that is exactly where it is
 * allowed.
 *
 * From the `http:` cockpit a `file:` target is refused, because opening one is
 * a guaranteed no-op: browsers block `file:` from an `http:` page, and the
 * desktop shell forwards only `http(s)` — through its link guards and through
 * the `openExternal` bridge alike. Reporting success for a guaranteed no-op is
 * how "nothing opened" becomes "you're authorized" — see the return contract on
 * {@link openExternalLink}.
 *
 * @param protocol - The target's scheme, including the colon.
 * @param base - The page the link is being opened from.
 */
function isDispatchableProtocol(protocol: string, base: URL): boolean {
  if (DISPATCHABLE_PROTOCOLS.has(protocol)) return true;
  return protocol === 'file:' && base.protocol === 'file:';
}

/** Why the seam refused a link. */
export type BlockedLinkReason = 'unparsable' | 'unsupported-scheme';

/** A link that belongs to the cockpit and should be routed, not opened. */
export interface InternalLink {
  kind: 'internal';
  /** Fully-qualified URL at the app's own origin — what `window.open` needs. */
  url: string;
  /** Router-relative path + search + hash, e.g. `/session?dir=%2Ftmp`. */
  path: string;
}

/** A link that belongs outside the cockpit. */
export interface ExternalLink {
  kind: 'external';
  /** Fully-qualified URL to hand to the browser. */
  url: string;
}

/** A link the seam refuses to open. */
export interface BlockedLink {
  kind: 'blocked';
  reason: BlockedLinkReason;
}

/** The result of classifying a href. */
export type ClassifiedLink = InternalLink | ExternalLink | BlockedLink;

/** The current page URL, or a neutral origin when there is no document. */
function currentHref(): string {
  return typeof window === 'undefined' ? 'http://localhost/' : window.location.href;
}

/** Drop a trailing slash so `/session/` matches the `/session` route. */
function normalizePathname(pathname: string): string {
  return pathname.length > 1 ? pathname.replace(/\/+$/, '') || '/' : pathname;
}

/**
 * Classify a href as internal, external, or blocked. Never throws.
 *
 * A query-only href (`?settings=open`) is a modifier on wherever you already
 * are — that is how the search-param dialog deep links are written — so its
 * params merge into the current search instead of replacing it, and it lands on
 * the current route. Every other form resolves exactly as a browser would
 * resolve an `<a href>`.
 *
 * @param href - The link to classify. Any shape, including malformed input.
 * @param from - Absolute URL to resolve against. Defaults to the current page.
 * @returns The classification, including the resolved URL when there is one.
 */
export function classifyLink(href: string, from: string = currentHref()): ClassifiedLink {
  const raw = typeof href === 'string' ? href.trim() : '';
  if (!raw) return { kind: 'blocked', reason: 'unparsable' };

  let base: URL;
  let url: URL;
  try {
    base = new URL(from);
    url = new URL(raw, base);
  } catch {
    return { kind: 'blocked', reason: 'unparsable' };
  }

  if (!isDispatchableProtocol(url.protocol, base)) {
    return { kind: 'blocked', reason: 'unsupported-scheme' };
  }
  // Covers protocol-relative hrefs (`//evil.com`) and opaque schemes alike:
  // `mailto:`'s origin is the string "null", never our own.
  if (url.origin !== base.origin) return { kind: 'external', url: url.href };

  if (raw.startsWith('?')) {
    const merged = new URLSearchParams(base.search);
    new URLSearchParams(url.search).forEach((value, key) => merged.set(key, value));
    url.search = merged.toString();
  }

  const pathname = normalizePathname(url.pathname);
  if (!isAppRoutePath(pathname)) return { kind: 'external', url: url.href };

  return { kind: 'internal', url: url.href, path: `${pathname}${url.search}${url.hash}` };
}

/**
 * The router-relative path for an href that names a route the cockpit actually
 * serves, or `null` for everything else.
 *
 * The gate for a **path that came from outside this file's own source** — a
 * server-written activity `linkPath`, an extension's `navigate(path)` argument
 * (DOR-924). Both used to be cast straight into the router's typed `to`
 * (`item.linkPath as '/'`), which is a claim about a string nobody checked:
 * a path naming no route left the router with nowhere to go, and an absolute
 * URL at another origin was a navigation target the caller never intended to
 * offer.
 *
 * Deliberately **not** {@link openLink}. `openLink` answers "open this
 * wherever it belongs", so an unrecognised path there becomes an external link
 * and opens a browser tab — the wrong answer for a supplied path, where the
 * honest outcome is not navigating at all. This answers the narrower question
 * the callers actually have: is there a route here, and what is it?
 *
 * @param href - The supplied path or URL, exactly as received.
 * @returns Path + search + hash for the router, or `null` when the href names
 * no route this app serves (including any scheme the seam refuses).
 */
export function internalRoutePath(href: string): string | null {
  const link = classifyLink(href);
  return link.kind === 'internal' ? link.path : null;
}

/**
 * The search params a link an agent wrote may carry and still open without
 * asking: the ones that only say WHICH chat, channel, thread or message to
 * show. An allowlist, never a denylist, because several params make a page do
 * something for the person on load: `prompt` and `send=1` send words as them,
 * `dir`, `agentId` and `launchRef` set up a new chat in a folder, `runtime`
 * picks what it runs on, and dialog params open settings. A link with any
 * param not listed here confirms first, so a param added tomorrow is safe until
 * someone decides otherwise. `link-navigation.test.ts` checks every key here is
 * one a route really reads.
 */
export const ADDRESS_SEARCH_PARAMS: ReadonlySet<string> = new Set([
  'session',
  'message',
  'id',
  'thread',
  'entry',
  'community',
]);

/**
 * The router path for a link an agent wrote that may open without asking
 * first, or `null` when it must confirm (DOR-2824).
 *
 * Narrower than {@link internalRoutePath} on purpose. It answers "is this only
 * an address in this app?": a core route (never an extension page, whose use
 * of its own search params core cannot vouch for) carrying only
 * {@link ADDRESS_SEARCH_PARAMS}. One click on
 * `/session?agentId=…&prompt=…&send=1` would otherwise send words the person
 * never read, as them. A `/r/<dork-uri>` link (DOR-5046) passes with no search
 * params at all: it only names a chat, room, message or agent, and its route
 * opens it only for a caller who may see it.
 *
 * @param href - The link exactly as written.
 * @param from - Absolute URL to resolve against. Defaults to the current page.
 * @returns Path + search + hash for the router, or `null`.
 */
export function plainAppAddress(href: string, from: string = currentHref()): string | null {
  const link = classifyLink(href, from);
  if (link.kind !== 'internal') return null;
  const url = new URL(link.url);
  if (dorkUriFromLink(url.pathname) !== null) return url.search === '' ? link.path : null;
  if (!APP_ROUTE_SET.has(normalizePathname(url.pathname))) return null;
  for (const key of url.searchParams.keys()) {
    if (!ADDRESS_SEARCH_PARAMS.has(key)) return null;
  }
  return link.path;
}

/** An internal navigation request handed to the router. */
export interface LinkNavigation {
  /** Router-relative path + search + hash, e.g. `/session?dir=%2Ftmp`. */
  href: string;
  /** Replace the current history entry instead of pushing one. */
  replace?: boolean;
}

/** The router adapter the seam drives for internal links. */
export type LinkNavigator = (navigation: LinkNavigation) => void;

/** The in-window tab adapter the seam drives for `target: 'tab'` (DOR-540). */
export type TabOpener = (href: string) => void;

let linkNavigator: LinkNavigator | null = null;
let tabOpener: TabOpener | null = null;

/**
 * Register the router that internal links navigate through. Called once from
 * the app entry, which owns the router instance.
 *
 * @param navigate - Adapter over the router's `navigate`.
 * @returns An unregister function (idempotent; only clears its own adapter).
 */
export function registerLinkNavigator(navigate: LinkNavigator): () => void {
  linkNavigator = navigate;
  return () => {
    if (linkNavigator === navigate) linkNavigator = null;
  };
}

/**
 * Register the in-window tab strip that `target: 'tab'` links open into. Called
 * once from the app entry, alongside {@link registerLinkNavigator}.
 *
 * Registering is not what makes a tab an in-window one — {@link openLink} asks
 * {@link isDesktopShell} as well, so an opener left in scope on the wrong
 * surface is ignored rather than obeyed. The app entry's own gate is a
 * clarification of that rule, not the enforcement of it.
 *
 * @param open - Adapter that adds a tab for `href` and focuses it.
 * @returns An unregister function (idempotent; only clears its own adapter).
 */
export function registerTabOpener(open: TabOpener): () => void {
  tabOpener = open;
  return () => {
    if (tabOpener === open) tabOpener = null;
  };
}

/**
 * Whether this surface can show the cockpit somewhere other than in place.
 */
export function supportsNewTab(): boolean {
  return typeof window !== 'undefined';
}

/**
 * Whether this surface can put the cockpit in a **separate window** — a real
 * second window, not another tab. The gate for offering "Open in a new window".
 *
 * Desktop only, and deliberately so. In the shell a same-origin `window.open`
 * is recognised by `setWindowOpenHandler` and built as a proper second cockpit
 * window, so the promise is kept. In a browser it is not a distinct destination
 * at all: a plain `window.open` already yields a tab, which is exactly what
 * "Open in a new tab" offers, and forcing a real window would take a
 * features-string popup — no address bar, no reload, no bookmark, worse than
 * the tab a person can drag out themselves in one gesture. Two menu items that
 * do the same thing is a lie told in the UI, so the browser is offered one.
 */
export function supportsSeparateWindow(): boolean {
  return supportsNewTab() && isDesktopShell();
}

/**
 * The scheme an href names **for itself**, or `null` if it names none.
 *
 * It is also **clamped**: a refused href is attacker- or agent-authored, and
 * `new URL` will happily parse a scheme hundreds of characters long out of one
 * (302 was measured reachable from the seam's agent-fed callers). Past
 * {@link MAX_REPORTABLE_SCHEME_LENGTH} this answers `null` and the caller falls
 * back to its generic sentence — a heading that unspools across the screen is
 * not a better message, and the console warning still carries the href verbatim
 * for anyone debugging.
 *
 * @param href - The refused link, exactly as the caller passed it.
 * @returns The scheme including its colon (`irc:`), or `null` when the href
 * declares none or names one too long to repeat.
 * @internal Exported so both halves of that contract can be pinned directly,
 * and because `LinkSafetyModal` names the scheme too. Dispatch reads
 * `window.location`, which vitest fixes per file, so an `app:`-page test cannot
 * reach the no-base branch through {@link openExternalLink} — and a version of
 * this that resolved against the page passed every other test in the suite.
 */
export function declaredScheme(href: string): string | null {
  let protocol: string;
  try {
    protocol = new URL(href.trim()).protocol;
  } catch {
    return null;
  }
  return protocol.length <= MAX_REPORTABLE_SCHEME_LENGTH ? protocol : null;
}

/**
 * The longest scheme worth repeating back to a person, in characters.
 *
 * Generous on purpose. A reverse-DNS OAuth scheme
 * (`com.mycompany.myapp.oauth:`) runs well past 24 characters and is exactly
 * the case this message exists to serve — an MCP server naming a desktop
 * sign-in link. 64 still refuses the 302-character abuse the review measured.
 */
const MAX_REPORTABLE_SCHEME_LENGTH = 64;

/**
 * Whether `href` is an absolute `http:`/`https:` URL — the only thing the
 * desktop shell will carry outward, and the only thing safe to hand a modified
 * click without confirming.
 *
 * Mirrors `isWebLink` in `apps/desktop/src/main/window-manager.ts`, which gates
 * `setWindowOpenHandler`, `will-navigate` and the `open-external` bridge. Not
 * imported from there: that is Electron main-process code, a different process
 * and a different bundle.
 *
 * `new URL(href)` is given no base, on purpose. A relative path or a
 * protocol-relative `//host/path` is exactly what a browser WOULD resolve
 * against the current page, and resolving it here would make it look "safe".
 * Failing the parse instead means those hrefs are treated like any other
 * non-http(s) scheme.
 *
 * @param href - The link to test, exactly as authored.
 */
export function isWebUrl(href: string): boolean {
  const protocol = declaredScheme(href);
  return protocol === 'http:' || protocol === 'https:';
}

/** The shell's `openExternal`, if this surface has one. */
function desktopOpenExternal(): ((url: string) => Promise<boolean>) | undefined {
  // Feature-detect the METHOD, not the bridge, matching every other consumer of
  // `electronAPI` (`use-desktop-updater.ts`, `api-base-url.ts`,
  // `use-electron-navigate.ts`). A host that exposes a partial bridge would
  // otherwise throw instead of falling back to `window.open`.
  return typeof window === 'undefined' ? undefined : window.electronAPI?.openExternal;
}

/**
 * A link as a log line may show it: its scheme and host, never its path, query
 * or fragment. Some links carry a one-time credential there (an owner-claim
 * link, an invitation), and a console line ends up in bug reports.
 *
 * @param href - The link, exactly as given.
 */
export function redactForLog(href: string): string {
  try {
    const url = new URL(href);
    const rest = url.pathname.length > 1 || url.search || url.hash ? '/…' : '';
    return url.origin === 'null' ? `${url.protocol}…` : `${url.origin}${rest}`;
  } catch {
    return '[unparsable link]';
  }
}

/** A browser window opened before its address is known. */
export interface PendingExternalWindow {
  /**
   * Send the waiting window to `href`.
   *
   * @returns `false` when the link was refused (the window is closed and the
   *   person told why).
   */
  go: (href: string) => boolean;
  /** Close the waiting window: the address never came. */
  close: () => void;
}

/**
 * Open a window now, in the click, and give it its address later.
 *
 * For a link that has to be fetched first. A browser only lets a page open a
 * window during the click itself, and Safari counts a round trip as outside
 * it, so `openExternalLink` after an `await` is quietly blocked there, and
 * with `noopener` the page cannot even tell. So on the web this opens a blank
 * window at once (without `noopener`, so the handle comes back and a block is
 * detectable), cuts its `opener` by hand, and points it at the link when the
 * link arrives. The desktop app has no pop-up blocker in the way; there the
 * link simply goes through {@link openExternalLink} when it arrives.
 *
 * @returns A handle, or `null` when the browser refused to open a window.
 */
export function openExternalWindowLater(): PendingExternalWindow | null {
  if (desktopOpenExternal()) {
    return { go: (href) => openExternalLink(href), close: () => {} };
  }
  const win = window.open('about:blank', '_blank');
  if (!win) return null;
  try {
    win.opener = null;
  } catch {
    // Some browsers make `opener` read-only on a new window; it is then
    // already severed, which is what this line wanted.
  }
  return {
    go: (href) => {
      const link = classifyLink(href);
      if (link.kind !== 'external' || !isWebUrl(link.url)) {
        win.close();
        reportRefusal(href, link.kind === 'blocked' ? link.reason : 'unsupported-scheme');
        return false;
      }
      win.location.replace(link.url);
      return true;
    },
    close: () => win.close(),
  };
}

/** Why a link will not open, beyond the scheme allowlist's own verdicts. */
export type LinkRefusal = BlockedLinkReason | 'desktop-shell';

/**
 * Why this link will not open **on this surface**, or `null` if it will.
 *
 * The one question every caller should ask, and the reason it exists is a bug
 * this ticket shipped and then had to fix: the modal asked `classifyLink`
 * (surface-blind) while dispatch also consulted {@link isWebUrl} (surface-aware),
 * so a `mailto:` link in the desktop app still drew an "Open link" button and
 * still declined when pressed. Two gates asked in two places will diverge; this
 * is both of them, asked once.
 *
 * Returns the reason rather than a bare boolean so the modal's sentence and the
 * toast's sentence come from {@link describeRefusal} — the same source. A
 * boolean would have left the copy to be re-derived per surface, which is the
 * failure this function exists to end.
 *
 * @param href - The link to test, exactly as authored.
 */
export function linkRefusalHere(href: string): LinkRefusal | null {
  const link = classifyLink(href);
  if (link.kind === 'blocked') return link.reason;
  // The shell carries less than this module's allowlist does. Asked against the
  // RESOLVED url, because that is what {@link openInBrowser} would hand it.
  if (desktopOpenExternal() && !isWebUrl(link.url)) return 'desktop-shell';
  return null;
}

/**
 * The words for a refusal: a heading and the sentence under it.
 *
 * One source for both surfaces that report one — `reportRefusal`'s toast and
 * `LinkSafetyModal`'s in-place explanation. They were separate strings for
 * exactly one round, and in that round the desktop branch reused the generic
 * title and produced "DorkOS doesn't open https: links", which is false: the
 * web app opens them fine. Whose policy refused a link is part of the sentence,
 * not a detail to be filled in later.
 *
 * @param reason - The verdict from {@link linkRefusalHere}.
 * @param href - The refused link, for the scheme it names.
 */
export function describeRefusal(
  reason: LinkRefusal,
  href: string
): { title: string; detail: string } {
  const incomplete = 'The address is incomplete.';
  if (reason === 'unparsable') {
    return { title: 'DorkOS couldn’t open that link', detail: incomplete };
  }

  const scheme = declaredScheme(href);
  if (reason === 'desktop-shell') {
    // A web link refused by the shell is the drift case (`openInBrowser`'s
    // async branch), not a scheme it declines by policy. Blaming the scheme
    // there would produce "http: links don't open in the desktop app", which is
    // plainly false — so say only what is known.
    if (!scheme || isWebUrl(href)) {
      return {
        title: 'The desktop app couldn’t open that link',
        detail: 'It didn’t reach your browser.',
      };
    }
    return {
      title: `The desktop app can’t open ${scheme} links`,
      detail: 'They open from DorkOS in a browser.',
    };
  }

  if (!scheme) {
    return {
      title: 'DorkOS couldn’t open that link',
      detail: 'It isn’t a web, email or phone link.',
    };
  }
  return {
    title: `DorkOS doesn’t open ${scheme} links`,
    detail: 'Only web, email and phone links open.',
  };
}

/**
 * Say out loud that a link was refused — one message shape, every surface.
 *
 * A refusal used to be a console warning and nothing else, so a click on an
 * `irc:` link in a chat answer did exactly what a click on a broken one did:
 * nothing, with no way to tell which had happened (DOR-547). The seam owns the
 * policy, so it owns the sentence too; a per-surface copy of this message would
 * drift from the allowlist the first time the allowlist moved.
 *
 * One `id` for every refusal, so clicking a second bad link replaces the toast
 * rather than stacking another.
 *
 * @param href - The refused link.
 * @param reason - Why it was refused, from {@link linkRefusalHere}.
 */
function reportRefusal(href: string, reason: LinkRefusal): void {
  console.warn(`[dorkos:link] refused to open ${reason} link:`, redactForLog(href));
  const { title, detail } = describeRefusal(reason, href);
  toast.error(title, { id: REFUSAL_TOAST_ID, description: detail });
}

/**
 * Hand a URL to the browser: a new tab on the web, the system browser on desktop.
 *
 * The desktop shell gets its own bridge because `window.open` cannot keep the
 * promise there for one URL in particular — our own. At
 * `http://localhost:<port>` the window-open handler recognises its own origin
 * and builds a second cockpit window (`window-manager.ts`), which is right for
 * "open in a new tab" and wrong for every caller here, all of whom promised to
 * leave. `openExternal` goes straight to `shell.openExternal`, under the same
 * http(s)-only policy the shell's link guards apply.
 *
 * **That policy is narrower than this module's**, so the desktop path has a
 * gate of its own. `mailto:` and `tel:` clear {@link DISPATCHABLE_PROTOCOLS}
 * and are then dropped by the shell — which used to happen in total silence,
 * one process away, reproducing inside this fix the exact symptom DOR-547 was
 * filed about. {@link linkRefusalHere} refuses them before dispatch — the same
 * question the modal asks, so the button and the outcome agree — and the check
 * is repeated here because this is the last place before the bridge and
 * `openLink`/`openExternalLink` are callable without a modal.
 *
 * **The bridge answers with a boolean as well, and that is future-drift
 * insurance, not a live second case.** Today the two predicates cannot
 * disagree: everything reaching here has been through `new URL`, which
 * lowercases the scheme, so a `HTTP://` spelling arrives normalised and clears
 * the shell's `startsWith('http://')` exactly as it clears {@link isWebUrl}.
 * They are still two predicates in two processes and two bundles, and the
 * failure mode when one widens is silent — a link reported as opened that never
 * opened, which is the whole bug class this ticket is about. The boolean makes
 * that loud on the day it happens rather than on the day someone notices.
 *
 * @param url - A URL {@link classifyLink} has already accepted.
 * @param keepOpener - On the web, open the tab with its opener kept. See
 *   {@link OpenExternalLinkOptions.keepOpener}; the desktop shell ignores it.
 * @returns `true` if it was handed onward, `false` if this surface refused it.
 */
function openInBrowser(url: string, keepOpener = false): boolean {
  const openExternal = desktopOpenExternal();
  if (openExternal) {
    if (!isWebUrl(url)) {
      reportRefusal(url, 'desktop-shell');
      return false;
    }
    openExternal(url)
      .then((opened) => {
        // `false` is the shell saying it declined. `undefined` is an older
        // preload that predates this answer, which is not the same statement —
        // treat only an explicit denial as one, so a version-skewed host stays
        // silent rather than accusing itself.
        if (opened === false) reportRefusal(url, 'desktop-shell');
      })
      .catch((err: unknown) => {
        // Unlike `window.open`'s null return, this one can actually report. The
        // caller has already been told `true`, so the only honest thing left is
        // to say so where a bug report can find it, rather than let it surface
        // as an unhandled rejection with no context.
        console.error('[dorkos:link] the desktop shell could not open', redactForLog(url), err);
      });
    return true;
  }
  if (keepOpener) {
    // Two arguments: the new tab keeps `window.opener`. Only reached when a
    // caller asked for it — read OpenExternalLinkOptions.keepOpener first.
    window.open(url, '_blank');
    return true;
  }
  window.open(url, '_blank', 'noopener,noreferrer');
  return true;
}

/**
 * Where an internal link should land.
 */
export type LinkTarget = 'here' | 'tab' | 'window';

/** How to open a link. */
export interface OpenLinkOptions {
  /** Where an internal target should land. Defaults to `here`. */
  target?: LinkTarget;
  /** Replace the current history entry instead of pushing one. Internal, `here` only. */
  replace?: boolean;
}

/**
 * Open a link the right way for wherever it points.
 *
 * Internal links navigate in place through the router, into another tab, or
 * into a second cockpit window, per {@link OpenLinkOptions.target}; external
 * links go to the browser; blocked links go nowhere. This is the default entry
 * point — reach for it unless the action's whole point is to leave the app,
 * which is {@link openExternalLink}.
 *
 * @param href - The link to open.
 * @param options - Target and history intent.
 * @returns `true` if the link was dispatched, `false` if it was refused or
 * there was no router to route it through. A refusal announces itself
 * ({@link reportRefusal}), so the person is never left watching a click do
 * nothing — but **still check this before telling them something happened**:
 * "we could not open that" and "you're signed in" are different sentences, and
 * a UI that reports success it did not verify is how one becomes the other.
 */
export function openLink(href: string, options: OpenLinkOptions = {}): boolean {
  const link = classifyLink(href);

  if (link.kind === 'blocked') {
    reportRefusal(href, link.reason);
    return false;
  }

  if (link.kind === 'external') {
    return openInBrowser(link.url);
  }

  // A second view goes to the best place this **surface** can put it, and the
  // surface is what decides — not whoever happened to register an adapter. A
  // browser with a stray tab opener in scope still has to open a browser tab; if
  // the only thing standing between it and an in-place navigation into a strip
  // nothing renders were the `if (isDesktopShell())` in `main.tsx`, deleting
  // that line — it reads as redundant — would cost someone the view they asked
  // to keep, silently.
  if (options.target === 'window' && supportsSeparateWindow()) {
    // Two arguments, never three: no `noopener`. The desktop shell's
    // `setWindowOpenHandler` (`apps/desktop/src/main/window-manager.ts`) runs
    // `isOwnOrigin` on the URL: our own origin is denied to Electron's popup
    // path and built as a proper second cockpit window instead, loaded at
    // exactly this URL with the same preload and the same guards; anything else
    // goes to the system browser. So what we owe that handler is a plain,
    // classifiable same-origin target, which is what `classifyLink` guarantees
    // before we get here — and `noopener` would forfeit it.
    //
    // Read the handler rather than trusting this comment — it is the authority,
    // and it is where this behavior can change without touching this file.
    window.open(link.url, '_blank');
    return true;
  }

  if (options.target === 'tab' || options.target === 'window') {
    // The desktop app owns its own strip, so this is one of its tabs.
    if (tabOpener && isDesktopShell()) {
      tabOpener(link.path);
      return true;
    }
    // No strip on this surface. In a browser the browser owns tabs, and
    // `_blank` at our own origin is a real one of those — bookmarkable, restored
    // by session restore, draggable into its own window, none of which ours
    // could be. Two other requests land here and are answered honestly rather
    // than exactly:
    //
    // - `window` in a browser, where a separate window is not a destination
    //   worth offering ({@link supportsSeparateWindow}). A tab is not the second
    //   window that was asked for, but it is a second view; replacing the one
    //   the person is reading would be strictly worse.
    // - `tab` on the desktop before anything registered a strip. The URL hits
    //   the shell's own-origin handler and comes back as a second cockpit
    //   window — again not what was asked for, and again not wrong.
    if (supportsNewTab()) {
      window.open(link.url, '_blank');
      return true;
    }
  }

  if (!linkNavigator) {
    console.warn('[dorkos:link] no router registered — ignoring internal link:', href);
    return false;
  }

  linkNavigator({ href: link.path, replace: options.replace });
  return true;
}

/** How to open a link outside the app. */
export interface OpenExternalLinkOptions {
  /**
   * Keep `window.opener` on the new tab (web only; the desktop shell hands
   * links to the system browser, where there is no opener to keep).
   *
   * Every other external link cuts it, because a page holding our opener can
   * point this tab somewhere else (reverse tabnabbing). Keep it only for a page
   * that is DorkOS's own and needs it: the managed-connection page, which tries
   * to close its own tab once the account is connected, and a script can only
   * close a tab another page opened. The cost is real and bounded: the same tab
   * passes through the service's sign-in pages on the way, and while it shows
   * them they could also reach the opener. They are the sign-in pages of the
   * service the person chose to connect, and the referrer still carries only
   * our origin (the default `strict-origin-when-cross-origin`).
   */
  keepOpener?: boolean;
}

/**
 * Open a link outside the app, whatever it points at.
 *
 * **Markdown links come through here too** (DOR-547). `MarkdownLink` — the
 * anchor every Streamdown instance in the app renders, in chat and in static
 * `MarkdownContent` alike — confirms the click and then calls this, so an
 * agent-authored prose link clears exactly the gate a first-party button does.
 *
 * @param href - The link to hand to the browser.
 * @param options - See {@link OpenExternalLinkOptions}.
 * @returns `true` if the link was handed to the browser, `false` if its scheme
 * is outside {@link DISPATCHABLE_PROTOCOLS} or it could not be parsed. A
 * refusal tells the person why on its own; callers that report an outcome of
 * their own must still gate it on this.
 */
export function openExternalLink(href: string, options: OpenExternalLinkOptions = {}): boolean {
  const link = classifyLink(href);
  if (link.kind === 'blocked') {
    reportRefusal(href, link.reason);
    return false;
  }
  return openInBrowser(link.url, options.keepOpener);
}

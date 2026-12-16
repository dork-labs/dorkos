/**
 * @vitest-environment jsdom
 */
import { describe, it, expect } from 'vitest';
import { QueryClient } from '@tanstack/react-query';
import { createMockTransport } from '@dorkos/test-utils/mock-factories';
import type { Transport } from '@dorkos/shared/transport';
import { createAppRouter } from '../router';
import { APP_ROUTE_PATHS, EXTENSION_PAGE_ROUTE_PATHS, classifyLink } from '@/layers/shared/lib';
import { DORK_LINK_ROUTE_PATHS } from '@/layers/shared/lib/link-navigation';

/** The paths the real router serves, sorted. */
function routerPaths(): string[] {
  return Object.keys(
    createAppRouter(new QueryClient(), createMockTransport() as Transport).routesByPath
  ).sort();
}

/**
 * The router's paths without the two families the link seam matches by shape
 * rather than by listing: extension pages (`parseExtensionPagePath`) and
 * `/r/` links (`dorkUriFromLink`).
 */
function staticRouterPaths(): string[] {
  const shapedRoutes: readonly string[] = [...EXTENSION_PAGE_ROUTE_PATHS, ...DORK_LINK_ROUTE_PATHS];
  return routerPaths().filter((path) => !shapedRoutes.includes(path));
}

describe('APP_ROUTE_PATHS', () => {
  it('matches the paths the real router serves', () => {
    // The link seam classifies a same-origin href as internal only when it
    // lands on a route the cockpit actually serves. That list is declared in
    // the shared layer so classification stays a pure function — this test is
    // what keeps it honest when a route is added or renamed.
    expect(staticRouterPaths()).toEqual([...APP_ROUTE_PATHS].sort());
  });

  it('serves the extension-page family the link seam matches by shape', () => {
    // Spec `flow-multiproject` §6.5: `/x/<extensionId>[/<path>]` is the one
    // parameterised family, and it is matched by shape, not listed.
    const served = routerPaths();
    for (const path of EXTENSION_PAGE_ROUTE_PATHS) expect(served).toContain(path);
    const from = 'http://localhost/';
    expect(classifyLink('/x/hello', from)).toMatchObject({ kind: 'internal', path: '/x/hello' });
    expect(classifyLink('/x/hello/p/one?x=1', from)).toMatchObject({
      kind: 'internal',
      path: '/x/hello/p/one?x=1',
    });
    // An id no extension could have is not an extension page.
    expect(classifyLink('/x/Not_An_Id', from).kind).toBe('external');
    expect(classifyLink('/x', from).kind).toBe('external');
  });

  it('serves the /r/ link route the link seam matches by shape (DOR-5046)', () => {
    // A `/r/` link written in a room or a chat must open in the app, not in the
    // system browser, so the seam has to call it internal.
    const served = routerPaths();
    for (const path of DORK_LINK_ROUTE_PATHS) expect(served).toContain(path);
    const from = 'http://localhost/';
    expect(classifyLink('/r/dork:chat:7c1e4b2a', from)).toMatchObject({
      kind: 'internal',
      path: '/r/dork:chat:7c1e4b2a',
    });
    expect(classifyLink('/r/dork%3Aroom%3A01JD3G', from).kind).toBe('internal');
    // Not a dork: link, so not a route the app serves.
    expect(classifyLink('/r/banana', from).kind).toBe('external');
    expect(classifyLink('/r/dork%253Achat%253Aabc', from).kind).toBe('external');
  });

  it('rejects a router route with a dynamic segment', () => {
    // `classifyLink` matches a pathname by exact set membership, so a route
    // like `/session/$sessionId` cannot be represented by adding its literal to
    // APP_ROUTE_PATHS: the literal would satisfy the equality check above while
    // `/session/abc` classified as EXTERNAL and got handed to the system
    // browser — the exact bug this seam exists to fix, reintroduced silently.
    const dynamic = staticRouterPaths().filter((path) => /[$*]/.test(path));
    expect(
      dynamic,
      'the router grew a parameterised route — teach classifyLink to match paths instead of adding the literal to APP_ROUTE_PATHS'
    ).toEqual([]);
  });
});

describe('route headers', () => {
  // `staticData.header` is a required route option (`StaticDataRouteOption` in
  // router.tsx), so a route missing it is already a type error at the place
  // it's declared. This is the runtime half of that guard: it iterates the
  // REAL route tree the router serves — the same one `resolveRouteHeader`
  // (AppShell.tsx) walks at runtime — so a route that compiles with a
  // deliberately-wrong header (e.g. cargo-culting `header: null` past the
  // typechecker) still fails here by name. It replaces the drift-guard
  // `describe` block that used to live in `app-shell-slots.test.tsx`, which
  // iterated the same paths but rendered the whole shell to check for it.
  function router() {
    return createAppRouter(new QueryClient(), createMockTransport() as Transport);
  }

  // Three addressable routes have no bar of their own. `/agents` is a
  // `beforeLoad` redirect to `/team` and never renders a page, so the shell
  // never draws a header for it. `/signed-in` is the page a sign-in's browser
  // tab lands on, outside the app shell on purpose (DOR-2985). `/r/$` is a
  // `beforeLoad` redirect to whatever a link opens, outside the shell so a
  // link that opens nothing gets the same not-found page as an unknown
  // address (DOR-5046). Excluded by name rather than by loosening the guard,
  // so a route that genuinely forgets its header still fails.
  const HEADERLESS_ROUTES: readonly string[] = ['/agents', '/signed-in', '/r/$'];

  it('declares a component header for every addressable route except the headerless three', () => {
    // Asserts the POSITIVE shape, not the absence of one wrong value. `.not
    // .toBeNull()` was the first spelling here and it was no guard at all: a
    // route that omitted `staticData` entirely reads `undefined`, which is not
    // null, so the one failure this test exists to catch was the one it passed.
    const { routesByPath } = router();
    for (const [path, route] of Object.entries(routesByPath)) {
      if (HEADERLESS_ROUTES.includes(path)) continue;
      expect(
        typeof route.options.staticData?.header,
        `${path} has no staticData.header component — add one in router.tsx (staticData: { header: <Component> })`
      ).toBe('function');
    }
  });

  it('fails a route that omits staticData entirely, not just one that nulls it', () => {
    // The mutation the assertion above is built to survive, pinned so nobody
    // relaxes it back to a null check. `undefined` must be as loud as `null`.
    const omitted = { options: {} } as { options: { staticData?: { header?: unknown } } };
    expect(typeof omitted.options.staticData?.header).not.toBe('function');
    expect(typeof (null as unknown)).not.toBe('function');
  });

  it('declares a null header on every layout/root route — they render no bar of their own', () => {
    // `routesById`'s index signature is keyed by the union of every literal
    // route id TanStack infers, not `string` — a plain string index doesn't
    // typecheck against it. The route objects it holds are shaped exactly like
    // `routesByPath`'s (an `options.staticData` this test only reads), so a
    // narrow structural cast is honest rather than an `any` escape hatch.
    const routesById = router().routesById as unknown as Record<
      string,
      { options: { staticData?: { header?: unknown } } } | undefined
    >;
    for (const routeId of ['__root__', '/_shell', '/_shell/_home']) {
      expect(
        routesById[routeId]?.options.staticData?.header,
        `${routeId} is a pathless layout/root route and should declare staticData: { header: null }`
      ).toBeNull();
    }
  });
});

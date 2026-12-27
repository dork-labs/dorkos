/**
 * The Agent browser's human controls still served by hand: reading the browser's state, which a
 * viewer may ask for with its own headers, and letting an agent use a profile, which waits on
 * "Confirm it's you". Every other control is a capability on the mount, behind the same bar
 * (`services/core/runtime-doors/local-browser/local-browser-doors.ts`). Agent actions travel through the
 * capability gate.
 */
import type { BrowserViewerRegistry } from '../services/session/browser-viewers/viewer-registry.js';
import { BrowserViewerError } from '../services/session/browser-viewers/viewer-contract.js';
import { viewerSecretSchema } from '@dorkos/shared/browser-viewer-control';
import { browserViewerPrincipal } from '../services/session/browser-viewers/viewer-person.js';
import { Hono, type Context } from 'hono';
import { z } from 'zod';
import type { ApiEnv } from '../http/api-chain.js';
import { problem, sendProblem } from '@dorkos/http-kit';
import { honoRequestFacts } from '../http/request-facts.js';
import { personHereRefusal } from '../lib/caller-authority.js';
import { refuseLocalBrowserCaller } from '../lib/http/local-browser-bar.js';
import { computerOwner } from '../services/core/computer-owner/computer-owner.js';
import {
  LocalBrowserError,
  type LocalBrowserService,
} from '../services/session/local-browser/service.js';
import { decideSessionGate } from '../services/core/auth/session-gate.js';
import { resolveAgentToken } from '../middleware/agent-identity.js';
import {
  BROWSER_FAILED,
  BROWSER_INPUT,
  browserRefusalCode,
  browserRefusalSentence,
} from '../services/core/runtime-doors/local-browser/local-browser-refusals.js';
import {
  mountLocalBrowserProfileRoutes,
  type LocalBrowserProfileRouteDeps,
} from './local-browser-profiles.js';

/** What a browser viewer that lost its standing is told. */
const VIEWER_DENIED = 'Open the browser view again.';

/**
 * Mount the hand-served human controls under /api/local-browser.
 *
 * @param service - The browser service.
 * @param profiles - The profile routes' deps, once the profile store started.
 * @param viewers - The browser viewers, for a viewer's own state read.
 */
export function createLocalBrowserRoutes(
  service: LocalBrowserService,
  profiles?: LocalBrowserProfileRouteDeps,
  viewers?: BrowserViewerRegistry
): Hono<ApiEnv> {
  const router = new Hono<ApiEnv>();
  // At this computer, the agent bar, then, where a session is asked for, this computer's owner:
  // the `local-browser` bar, the one the capability mount runs for this group's moved doors.
  router.use('*', async (c, next) => {
    const refused = refuseLocalBrowserCaller(honoRequestFacts(c));
    return refused ? sendProblem(c, refused) : next();
  });
  router.onError((error, c) => {
    // A viewer that lost its standing opens the view again; it is never told why.
    if (error instanceof BrowserViewerError)
      return problem(c, 'forbidden', { detail: VIEWER_DENIED });
    // A browser refusal goes out as the code a reader acts on, with a fixed sentence from the
    // closed table the mount sends too: never a page's words (DOR-4979 review).
    if (error instanceof LocalBrowserError)
      return problem(c, browserRefusalCode(error), { detail: browserRefusalSentence(error) });
    if (error instanceof z.ZodError)
      return problem(c, 'invalid_request', { detail: BROWSER_INPUT });
    return problem(c, 'internal_error', { detail: BROWSER_FAILED });
  });
  const selector = (c: Context<ApiEnv>) =>
    z.string().min(1).max(256).optional().parse(c.req.query('sessionId')) ?? null;
  router.get('/state', async (c) => {
    const id = c.req.header('x-viewer-id'),
      nonce = c.req.header('x-viewer-nonce');
    if (!id && !nonce) return c.json(await service.personState(selector(c)));
    const facts = honoRequestFacts(c);
    const person = browserViewerPrincipal(
      facts,
      personHereRefusal(facts) === undefined && (!facts.user || computerOwner().is(facts.user))
    );
    if (
      !viewers ||
      !person ||
      !viewerSecretSchema.safeParse(id).success ||
      !viewerSecretSchema.safeParse(nonce).success ||
      !id ||
      !nonce
    )
      return problem(c, 'forbidden', { detail: VIEWER_DENIED });
    const selected = selector(c);
    const state = await viewers.address(person, id, nonce, selected, () =>
      service.personState(selected)
    );
    const decision = await decideSessionGate(
      'GET',
      c.req.path,
      honoRequestFacts(c),
      undefined,
      resolveAgentToken
    );
    if (!decision.allowed) throw new BrowserViewerError('viewer_denied');
    const fresh = { ...honoRequestFacts(c), user: decision.user };
    const still =
      decision.allowed &&
      // The re-read account, never the first read's, is the one the owner test asks about.
      browserViewerPrincipal(
        fresh,
        personHereRefusal(fresh) === undefined && (!fresh.user || computerOwner().is(fresh.user))
      );
    if (!still || still.ownerId !== person.ownerId || still.sessionId !== person.sessionId)
      throw new BrowserViewerError('viewer_denied');
    viewers.assertLive(person, id, nonce);
    return c.json(state);
  });
  if (profiles) mountLocalBrowserProfileRoutes(router, profiles);
  return router;
}

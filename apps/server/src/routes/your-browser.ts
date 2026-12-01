/** Person-only, tap-only metadata scan. Deliberately absent from the capability registry. */
import { Hono } from 'hono';
import type { YourBrowserScan } from '@dorkos/shared/your-browser';
import { problem } from '@dorkos/http-kit';
import type { ApiEnv } from '../http/api-chain.js';
import { honoRequestFacts } from '../http/request-facts.js';
import { personHereRefusal } from '../lib/caller-authority.js';
import { computerOwner } from '../services/core/computer-owner/computer-owner.js';
import { presentsProgramCredential } from '../lib/http/program-credential.js';
import { scanBrowserProfiles } from '../services/browser/profile-scan.js';
import { env } from '../env.js';

/** No GET handler: loading the page must never inspect browser metadata. */
export function createYourBrowserRoutes(
  scan: () => Promise<YourBrowserScan> = scanBrowserProfiles,
  enabled: () => boolean = () => env.DORKOS_YOUR_BROWSER_ENABLED
): Hono<ApiEnv> {
  const router = new Hono<ApiEnv>();
  router.post('/profile-scans', async (c) => {
    c.header('Cache-Control', 'no-store');
    if (!enabled()) return problem(c, 'not_found', { detail: 'Browser discovery is off.' });
    const facts = honoRequestFacts(c);
    // Run the existing person bar first so the app can ask for the owner's
    // session even with Require login off. An owner-less open gate proves no
    // person for this private metadata read, so a cookie is mandatory here.
    const refusal =
      personHereRefusal(facts) ??
      (facts.user && !computerOwner().is(facts.user) ? 'not-a-person' : undefined);
    const origin = facts.headers.origin;
    if (
      refusal !== undefined ||
      presentsProgramCredential(facts) ||
      facts.user?.credential !== 'cookie' ||
      (origin !== undefined && !/^https?:\/\//i.test(origin))
    )
      return problem(c, 'person_only', { detail: 'Only you can find your browsers, from DorkOS.' });
    return c.json(await scan());
  });
  return router;
}

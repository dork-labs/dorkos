/**
 * @vitest-environment node
 *
 * Skipping a security fix the background check found (DOR-3069), the
 * `marketplace.skip_security_update` capability: the person's choice, never
 * an agent's, and only for the version the card showed.
 */
import { describe, it, expect } from 'vitest';
import { useMarketplaceRoutes } from './marketplace.fixtures.js';
import {
  emptyNotices,
  readNotices,
  writeNotices,
} from '../../../services/marketplace/update-notices/notices-file.js';

const h = useMarketplaceRoutes();

const FLOW = '/home/kai/.dork/plugins/flow';

/** Record a check that offered flow 1.4.2, a security fix. */
async function offerSecurityFix(): Promise<void> {
  await writeNotices(h.dorkHome, {
    ...emptyNotices(),
    updates: [
      {
        installPath: FLOW,
        packageName: 'flow',
        marketplace: 'garden-market',
        installedVersion: '1.4.1',
        latestVersion: '1.4.2',
        scope: 'global',
        securityFixes: [{ version: '1.4.2' }],
      },
    ],
  });
}

describe('POST /update-notices/skip', () => {
  it('refuses an agent: skipping a security fix is the person’s choice', async () => {
    await offerSecurityFix();
    h.agentHeader = 'agent-token';

    const res = await h.post('/update-notices/skip', { installPath: FLOW, version: '1.4.2' });

    h.agentHeader = undefined;
    expect(res.status).toBe(403);
    expect(res.body.code).toBe('person_only');
    expect((await readNotices(h.dorkHome)).skipped).toEqual({});
  });

  it('skips only the version the card showed', async () => {
    await offerSecurityFix();

    const stale = await h.post('/update-notices/skip', { installPath: FLOW, version: '1.4.9' });
    const shown = await h.post('/update-notices/skip', { installPath: FLOW, version: '1.4.2' });

    expect(stale.status).toBe(412);
    expect(shown.status).toBe(204);
    expect((await readNotices(h.dorkHome)).skipped).toEqual({ [FLOW]: '1.4.2' });
  });

  it('refuses a body with anything else in it', async () => {
    const res = await h.post('/update-notices/skip', {
      installPath: FLOW,
      version: '1',
      all: true,
    });

    expect(res.status).toBe(400);
  });
});

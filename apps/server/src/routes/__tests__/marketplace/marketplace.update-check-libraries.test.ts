/**
 * @vitest-environment node
 *
 * DOR-2393: `GET /updates` carries each check's npm libraries, the new
 * version's and the installed copy's, through the route's response schema.
 */
import { describe, it, expect, beforeEach } from 'vitest';
import { join } from 'node:path';
import {
  buildSamplePluginManifest,
  useMarketplaceRoutes,
  writePackageManifest,
} from './marketplace.fixtures.js';

const h = useMarketplaceRoutes();

describe('GET /updates: npm libraries', () => {
  beforeEach(() => {
    writePackageManifest(join(h.dorkHome, 'plugins', 'sample-plugin'), {
      ...buildSamplePluginManifest(),
    });
  });

  it('returns both library lists as the check reported them', async () => {
    const check = {
      packageName: 'sample-plugin',
      status: 'update-available',
      npmDependencies: [
        { name: 'zod', range: '^4.1.0' },
        { name: 'fsevents', range: '^2.3.0', optional: true },
      ],
      installedNpmDependencies: [{ name: 'zod', range: '^4.0.0' }],
    };
    h.updateFlow.planInstallations.mockResolvedValue({ checks: [check], steps: [] });

    const res = await h.get('/updates');

    expect(res.status).toBe(200);
    expect(res.body.checks[0]).toMatchObject({
      npmDependencies: check.npmDependencies,
      installedNpmDependencies: check.installedNpmDependencies,
    });
  });
});

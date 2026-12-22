/**
 * The web app's reference doc `apps/client/ENV.md` (DOR-5715), generated from
 * `src/env.ts` and its docs map. Regenerate with
 * `pnpm vitest run apps/client/src/__tests__/env-reference.test.ts -u`.
 *
 * @vitest-environment node
 */
import { describe, expect, it } from 'vitest';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import {
  buildEnvNamesManifest,
  envSource,
  renderEnvReference,
} from '@dorkos/shared/env-declaration';
import { clientEnvSchema } from '../env';
import { clientEnvDocs } from '../env-docs';

const referencePath = join(import.meta.dirname, '..', '..', 'ENV.md');

describe('the web app env reference', () => {
  it('matches the schema and its docs', async () => {
    expect(existsSync(referencePath), 'run this test with -u to write it').toBe(true);
    const manifest = buildEnvNamesManifest('client', [
      envSource(clientEnvSchema.shape, clientEnvDocs),
    ]);
    await expect(
      renderEnvReference(manifest, {
        title: 'the DorkOS web app',
        source: 'apps/client/src/env.ts and apps/client/src/env-docs.ts',
        regenerate: 'pnpm vitest run apps/client/src/__tests__/env-reference.test.ts -u',
      })
    ).toMatchFileSnapshot(referencePath);
  });
});

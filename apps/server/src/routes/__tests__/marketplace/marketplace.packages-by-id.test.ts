/**
 * @vitest-environment node
 *
 * Installing and removing a package by id (`POST /api/capabilities/{id}/invoke`) while this DorkOS
 * has no owner: nobody can confirm a password, so a card is raised every time. And what a refused
 * write puts in the log.
 */
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import request from '@dorkos/test-utils/supertest';
import { swappableServer } from '@dorkos/test-utils/listening-server';
import { noopLogger } from '@dorkos/shared/logger';

import { honoGroupListener } from '../../../http/__tests__/hono-group-listener.js';
import { logger } from '../../../lib/logger.js';
import { composeRegistry } from '../../../services/core/capabilities/index.js';
import { marketplaceDoorsDomain } from '../../../services/marketplace/doors/marketplace-door-capabilities.js';
import { ConflictError } from '../../../services/marketplace/installer/errors.js';
import { marketplaceDomain } from '../../../services/marketplace-mcp/marketplace-capabilities.js';
import { createCapabilitiesInvokeRoutes } from '../../capabilities-invoke.js';
import {
  buildEmptyPermissionPreview,
  buildSampleInstallResult,
  buildSamplePluginManifest,
  tempDir,
  uninstallResult,
  useMarketplaceRoutes,
} from './marketplace.fixtures.js';

const h = useMarketplaceRoutes();
const target = swappableServer();
const byId = (id: string, input: object) =>
  request(target.server).post(`/api/capabilities/${id}/invoke`).send(input);

let staged: string;
let projectPath: string;

beforeEach(() => {
  const registry = composeRegistry([marketplaceDoorsDomain, marketplaceDomain], {
    logger: noopLogger,
    marketplaceDeps: h.marketplaceDeps,
  });
  target.mount(
    honoGroupListener({
      path: '/api/capabilities',
      routes: createCapabilitiesInvokeRoutes(registry),
    })
  );
  projectPath = join(h.dorkHome, 'project');
  mkdirSync(projectPath, { recursive: true });
  staged = tempDir('by-id-staged-');
  writeFileSync(join(staged, 'README.md'), 'made up');
  h.installer.preview.mockResolvedValue({
    manifest: buildSamplePluginManifest(),
    packagePath: staged,
    preview: buildEmptyPermissionPreview(),
  });
  h.installer.install.mockResolvedValue(buildSampleInstallResult());
});
afterEach(() => rmSync(staged, { recursive: true, force: true }));

describe('by id, with nobody proven to be asking', () => {
  // An agent makes both of these with no card.
  it.each(['project', 'computer'])(
    'an install for this %s waits on a card that says what it does',
    async (where) => {
      const input = {
        name: 'sample-plugin',
        ...(where === 'project' ? { projectPath } : { options: {} }),
      };
      const asked = await byId('marketplace.install_package', input);

      expect(asked.body, JSON.stringify(asked.body)).toMatchObject({
        status: 'requires_confirmation',
      });
      expect(asked.body.message).toContain(`it adds what the package brings to this ${where}.`);
      expect(h.installer.install).not.toHaveBeenCalled();

      h.approvals.grant(asked.body.approvalId);
      const { confirmationToken } = asked.body;
      const done = await byId('marketplace.install_package', { ...input, confirmationToken });
      expect(done.body).toMatchObject({ ok: true });
      expect(h.installer.install).toHaveBeenCalledOnce();
    }
  );

  it('a project sent beside `options` is never dropped', async () => {
    const beside = { name: 'sample-plugin', options: {}, projectPath };
    await byId('marketplace.install_package', beside);
    expect(h.installer.preview.mock.calls[0]![0]).toMatchObject({ projectPath });

    const asked = await byId('marketplace.uninstall_package', beside);
    expect(asked.status).toBe(202);
    h.approvals.grant(asked.body.approvalId);
    h.uninstallFlow.uninstall.mockResolvedValue(uninstallResult());
    await byId('marketplace.uninstall_package', beside).set(
      'X-DorkOS-Approval',
      asked.body.approvalToken
    );
    expect(h.uninstallFlow.uninstall.mock.calls).toEqual([
      [{ name: 'sample-plugin', projectPath }],
    ]);
  });
});

it('a refused install sends its conflicts and logs none of them past the error itself', async () => {
  const conflicts = [
    { level: 'error' as const, type: 'skill-name' as const, description: 'made-up-clash' },
  ];
  h.installer.install.mockRejectedValue(new ConflictError(conflicts));
  const debug = vi.spyOn(logger, 'debug').mockImplementation(() => {});

  const res = await h.post('/packages/sample-plugin/install', {});

  const lines = debug.mock.calls.filter(([line]) => String(line).includes('invoke refused'));
  debug.mockRestore();
  expect(res.body.conflicts).toEqual(conflicts);
  expect(lines).toHaveLength(1);
  expect(JSON.stringify(lines)).not.toContain('made-up-clash');
});

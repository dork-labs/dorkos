/**
 * @vitest-environment node
 *
 * Restarting DorkOS and previewing a package with a program's key, on both doors: the REST path and
 * `POST /api/capabilities/{id}/invoke`. The routes, the key, the gate and both handlers are real.
 * A preview reads the project it is given, so a folder outside the ones DorkOS may use is refused.
 */
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { noopLogger } from '@dorkos/shared/logger';
import { PROGRAM_LEVELS } from '@dorkos/shared/program-schemas';
import { createTestDb } from '@dorkos/test-utils/db';
import { initBoundary } from '../../lib/boundary.js';
import { everyKeyReachesAll } from '../../lib/program-reach/__tests__/program-fixture.js';
import { installProgramReach } from '../../lib/program-reach/program-reach.js';
import { ApprovalService } from '../../services/core/approvals/index.js';
import {
  composeRegistry,
  initCapabilityTierGate,
  resetCapabilityTierGate,
} from '../../services/core/capabilities/index.js';
import {
  adminDomain,
  setServerRestart,
} from '../../services/core/runtime-doors/server/server-restart-capability.js';
import { marketplacePreviewPackageCapability } from '../../services/marketplace/doors/marketplace-preview-capability.js';
import type { MarketplaceMcpDeps } from '../../services/marketplace-mcp/marketplace-mcp-tools.js';
import { createCapabilitiesInvokeRoutes } from '../capabilities-invoke.js';
import { createCapabilityHttpRoutes } from '../capability-http.js';
import { roomAuthorInstall } from './room-author-harness.js';

const restart = vi.fn();
/** Fails as an unreachable publisher would, once a call gets this far. */
const preview = vi.fn(async () => {
  throw new Error('made-up failure');
});

const install = roomAuthorInstall(() => []);
let approvals: ApprovalService;
/** A temp folder; DorkOS may use `allowed` inside it, and not `outside` beside that. */
let root: string;

beforeAll(async () => {
  root = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'preview-boundary-')));
  mkdirSync(path.join(root, 'allowed', 'project'), { recursive: true });
  mkdirSync(path.join(root, 'outside'));
  await initBoundary(path.join(root, 'allowed'));
});
afterAll(() => rmSync(root, { recursive: true, force: true }));

beforeEach(() => {
  restart.mockClear();
  preview.mockClear();
  setServerRestart(restart);
  approvals = new ApprovalService(createTestDb());
  initCapabilityTierGate({ approvals });
  // Served afresh for each test, so each has the restart's whole budget of requests.
  const domains = [
    adminDomain,
    { name: 'marketplace', capabilities: [marketplacePreviewPackageCapability] },
  ];
  const registry = composeRegistry(domains, {
    logger: noopLogger,
    marketplaceDeps: { installer: { preview } } as unknown as MarketplaceMcpDeps,
  });
  install.serve([
    {
      path: '/',
      routes: createCapabilityHttpRoutes({
        registry: () => registry,
        capabilities: domains.flatMap(({ capabilities }) => capabilities),
      }),
    },
    { path: '/api/capabilities', routes: createCapabilitiesInvokeRoutes(registry) },
  ]);
});

afterEach(() => {
  installProgramReach(null);
  resetCapabilityTierGate();
  setServerRestart(undefined);
});

const byId = (id: string) => `/api/capabilities/${id}/invoke`;
const CALLS = [
  ['a restart by path', '/api/admin/restart', {}, restart],
  ['a restart by id', byId('admin.restart'), {}, restart],
  ['a preview by path', '/api/marketplace/packages/made-up/previews', {}, preview],
  [
    'a preview by id',
    byId('marketplace.preview_package'),
    { name: 'made-up', options: {} },
    preview,
  ],
] as const;

describe.each(CALLS)('%s with a program’s key', (_what, url, body, ran) => {
  it.each([null, 'Read only', 'Ask first', 'Act'] as const)(
    'is refused at %s, and nobody is asked',
    async (level) => {
      everyKeyReachesAll(level && PROGRAM_LEVELS[level]);
      const res = await install.as('program key', 'post', url).send(body);
      expect([res.status, res.body.code]).toEqual([403, 'forbidden']);
      expect(res.body.detail).toContain('A key needs Full autonomy');
      expect(ran).not.toHaveBeenCalled();
      expect(approvals.listPending()).toEqual([]);
    }
  );

  it('runs at Full autonomy', async () => {
    everyKeyReachesAll(PROGRAM_LEVELS['Full autonomy']);
    await install.as('program key', 'post', url).send(body);
    expect(ran).toHaveBeenCalledOnce();
  });
});

describe.each([
  [
    'by path',
    '/api/marketplace/packages/made-up/previews',
    (projectPath: string) => ({ projectPath }),
  ],
  [
    'by id',
    byId('marketplace.preview_package'),
    (projectPath: string) => ({ name: 'made-up', options: { projectPath } }),
  ],
] as const)('a preview for a project, %s', (_door, url, bodyFor) => {
  it.each(['person, login off', 'program key'] as const)(
    'reads nothing for %s when the project is outside the folders DorkOS may use',
    async (caller) => {
      everyKeyReachesAll(PROGRAM_LEVELS['Full autonomy']);
      const res = await install.as(caller, 'post', url).send(bodyFor(path.join(root, 'outside')));
      expect([res.status, res.body.code]).toEqual([403, 'outside_boundary']);
      expect(preview).not.toHaveBeenCalled();
    }
  );

  it('looks in the project it was given', async () => {
    everyKeyReachesAll(PROGRAM_LEVELS['Full autonomy']);
    const projectPath = path.join(root, 'allowed', 'project');
    await install.as('program key', 'post', url).send(bodyFor(projectPath));
    expect(preview).toHaveBeenCalledWith(expect.objectContaining({ name: 'made-up', projectPath }));
  });
});

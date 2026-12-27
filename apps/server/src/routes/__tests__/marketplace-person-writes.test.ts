/**
 * The five marketplace writes that are the person's alone, on both of the mount's doors
 * (DOR-4978): their REST path and `POST /api/capabilities/{id}/invoke` refuse the same callers,
 * hold the same writes, and do the same thing once the owner confirms.
 *
 * @vitest-environment node
 */
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { noopLogger } from '@dorkos/shared/logger';
import { createTestDb } from '@dorkos/test-utils/db';

import { initBoundary } from '../../lib/boundary.js';
import { logger } from '../../lib/logger.js';
import { ApprovalService } from '../../services/core/approvals/index.js';
import { wireTestConsent } from '../../services/core/approvals/computer-asks/__tests__/wire-test-asks.js';
import type { RequestIngress } from '../../services/core/remote/ingress-mark.js';
import { composeRegistry } from '../../services/core/capabilities/index.js';
import { MarketplaceCache } from '../../services/marketplace/cache/marketplace-cache.js';
import { DevLinkError } from '../../services/marketplace/dev-links/errors.js';
import { marketplaceDoorsDomain } from '../../services/marketplace/doors/marketplace-door-capabilities.js';
import { listHeldBackPackages } from '../../services/marketplace/consent/ask-withheld-global-plugins.js';
import { MarketplaceSourceManager } from '../../services/marketplace/sources/marketplace-source-manager.js';
import { verifyInstall } from '../../services/marketplace/lib/integrity/verify-install.js';
import type { MarketplaceMcpDeps } from '../../services/marketplace-mcp/marketplace-mcp-tools.js';
import { createCapabilitiesInvokeRoutes } from '../capabilities-invoke.js';
import { createCapabilityHttpRoutes } from '../capability-http.js';
import { frontDoorStepUpHarness } from './front-door-step-up-harness.js';
import {
  RUNS_NOTHING,
  installHeldBack,
  installWithKeptSkill,
  unprovenOnDisk,
} from './marketplace/marketplace.fixtures.js';

const SOURCE = 'https://northwind.example.test/packages';
/** What an unexpected error says, which no log line may add to what the hand route wrote. */
const MARKER = 'made-up-marker';

const base = realpathSync(mkdtempSync(join(tmpdir(), 'marketplace-person-writes-')));
const dorkHome = join(base, 'home');
const devLinks = { unlink: vi.fn(), list: vi.fn() };
const heldBackCards = { approvals: new ApprovalService(createTestDb()), onGranted: vi.fn() };
const sourceManager = new MarketplaceSourceManager(dorkHome);
let headers: Record<string, string> = {};

const registry = composeRegistry([marketplaceDoorsDomain], {
  logger: noopLogger,
  marketplaceDeps: {
    dorkHome,
    devLinks,
    heldBackCards,
    sourceManager,
    cache: new MarketplaceCache(dorkHome),
    fetcher: { fetchMarketplaceJson: vi.fn(async () => ({ name: 'northwind', plugins: [] })) },
    updateFlow: { clearMemos: vi.fn() },
  } as unknown as MarketplaceMcpDeps,
});
const owner = frontDoorStepUpHarness(
  () => [
    {
      path: '/',
      routes: createCapabilityHttpRoutes({
        registry: () => registry,
        capabilities: marketplaceDoorsDomain.capabilities,
      }),
    },
    { path: '/api/capabilities', routes: createCapabilitiesInvokeRoutes(registry) },
  ],
  { headers: () => headers }
);

beforeAll(async () => {
  mkdirSync(dorkHome, { recursive: true });
  await initBoundary(base);
  wireTestConsent();
});
afterAll(() => rmSync(base, { recursive: true, force: true }));
beforeEach(() => {
  headers = {};
  vi.restoreAllMocks();
  devLinks.unlink.mockReset();
  devLinks.unlink.mockResolvedValue({ restored: 'removed' });
});

/** The five writes: the REST request, the same input by id, and whether it is held. */
const WRITES = [
  {
    id: 'marketplace.add_source',
    method: 'post',
    path: '/api/marketplace/sources',
    body: { name: 'northwind', source: SOURCE, enabled: false },
    input: { name: 'northwind', source: SOURCE, enabled: false },
  },
  {
    id: 'marketplace.remove_source',
    method: 'delete',
    path: '/api/marketplace/sources?name=northwind',
    body: undefined,
    input: { name: 'northwind' },
  },
  {
    id: 'marketplace.decide_held_back',
    method: 'post',
    path: '/api/marketplace/held-back/northwind/decision',
    body: { decision: 'refuse', effects: RUNS_NOTHING, bindsTo: 'sha256:none' },
    input: {
      name: 'northwind',
      decision: 'refuse',
      effects: RUNS_NOTHING,
      bindsTo: 'sha256:none',
    },
  },
  {
    id: 'marketplace.keep_files',
    method: 'post',
    path: '/api/marketplace/packages/northwind/keep-files',
    body: { keepKey: 'k' },
    input: { name: 'northwind', keepKey: 'k' },
  },
  {
    id: 'marketplace.delete_dev_link',
    method: 'delete',
    path: '/api/marketplace/dev-links/northwind?scope=global',
    body: undefined,
    input: { name: 'northwind', scope: 'global' },
  },
] as const;

type Write = Pick<(typeof WRITES)[number], 'id' | 'method' | 'path'> & {
  body: object | undefined;
  input: object;
};

/** Send one write through its REST path, then by id. */
async function bothDoors(write: Write, via: RequestIngress = 'direct') {
  const byPath = owner.call(write.method, write.path, via);
  return [
    await (write.body ? byPath.send(write.body) : byPath),
    await owner.call('post', `/api/capabilities/${write.id}/invoke`, via).send(write.input),
  ];
}

describe.each(WRITES)('$id', (write) => {
  it('refuses an agent and an approval token on both doors, even beside the owner’s sign-in', async () => {
    for (const header of ['X-DorkOS-Agent', 'X-DorkOS-Approval']) {
      headers = { [header]: 'x' };
      for (const res of await bothDoors(write)) {
        expect(res.status).toBe(403);
        expect(res.body.code).toBe('operator_only');
      }
    }
    expect(devLinks.unlink).not.toHaveBeenCalled();
  });

  it('refuses the owner’s sign-in on the network on both doors', async () => {
    for (const res of await bothDoors(write, 'lan')) {
      expect(res.status).toBe(403);
      expect(res.body.heldActionId).toBeUndefined();
    }
    expect(devLinks.unlink).not.toHaveBeenCalled();
  });

  it('is refused below the mount', async () => {
    await expect(registry.invoke(write.id, write.input, {})).rejects.toMatchObject({
      payload: { code: 'PERSON_ONLY' },
    });
  });
});

/** What the app shows of one held-back package, and the key to its leftover files. */
async function shownOf(name: string, root?: string) {
  const packages = await listHeldBackPackages(dorkHome, { bindings: true });
  const { effects, bindsTo } = packages.find((pkg) => pkg.name === name)!;
  const integrity = root ? ((await verifyInstall(root)) as { unproven?: { keepKey: string } }) : {};
  return { effects, bindsTo, keepKey: integrity.unproven?.keepKey };
}

/** The packages still held back from every chat. */
const heldBackNames = async () =>
  (await listHeldBackPackages(dorkHome, { bindings: false })).map((pkg) => pkg.name);

describe('by id, once the owner confirms', () => {
  const invoke = (id: string, input: object) =>
    owner.call('post', `/api/capabilities/${id}/invoke`).send(input);

  it('adds a source, and removes one at once', async () => {
    const held = await invoke('marketplace.add_source', {
      name: 'by-id',
      source: SOURCE,
      enabled: false,
    });
    expect(held.status).toBe(428);
    expect(await sourceManager.get('by-id')).toBeNull();
    expect((await owner.confirm(held.body.heldActionId)).body).toMatchObject({ ok: true });
    expect(await sourceManager.get('by-id')).toMatchObject({ source: SOURCE });

    const removed = await invoke('marketplace.remove_source', { name: 'by-id' });
    expect(removed.status).toBeLessThan(300);
    expect(await sourceManager.get('by-id')).toBeNull();
  });

  it('lets a held-back package run, and keeps its leftover files, only on the confirm', async () => {
    const root = await installWithKeptSkill(dorkHome, 'by-id-pack');
    const { keepKey, effects, bindsTo } = await shownOf('by-id-pack', root);

    const keep = await invoke('marketplace.keep_files', { name: 'by-id-pack', keepKey });
    expect(keep.status).toBe(428);
    expect(await unprovenOnDisk(root)).toBeDefined();
    expect((await owner.confirm(keep.body.heldActionId)).body).toMatchObject({
      status: 200,
      result: { outcome: 'kept' },
    });
    expect(await unprovenOnDisk(root)).toBeUndefined();

    const allow = await invoke('marketplace.decide_held_back', {
      name: 'by-id-pack',
      decision: 'allow',
      effects,
      bindsTo,
    });
    expect(allow.status).toBe(428);
    expect(await heldBackNames()).toContain('by-id-pack');
    expect((await owner.confirm(allow.body.heldActionId)).body).toMatchObject({ ok: true });
    expect(await heldBackNames()).not.toContain('by-id-pack');
  });

  it('refuses a held-back package and unlinks a dev link at once', async () => {
    await installHeldBack(dorkHome, 'by-id-refused');
    const { effects, bindsTo } = await shownOf('by-id-refused');
    const refused = await invoke('marketplace.decide_held_back', {
      name: 'by-id-refused',
      decision: 'refuse',
      effects,
      bindsTo,
    });
    expect(refused.status).toBeLessThan(300);

    const unlinked = await invoke('marketplace.delete_dev_link', { name: 'flow', scope: 'global' });
    expect(unlinked).toMatchObject({ status: 200, body: { restored: 'removed' } });
    expect(devLinks.unlink).toHaveBeenCalledExactlyOnceWith({ name: 'flow', scope: 'global' });
  });

  it('answers a decision on a package that is not held back before asking anyone', async () => {
    const res = await invoke('marketplace.decide_held_back', {
      name: 'nowhere',
      decision: 'allow',
      effects: RUNS_NOTHING,
      bindsTo: 'sha256:none',
    });
    expect(res.status).toBe(412);
    expect(res.body.heldActionId).toBeUndefined();
  });
});

describe('the sentences the routes gave', () => {
  it.each([
    ['delete', '/api/marketplace/sources', 'Name the source to remove.'],
    ['delete', '/api/marketplace/sources?name=', 'Name the source to remove.'],
    ['delete', '/api/marketplace/sources?name=a&name=b', 'Name the source to remove.'],
    ['delete', '/api/marketplace/dev-links/..%2Fetc', 'That is not a package name.'],
    [
      'delete',
      '/api/marketplace/dev-links/flow?scope=project&projectPath=/etc/evil',
      '`projectPath` is outside the folders DorkOS may use.',
    ],
  ] as const)('%s %s', async (method, path, detail) => {
    const res = await owner.call(method, path);
    expect(res.body).toMatchObject({ status: res.status, detail });
    expect(res.headers['content-type']).toBe('application/problem+json');
  });

  it('answers an unlink of nothing with the name it was asked for', async () => {
    devLinks.unlink.mockRejectedValue(
      new DevLinkError('dev_link_not_found', 404, 'No dev link.', { name: 'flow' })
    );
    const res = await owner.call('delete', '/api/marketplace/dev-links/flow?scope=global');
    expect(res.status).toBe(404);
    expect(res.body).toMatchObject({
      code: 'not_found',
      detail: 'There is no dev link by that name.',
      name: 'flow',
    });
  });
});

describe('keeping files, held', () => {
  it('writes to the installation the sheet was about, and refuses when the project now leads elsewhere', async () => {
    // Purpose: the owner confirms one installation; another put in its place is not kept for them.
    const roots: string[] = [];
    for (const name of ['first', 'second']) {
      // A project keeps its packages under `.dork`, laid out as the global folder is.
      roots.push(await installWithKeptSkill(join(base, name, '.dork'), 'kept-pack'));
    }
    const project = join(base, 'project');
    symlinkSync(join(base, 'first'), project);
    const { unproven } = (await verifyInstall(roots[0]!)) as { unproven?: { keepKey: string } };

    const held = await owner
      .call('post', '/api/marketplace/packages/kept-pack/keep-files')
      .send({ keepKey: unproven!.keepKey, projectPath: project });
    expect(held.status).toBe(428);
    rmSync(project);
    symlinkSync(join(base, 'second'), project);

    const confirmed = await owner.confirm(held.body.heldActionId);
    expect(confirmed.body).toMatchObject({ status: 412 });
    for (const root of roots) expect(await unprovenOnDisk(root)).toBeDefined();
  });
});

describe('an unexpected error', () => {
  it('is logged once by the write itself and by nothing on the mount', async () => {
    // Purpose: the mount's own failure line writes the raw error; a moved route must not add one.
    const failing = new Error(MARKER);
    const lines = (['debug', 'info', 'warn', 'error'] as const).map((level) =>
      vi.spyOn(logger, level).mockImplementation(() => {})
    );
    const withMarker = () =>
      lines
        .flatMap((spy) => spy.mock.calls as unknown[][])
        .filter((call) =>
          call.some((arg) =>
            (arg instanceof Error ? arg.message : (JSON.stringify(arg) ?? '')).includes(MARKER)
          )
        );

    devLinks.unlink.mockRejectedValue(failing);
    const unlinked = await owner.call('delete', '/api/marketplace/dev-links/flow?scope=global');
    expect(unlinked.body.detail).toBe("Couldn't unlink the dev link. Try again.");
    expect(withMarker()).toEqual([['[Marketplace] Failed to unlink the dev link', failing]]);

    lines.forEach((spy) => spy.mockClear());
    vi.spyOn(sourceManager, 'get').mockRejectedValue(failing);
    const removed = await owner.call('delete', '/api/marketplace/sources?name=flow');
    expect(removed.body.detail).toBe("Couldn't remove the package source. Try again.");
    const added = await owner
      .call('post', '/api/marketplace/sources')
      .send({ name: 'flow', source: SOURCE });
    expect(added.body.detail).toBe("Couldn't add the package source. Try again.");
    expect(withMarker()).toEqual([
      ['[Marketplace] Failed to remove source flow', failing],
      ['[Marketplace] Failed to add source', failing],
    ]);

    // A package that may run but whose chats could not be refreshed.
    const root = await installWithKeptSkill(dorkHome, 'unlucky');
    const { keepKey, ...review } = await shownOf('unlucky', root);
    heldBackCards.onGranted.mockRejectedValue(failing);
    lines.forEach((spy) => spy.mockClear());
    const held = await owner
      .call('post', '/api/marketplace/packages/unlucky/keep-files')
      .send({ keepKey, review });
    expect((await owner.confirm(held.body.heldActionId)).body.status).toBe(500);
    expect(withMarker()).toEqual([
      ['[Marketplace] request failed', failing],
      ['[Marketplace] Failed to keep the files of unlucky', failing],
    ]);

    // The same for a decision: what it said is the write's own line, once.
    await installHeldBack(dorkHome, 'unlucky-too');
    const { effects, bindsTo } = await shownOf('unlucky-too');
    lines.forEach((spy) => spy.mockClear());
    const asked = await owner
      .call('post', '/api/marketplace/held-back/unlucky-too/decision')
      .send({ decision: 'allow', effects, bindsTo });
    expect((await owner.confirm(asked.body.heldActionId)).body.status).toBe(500);
    expect(withMarker()).toEqual([
      ['[Marketplace] Failed to record a decision for unlucky-too', failing],
    ]);
    heldBackCards.onGranted.mockReset();
  });
});

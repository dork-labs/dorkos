/**
 * Making and removing a workspace answer a person and an agent differently (DOR-4978), on both of
 * the mount's doors: their REST path and `POST /api/capabilities/{id}/invoke`. Real git
 * repositories, the real workspace service and the real approval cards.
 *
 * @vitest-environment node
 */
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { Hono } from 'hono';
import { createTestDb } from '@dorkos/test-utils/db';
import { noopLogger } from '@dorkos/shared/logger';
import { PROGRAM_LEVELS } from '@dorkos/shared/program-schemas';
import type { AuditEvent } from '@dorkos/shared/audit-schemas';

import type { ApiEnv } from '../../http/api-chain.js';
import { logger } from '../../lib/logger.js';
import { installProgramReach } from '../../lib/program-reach/program-reach.js';
import { createCapabilityAttributionObserver } from '../../services/core/agent-identity/capability-attribution.js';
import type { AgentIdentity } from '../../services/core/agent-identity/index.js';
import { ApprovalService } from '../../services/core/approvals/index.js';
import { wireTestAsks } from '../../services/core/approvals/computer-asks/__tests__/wire-test-asks.js';
import { readOwnerAccount } from '../../services/core/auth/index.js';
import { resetHeldStepUpsForTests } from '../../services/core/auth/step-up/step-up-holds.js';
import {
  composeRegistry,
  initCapabilityTierGate,
  resetCapabilityTierGate,
} from '../../services/core/capabilities/index.js';
import { dorkosToolReadOf } from '../../services/core/capabilities/dorkos-tool-reads.js';
import { configManager } from '../../services/core/config-manager.js';
import { workspacesDomain } from '../../services/core/self-description/dorkos-registry.js';
import { TokenConfirmationProvider } from '../../services/marketplace-mcp/confirmation-provider.js';
import type { ActivityService } from '../../services/record/activity/activity-service.js';
import { AccountIds } from '../../services/record/audit/account-ids.js';
import { AuditLog } from '../../services/record/audit/audit-log.js';
import { initAuditTrail, resetAuditTrail } from '../../services/record/audit/audit-trail.js';
import {
  createWorkspaceSubsystem,
  setWorkspaceApprovals,
  setWorkspaceManager,
  type WorkspaceSubsystem,
} from '../../services/workspace/index.js';
import { createCapabilitiesInvokeRoutes } from '../capabilities-invoke.js';
import { createCapabilityHttpRoutes } from '../capability-http.js';
import { frontDoorStepUpHarness } from './front-door-step-up-harness.js';

const DOORS = ['path', 'id'] as const;
type Door = (typeof DOORS)[number];
const AGENT: AgentIdentity = {
  agentPath: '/projects/tender',
  displayName: 'Tender',
  createdAt: new Date().toISOString(),
};

let base = '';
let source = '';
let sub: WorkspaceSubsystem;
/** Whom the next request is from, beside its cookie. */
let identity: AgentIdentity | undefined;

const db = createTestDb();
const approvals = new ApprovalService(db);
const audit = new AuditLog(db);
const feed = vi.fn();
const registry = composeRegistry(
  [workspacesDomain],
  { logger: noopLogger },
  createCapabilityAttributionObserver({ emit: feed } as unknown as ActivityService)
);
const speaker = new Hono<ApiEnv>().use('*', async (c, next) => {
  if (identity) c.set('agentIdentity', identity);
  await next();
});
const owner = frontDoorStepUpHarness(() => [
  { path: '/', routes: speaker },
  {
    path: '/',
    routes: createCapabilityHttpRoutes({
      registry: () => registry,
      capabilities: workspacesDomain.capabilities,
    }),
  },
  { path: '/api/capabilities', routes: createCapabilitiesInvokeRoutes(registry) },
]);

const git = (args: string[], cwd: string) => execFileSync('git', args, { cwd, stdio: 'pipe' });
/** What the source's workspace commands leave behind when they run. */
const ran = (what: 'SETUP' | 'CLEANUP') => existsSync(path.join(base, what));
const checkout = (key = 'w1') => path.join(base, 'workspaces', 'northwind', key);
/** Write the source's workspace commands. */
async function declare(hooks: { after_create?: string[]; before_remove?: string[] }) {
  await mkdir(path.join(source, '.dork'), { recursive: true });
  await writeFile(path.join(source, '.dork', 'workspace.json'), JSON.stringify({ hooks }));
}
const touch = (what: string) => `touch ${path.join(base, what)}`;

beforeAll(() => {
  wireTestAsks();
  initAuditTrail({
    log: audit,
    accounts: new AccountIds({ db, installId: 'test', readOwnerAccount: () => null }),
  });
  initCapabilityTierGate({ approvals });
  const provider = new TokenConfirmationProvider(approvals);
  setWorkspaceApprovals(() => provider);
});
afterAll(() => {
  setWorkspaceApprovals(() => undefined);
  resetCapabilityTierGate();
  resetAuditTrail();
  db.$client.close();
});
beforeEach(async () => {
  resetHeldStepUpsForTests();
  identity = undefined;
  base = await realpath(await mkdtemp(path.join(tmpdir(), 'ws-doors-')));
  source = path.join(base, 'source');
  await mkdir(source);
  git(['init', '-b', 'main', '.'], source);
  git(['config', 'user.email', 't@example.com'], source);
  git(['config', 'user.name', 'Test'], source);
  await writeFile(path.join(source, 'README.md'), '# northwind\n');
  git(['add', '.'], source);
  git(['commit', '-m', 'init'], source);
  sub = createWorkspaceSubsystem({
    db: createTestDb(),
    dorkHome: base,
    config: {
      enabled: true,
      rootPath: path.join(base, 'workspaces'),
      portBase: 4250,
      portBlockSize: 10,
      defaultProvider: 'worktree',
      retentionCap: null,
    },
  });
  setWorkspaceManager(sub.service);
});
afterEach(async () => {
  installProgramReach(null);
  for (const { approvalId } of approvals.listPending()) approvals.deny(approvalId);
  await rm(base, { recursive: true, force: true });
});

/** Make a workspace through one door. */
function make(door: Door, more: Record<string, unknown> = {}) {
  const body = { projectKey: 'northwind', key: 'w1', source, ...more };
  return door === 'path'
    ? owner.call('post', '/api/workspaces').send(body)
    : owner.call('post', '/api/capabilities/workspaces.create_workspace/invoke').send(body);
}
/** Remove one through one door: a query on the path, JSON by id. */
function remove(door: Door, id: string, more: Record<string, string> = {}) {
  return door === 'path'
    ? owner.call('delete', `/api/workspaces/${id}?${new URLSearchParams(more)}`)
    : owner.call('post', '/api/capabilities/workspaces.delete/invoke').send({ id, ...more });
}
/** By id every answer that ran is a 200; the path keeps its own status. */
const status = (door: Door, onPath: number) => (door === 'path' ? onPath : 200);

/** A workspace made before its removal commands were recorded, whose source now has one. */
async function olderWorkspace(): Promise<string> {
  const made = await make('path');
  expect(made.status, JSON.stringify(made.body)).toBe(201);
  const manifest = sub.store.manifestPath('northwind', 'w1');
  const { removeHooks: _dropped, ...older } = JSON.parse(await readFile(manifest, 'utf8'));
  await writeFile(manifest, JSON.stringify(older));
  await declare({ before_remove: [touch('CLEANUP')] });
  return made.body.id as string;
}
/** The hash of those commands, as a person is shown it. */
const shownHash = async (id: string) =>
  (await remove('path', id, { force: 'true' })).body.reviewHash as string;

describe.each(DOORS)('a person, by %s', (door) => {
  it('is shown what a workspace brings, and makes it only once they confirm', async () => {
    await declare({ after_create: [touch('SETUP')] });
    const shown = await make(door);
    expect([shown.status, shown.body.code]).toEqual([409, 'needs_review']);
    expect(shown.body.workspace.hooks.after_create).toEqual([touch('SETUP')]);

    const { reviewHash } = shown.body.workspace;
    const held = await make(door, { approvedReviewHash: reviewHash });
    expect(held.status, JSON.stringify(held.body)).toBe(428);
    expect([existsSync(checkout()), ran('SETUP')]).toEqual([false, false]);

    const { body } = await owner.confirm(held.body.heldActionId);
    expect(body).toMatchObject({ ok: true, status: status(door, 201) });
    expect([existsSync(checkout()), ran('SETUP')]).toEqual([true, true]);
    expect(approvals.listPending()).toEqual([]);
  });

  it.each([
    ['other commands', () => declare({ after_create: [touch('CLEANUP')] })],
    ['no commands at all', () => declare({})],
  ])('makes nothing when the source brings %s by the confirm', async (_what, change) => {
    await declare({ after_create: [touch('SETUP')] });
    const { reviewHash } = (await make(door)).body.workspace;
    const held = await make(door, { approvedReviewHash: reviewHash });
    await change();
    const { body } = await owner.confirm(held.body.heldActionId);
    expect([body.status, body.result?.code], JSON.stringify(body)).toEqual([409, 'needs_review']);
    expect([existsSync(checkout()), ran('SETUP'), ran('CLEANUP')]).toEqual([false, false, false]);
  });

  it('makes one that brings nothing at once, and one whose commands they already allowed', async () => {
    expect((await make(door)).status).toBe(status(door, 201));
    await declare({ after_create: [touch('SETUP')] });
    const second = { key: 'w2' };
    const { reviewHash } = (await make(door, second)).body.workspace;
    const held = await make(door, { ...second, approvedReviewHash: reviewHash });
    expect((await owner.confirm(held.body.heldActionId)).body.ok).toBe(true);

    expect((await make(door, { key: 'w3' })).status).toBe(status(door, 201));
    await declare({ after_create: [touch('CLEANUP')] });
    expect((await make(door, { key: 'w4' })).status).toBe(409);
  });

  it('is shown removal commands, and runs them only once they confirm', async () => {
    const id = await olderWorkspace();
    const shown = await remove(door, id, { force: 'true' });
    expect([shown.status, shown.body.code]).toEqual([409, 'needs_review']);
    expect(shown.body.commands).toEqual([touch('CLEANUP')]);

    const yes = { force: 'true', approvedRemoveHooks: shown.body.reviewHash };
    const held = await remove(door, id, yes);
    expect(held.status).toBe(428);
    expect([existsSync(checkout()), ran('CLEANUP')]).toEqual([true, false]);
    expect((await owner.confirm(held.body.heldActionId)).body).toMatchObject({
      ok: true,
      status: 200,
      result: { removed: true },
    });
    expect([existsSync(checkout()), ran('CLEANUP')]).toEqual([false, true]);
  });

  it('removes nothing when the removal commands changed by the confirm', async () => {
    const id = await olderWorkspace();
    const approvedRemoveHooks = await shownHash(id);
    const held = await remove(door, id, { force: 'true', approvedRemoveHooks });
    await declare({ before_remove: [touch('SETUP')] });
    const { body } = await owner.confirm(held.body.heldActionId);
    expect([body.status, body.result?.code]).toEqual([409, 'needs_review']);
    expect([existsSync(checkout()), ran('SETUP'), ran('CLEANUP')]).toEqual([true, false, false]);
  });

  it('keeps unsaved work unless force is exactly true', async () => {
    const { id } = (await make('path')).body;
    await writeFile(path.join(checkout(), 'notes.txt'), 'made up');
    for (const more of [{}, { force: 'false' }] as Record<string, string>[]) {
      expect((await remove(door, id, more)).body).toMatchObject({
        removed: false,
        blocked: 'dirty',
      });
    }
    expect((await remove(door, id, { force: 'yes' })).status).toBe(400);
    expect(existsSync(checkout())).toBe(true);
    expect((await remove(door, id, { force: 'true' })).body).toEqual({ removed: true });
  });

  it('is told when no workspace has the id, before anything is held', async () => {
    const calls: Record<string, string>[] = [{}, { approvedRemoveHooks: 'sha256:made-up' }];
    for (const more of calls) {
      const res = await remove(door, 'made-up', more);
      expect([res.status, res.body.detail]).toEqual([404, 'No workspace with that id.']);
    }
  });
});

/** The workspace's own card, which every caller below waits on. */
function cardOf(door: Door, res: { status: number; body: Record<string, string> }) {
  expect(res.status, JSON.stringify(res.body)).toBe(status(door, 202));
  expect(res.body).toMatchObject({ status: 'requires_confirmation' });
  expect(res.body.heldActionId).toBeUndefined();
  const [card] = approvals.listPending();
  return { approvalId: card!.approvalId, confirmationToken: res.body.confirmationToken! };
}

describe.each(DOORS)('an agent, by %s', (door) => {
  beforeEach(() => void (identity = AGENT));

  it('waits on the workspace’s own card, whose yes works on the other door', async () => {
    await declare({ after_create: [touch('SETUP')] });
    const asked = await make(door);
    const { approvalId, confirmationToken } = cardOf(door, asked);
    expect(approvals.getPending(approvalId)?.detail).toContain(touch('SETUP'));
    // A person's hash is not an agent's yes, and neither is a token nobody answered.
    const { reviewHash } = asked.body.workspace;
    for (const tried of [{ approvedReviewHash: reviewHash }, { confirmationToken }]) {
      expect((await make(door, tried)).body.status).toBe('requires_confirmation');
    }
    expect([existsSync(checkout()), ran('SETUP')]).toEqual([false, false]);

    approvals.grant(approvalId);
    const other = door === 'path' ? 'id' : 'path';
    const made = await make(other, { confirmationToken });
    expect(made.status).toBe(status(other, 201));
    expect(ran('SETUP')).toBe(true);
    // What it brings is the source's own words, so only the waiting answer marks the turn.
    const marks = dorkosToolReadOf('workspaces.create_workspace') as (answer: unknown) => boolean;
    expect([marks(asked.body), marks(made.body)]).toEqual([true, false]);
  });

  it('is not let through when what it brings changed after the yes', async () => {
    await declare({ after_create: [touch('SETUP')] });
    const { approvalId, confirmationToken } = cardOf(door, await make(door));
    approvals.grant(approvalId);
    await declare({ after_create: [touch('CLEANUP')] });
    await make(door, { confirmationToken });
    expect([existsSync(checkout()), ran('SETUP'), ran('CLEANUP')]).toEqual([false, false, false]);
  });

  it('makes one that brings nothing unasked', async () => {
    expect((await make(door)).status).toBe(status(door, 201));
    expect(approvals.listPending()).toEqual([]);
  });

  it('removes one without commands nobody reviewed, whatever hash it sends', async () => {
    identity = undefined;
    const id = await olderWorkspace();
    const approvedRemoveHooks = await shownHash(id);
    identity = AGENT;
    const res = await remove(door, id, { force: 'true', approvedRemoveHooks });
    expect([res.status, res.body]).toEqual([
      200,
      { removed: true, skippedHooks: [touch('CLEANUP')] },
    ]);
    expect(ran('CLEANUP')).toBe(false);
  });

  it('is refused once its access was turned off', async () => {
    identity = undefined;
    const { id } = (await make('path')).body;
    identity = { ...AGENT, inactive: 'revoked' };
    for (const res of [await make(door, { key: 'w2' }), await remove(door, id)]) {
      expect([res.status, res.body.code]).toEqual([403, 'forbidden']);
    }
    expect([existsSync(checkout()), existsSync(checkout('w2'))]).toEqual([true, false]);
    expect(approvals.listPending()).toEqual([]);
  });
});

describe('a call that names no agent, with login off', () => {
  beforeEach(() => configManager.set('auth', { ...configManager.get('auth'), enabled: false }));
  afterEach(() => configManager.set('auth', { ...configManager.get('auth'), enabled: true }));

  it('waits on a card for every new workspace by id', async () => {
    const res = await make('id').unset('Cookie');
    expect(res.body.status, JSON.stringify(res.body)).toBe('requires_confirmation');
    expect(existsSync(checkout())).toBe(false);
  });

  it.each(DOORS)('removes one by %s, leaving out commands nobody reviewed', async (door) => {
    const id = await olderWorkspace();
    await writeFile(path.join(checkout(), 'notes.txt'), 'made up');
    const kept = await remove(door, id, { skipRemoveHooks: 'true' }).unset('Cookie');
    expect(kept.body).toMatchObject({ removed: false, blocked: 'dirty' });

    const forced = { force: 'true', skipRemoveHooks: 'true' };
    const res = await remove(door, id, forced).unset('Cookie');
    expect([res.status, res.body]).toEqual([
      200,
      { removed: true, skippedHooks: [touch('CLEANUP')] },
    ]);
    expect([existsSync(checkout()), ran('CLEANUP')]).toEqual([false, false]);
    expect(approvals.listPending()).toEqual([]);
  });
});

describe.each(DOORS)('a program’s key, by %s', (door) => {
  type As = keyof typeof PROGRAM_LEVELS | 'no level' | 'saved';
  /** Make a key at one level, or the command line's saved key, and answer how to send as it. */
  async function keyAs(as: As) {
    const { key, id: keyId } = await owner
      .auth()!
      .api.createApiKey({ body: { userId: readOwnerAccount()!.id, name: 'made-up key' } });
    const saved = as === 'saved';
    installProgramReach({
      setting: () => ({
        reach: saved ? 'own' : 'all',
        level: saved || as === 'no level' ? null : PROGRAM_LEVELS[as],
        wordsTrusted: false,
      }),
      seated: () => new Set(),
      savedKeyId: () => (saved ? keyId : undefined),
    });
    return (req: ReturnType<typeof make>) =>
      req.unset('Cookie').set('Authorization', `Bearer ${key}`);
  }

  it('waits on the workspace’s card at Full autonomy, never the hold', async () => {
    await declare({ after_create: [touch('SETUP')] });
    const send = await keyAs('Full autonomy');
    const { approvalId, confirmationToken } = cardOf(door, await send(make(door)));
    expect(existsSync(checkout())).toBe(false);
    approvals.grant(approvalId);
    expect((await send(make(door, { confirmationToken }))).status).toBe(status(door, 201));
  });

  it('removes without commands nobody reviewed at Full autonomy', async () => {
    const id = await olderWorkspace();
    const approvedRemoveHooks = await shownHash(id);
    const send = await keyAs('Full autonomy');
    const res = await send(remove(door, id, { force: 'true', approvedRemoveHooks }));
    expect([res.status, res.body.skippedHooks]).toEqual([200, [touch('CLEANUP')]]);
    expect(ran('CLEANUP')).toBe(false);
  });

  // The command line's saved key reaches its own chats only, never this computer's workspaces.
  it.each(['Read only', 'no level', 'Ask first', 'Act', 'saved'] as const)(
    'is refused at %s',
    async (as) => {
      const { id } = (await make('path')).body;
      const send = await keyAs(as);
      for (const res of [await send(make(door, { key: 'w2' })), await send(remove(door, id))]) {
        expect(res.status, JSON.stringify(res.body)).toBe(403);
      }
      expect([existsSync(checkout()), existsSync(checkout('w2'))]).toEqual([true, false]);
      expect(approvals.listPending()).toEqual([]);
    }
  );
});

describe.each(DOORS)('the records of these calls, by %s', (door) => {
  it('name the action, never the source, its commands or the hash', async () => {
    const rows: AuditEvent[] = [];
    const stop = audit.observe((row) => rows.push(row));
    feed.mockClear();
    await declare({ after_create: [touch('SETUP')] });
    const { reviewHash } = (await make(door)).body.workspace;
    const held = await make(door, { approvedReviewHash: reviewHash });
    await owner.confirm(held.body.heldActionId);
    identity = AGENT;
    await make(door, { key: 'w2' });
    await remove(door, 'made-up');

    stop();
    // The settings row for the remembered yes names the project, as it always did.
    const kept = JSON.stringify([
      rows.filter((row) => row.action !== 'config.changed'),
      feed.mock.calls,
    ]);
    // A person's calls are in the audit log, an agent's in Activity.
    for (const id of ['workspaces.create_workspace', 'workspaces.delete'])
      expect(kept).toContain(id);
    for (const hidden of [base, 'touch ', reviewHash]) expect(kept).not.toContain(hidden);
  });
});

describe('an unexpected failure', () => {
  it.each(['ensure', 'remove'] as const)('is logged as before and never sent (%s)', async (op) => {
    const { id } = (await make('path')).body;
    const err = new Error('made-up-marker');
    vi.spyOn(sub.service, op).mockRejectedValue(err);
    const logged = vi.spyOn(logger, 'error').mockImplementation(() => {});
    const res = await (op === 'ensure' ? make('path', { key: 'w2' }) : remove('path', id));
    const lines = logged.mock.calls.filter((call) => JSON.stringify(call).includes('workspaces'));
    logged.mockRestore();
    expect([res.status, res.body.code]).toEqual([500, 'internal_error']);
    expect(JSON.stringify(res.body)).not.toContain('made-up-marker');
    const route = op === 'ensure' ? 'POST /' : 'DELETE /:id';
    expect(lines).toEqual([[`[workspaces] ${route} failed`, { err }]]);
  });
});

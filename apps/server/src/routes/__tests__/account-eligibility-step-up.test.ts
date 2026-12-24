/**
 * Widening where a Claude account may work waits for the owner to confirm it's
 * them (DOR-4355): a project allowed every account again, an account freed for
 * any project, or agents let back onto an account on their own. Narrowing a
 * rule stays immediate. The capability mount serves these writes (DOR-4978), on
 * their own paths and on `/invoke` alike.
 */
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { noopLogger } from '@dorkos/shared/logger';
import type { UserConfig } from '@dorkos/shared/config-schema';
import { createRuntimesRoutes } from '../runtimes.js';
import { initBoundary } from '../../lib/boundary.js';
import { configManager } from '../../services/core/config-manager.js';
import { setAccountUsageStore } from '../../services/core/usage/current-usage-store.js';
import type { AccountUsageStore } from '../../services/core/usage/account-usage-store.js';
import { resetHeldStepUpsForTests } from '../../services/core/auth/step-up/step-up-holds.js';
import { frontDoorStepUpHarness } from './front-door-step-up-harness.js';
import { capabilityGroup } from '../../http/__tests__/capability-group.js';
import { runtimeReadsDomain } from '../../services/core/runtime-doors/runtime-read-capabilities.js';
import { composeRegistry } from '../../services/core/capabilities/index.js';
import { createCapabilitiesInvokeRoutes } from '../capabilities-invoke.js';
import { readOwnerAccount } from '../../services/core/auth/index.js';
import { setAccountRuleWrites } from '../../services/core/runtime-doors/account-rules/account-rule-port.js';
import { accountRuleWrites } from '../runtimes-account-rule-writes.js';

const INVOKE = (id: string) => `/api/capabilities/runtimes.${id}/invoke`;

describe('widening an account rule waits for the owner', () => {
  let tmp: string;
  let project: string;
  // The account-rule writes are capabilities the mount serves (DOR-4978); the routes wire them.
  const owner = frontDoorStepUpHarness(() => [
    capabilityGroup(runtimeReadsDomain),
    {
      path: '/api/capabilities',
      routes: createCapabilitiesInvokeRoutes(
        composeRegistry([runtimeReadsDomain], { logger: noopLogger })
      ),
    },
    { path: '/api/runtimes', routes: createRuntimesRoutes({ activity: undefined }) },
  ]);
  afterEach(() => setAccountRuleWrites(accountRuleWrites(undefined)));

  beforeAll(async () => {
    tmp = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'acct-step-up-')));
    project = path.join(tmp, 'northwind.app');
    await fs.mkdir(project);
    execFileSync('git', ['init', '-q', project]);
    await initBoundary(tmp);
  });
  afterAll(async () => {
    setAccountUsageStore(undefined);
    await fs.rm(tmp, { recursive: true, force: true });
  });
  beforeEach(() => {
    resetHeldStepUpsForTests();
    setAccountUsageStore({
      listAccounts: () => [
        { id: 'northwind', label: 'Northwind', color: '#111111', implicit: false, routable: true },
        { id: 'default', label: 'Main', color: '#333333', implicit: true, routable: true },
      ],
      usageOfAccount: () => ({ state: 'ok', windows: [] }),
    } as unknown as AccountUsageStore);
    const runtimes = configManager.get('runtimes') as Record<string, unknown>;
    configManager.set('runtimes', {
      ...runtimes,
      claudeCode: {
        ...(runtimes.claudeCode as Record<string, unknown>),
        accounts: [
          {
            id: 'northwind',
            path: '/made-up/claude-northwind',
            label: 'Northwind',
            color: null,
            noAutoMove: true,
          },
        ],
        defaultAccountOnlyProjects: null,
        projectAccounts: {},
      },
    } as unknown as UserConfig['runtimes']);
  });
  const claudeCode = () =>
    (configManager.get('runtimes') as { claudeCode: Record<string, unknown> }).claudeCode;

  it('holds letting a project use every account again until the owner confirms it', async () => {
    const url = '/api/runtimes/claude-code/project-accounts';
    const narrowed = await owner
      .call('put', url, 'own-tunnel')
      .send({ project, allow: ['northwind'] });
    expect(narrowed.status, JSON.stringify(narrowed.body)).toBe(200);
    expect(narrowed.body.heldActionId).toBeUndefined();

    const held = await owner.call('put', url, 'own-tunnel').send({ project, allow: null });
    expect(held.status).toBe(428);
    expect(claudeCode().projectAccounts).toMatchObject({ [project]: { allow: ['northwind'] } });
    expect((await owner.confirm(held.body.heldActionId, 'own-tunnel', true)).body.code).toBe(
      'held_by_another_browser'
    );
    expect(claudeCode().projectAccounts).toMatchObject({ [project]: { allow: ['northwind'] } });
    expect((await owner.confirm(held.body.heldActionId, 'own-tunnel')).body).toMatchObject({
      ok: true,
      status: 200,
      result: { allow: null },
    });
    expect(claudeCode().projectAccounts).not.toHaveProperty(project);
  });

  it('holds freeing an account for any project until the owner confirms it', async () => {
    const url = '/api/runtimes/claude-code/accounts/default/only-projects';
    const narrowed = await owner.call('put', url, 'managed').send({ projects: [project] });
    expect(narrowed.status, JSON.stringify(narrowed.body)).toBe(200);
    expect(narrowed.body.heldActionId).toBeUndefined();
    expect(claudeCode().defaultAccountOnlyProjects).toEqual([project]);

    const held = await owner.call('put', url, 'managed').send({ projects: null });
    expect(held.status).toBe(428);
    expect(claudeCode().defaultAccountOnlyProjects).toEqual([project]);
    expect((await owner.confirm(held.body.heldActionId, 'managed', true)).body.code).toBe(
      'held_by_another_browser'
    );
    expect((await owner.confirm(held.body.heldActionId, 'managed')).body).toMatchObject({
      ok: true,
      status: 200,
      result: { onlyProjects: null },
    });
    expect(claudeCode().defaultAccountOnlyProjects ?? null).toBeNull();
  });

  it('holds letting agents move to an account on their own until the owner confirms it', async () => {
    const url = '/api/runtimes/claude-code/accounts/northwind/no-auto-move';
    const flag = () =>
      (claudeCode().accounts as { id: string; noAutoMove?: boolean }[]).find(
        (a) => a.id === 'northwind'
      )?.noAutoMove;
    const held = await owner.call('put', url, 'own-tunnel').send({ noAutoMove: false });
    expect(held.status).toBe(428);
    expect(flag()).toBe(true);
    expect((await owner.confirm(held.body.heldActionId, 'own-tunnel', true)).body.code).toBe(
      'held_by_another_browser'
    );
    expect(flag()).toBe(true);
    expect((await owner.confirm(held.body.heldActionId, 'own-tunnel')).body).toMatchObject({
      ok: true,
      status: 200,
      result: { noAutoMove: false },
    });
    expect(flag()).toBe(false);

    // Keeping them off it again is immediate.
    const kept = await owner.call('put', url, 'own-tunnel').send({ noAutoMove: true });
    expect(kept.status).toBe(200);
    expect(kept.body.heldActionId).toBeUndefined();
    expect(flag()).toBe(true);
  });

  it('holds letting agents pick an account until the owner confirms it (DOR-5033)', async () => {
    const url = '/api/runtimes/claude-code/accounts/northwind/agents-may-pick';
    const flag = () =>
      (claudeCode().accounts as { id: string; agentsMayPick?: boolean }[]).find(
        (a) => a.id === 'northwind'
      )?.agentsMayPick;
    const held = await owner.call('put', url, 'own-tunnel').send({ agentsMayPick: true });
    expect(held.status).toBe(428);
    expect(flag()).toBeUndefined();
    expect((await owner.confirm(held.body.heldActionId, 'own-tunnel', true)).body.code).toBe(
      'held_by_another_browser'
    );
    expect(flag()).toBeUndefined();
    expect((await owner.confirm(held.body.heldActionId, 'own-tunnel')).body).toMatchObject({
      ok: true,
      status: 200,
      result: { agentsMayPick: true },
    });
    expect(flag()).toBe(true);

    // Taking it back is immediate.
    const off = await owner.call('put', url, 'own-tunnel').send({ agentsMayPick: false });
    expect(off.status).toBe(200);
    expect(off.body.heldActionId).toBeUndefined();
    expect(flag()).toBe(false);
  });

  it('keeps a widening from the network refused, with nothing held', async () => {
    const res = await owner
      .call('put', '/api/runtimes/claude-code/accounts/northwind/no-auto-move', 'lan')
      .send({ noAutoMove: false });
    expect(res.status).toBe(403);
    expect(res.body.heldActionId).toBeUndefined();
  });

  it('holds a widening on /invoke too, and the confirm runs it', async () => {
    const held = await owner
      .call('post', INVOKE('set_account_no_auto_move'), 'own-tunnel')
      .send({ id: 'northwind', noAutoMove: false });
    expect(held.status).toBe(428);
    expect((await owner.confirm(held.body.heldActionId, 'own-tunnel')).body).toMatchObject({
      ok: true,
      status: 200,
      result: { noAutoMove: false },
    });
  });

  it('runs a narrowing on /invoke at once', async () => {
    const res = await owner
      .call('post', INVOKE('set_project_accounts'), 'own-tunnel')
      .send({ project, allow: ['northwind'] });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(claudeCode().projectAccounts).toMatchObject({ [project]: { allow: ['northwind'] } });
  });

  // Security S5 on DOR-4355 M3: a change judged as narrowing is judged again where it writes.
  it.each([
    ['rest', 'put', '/api/runtimes/claude-code/project-accounts'],
    ['invoke', 'post', INVOKE('set_project_accounts')],
  ] as const)('refuses a narrowing that became a widening (%s)', async (_door, method, url) => {
    const real = accountRuleWrites(undefined);
    setAccountRuleWrites({
      ...real,
      // The judgment the hold made before the rule moved under it.
      planProjectAccounts: async (folder, allow) => {
        const plan = await real.planProjectAccounts(folder, allow);
        return plan.kind === 'ok' ? { ...plan, widens: false } : plan;
      },
    });
    await owner
      .call('put', '/api/runtimes/claude-code/project-accounts')
      .send({ project, allow: ['northwind'] });
    const res = await owner.call(method, url, 'own-tunnel').send({ project, allow: null });
    expect([res.status, res.body.code, res.body.detail]).toEqual([
      412,
      'precondition_failed',
      'Where this account may work changed. Try again.',
    ]);
    expect(claudeCode().projectAccounts).toMatchObject({ [project]: { allow: ['northwind'] } });
  });

  // The ids ride beside a fixed sentence, which no longer names them (DOR-4978).
  it.each([
    ['rest', 'put', '/api/runtimes/claude-code/project-accounts'],
    ['invoke', 'post', INVOKE('set_project_accounts')],
  ] as const)('names unknown accounts in a field (%s)', async (_door, method, url) => {
    const res = await owner.call(method, url).send({ project, allow: ['northwind', 'ghost'] });
    expect([res.status, res.body.code, res.body.detail, res.body.unknown]).toEqual([
      400,
      'invalid_request',
      'One of those Claude accounts doesn’t exist.',
      ['ghost'],
    ]);
  });

  it.each([
    ['rest', 'put', '/api/runtimes/claude-code/accounts/ghost/only-projects', { projects: null }],
    ['invoke', 'post', INVOKE('set_account_only_projects'), { id: 'ghost', projects: null }],
  ] as const)('names an unknown account in a field (%s)', async (_door, method, url, body) => {
    const res = await owner.call(method, url).send(body);
    expect([res.status, res.body.detail, res.body.accountId]).toEqual([
      404,
      'There is no Claude account with that id.',
      'ghost',
    ]);
  });

  // With login on, an API key is never a person: each moved write refuses it on both doors.
  it.each([
    ['put', '/api/runtimes/claude-code/project-accounts', { allow: null }],
    ['put', '/api/runtimes/claude-code/accounts/default/only-projects', { projects: null }],
    ['put', '/api/runtimes/claude-code/accounts/northwind/no-auto-move', { noAutoMove: false }],
    [
      'put',
      '/api/runtimes/claude-code/accounts/northwind/agents-may-pick',
      { agentsMayPick: true },
    ],
    ['post', INVOKE('set_project_accounts'), { allow: null }],
    ['post', INVOKE('set_account_only_projects'), { id: 'default', projects: null }],
    ['post', INVOKE('set_account_no_auto_move'), { id: 'northwind', noAutoMove: false }],
    ['post', INVOKE('set_account_agents_may_pick'), { id: 'northwind', agentsMayPick: true }],
  ] as const)('refuses an API key and an agent on %s %s', async (method, url, fields) => {
    // The project folder is made in `beforeAll`, after this table is read.
    const body = 'allow' in fields ? { project, ...fields } : fields;
    const userId = readOwnerAccount()!.id;
    const { key } = await owner.auth()!.api.createApiKey({ body: { userId, name: 'made-up key' } });
    const keyed = await owner
      .call(method, url)
      .unset('Cookie')
      .set('Authorization', `Bearer ${key}`)
      .send(body);
    const agent = await owner.call(method, url).set('x-dorkos-agent', 'agent-token-abc').send(body);
    for (const res of [keyed, agent]) {
      expect([res.status, res.body.code]).toEqual([403, 'person_only']);
      expect(res.body.heldActionId).toBeUndefined();
    }
    expect(claudeCode().projectAccounts).toEqual({});
  });

  // Security on 7d52630: a confirmed widening writes the roots its sheet showed, or nothing. A
  // link repointed between the ask and the confirm moves the folder's root; the write refuses.
  it.each([
    ['project-accounts', '/api/runtimes/claude-code/project-accounts'],
    ['only-projects', '/api/runtimes/claude-code/accounts/default/only-projects'],
  ] as const)('refuses a %s widening whose root moved before the confirm', async (rule, url) => {
    const elsewhere = path.join(tmp, `elsewhere-${rule}`);
    await fs.mkdir(elsewhere);
    execFileSync('git', ['init', '-q', elsewhere]);
    const link = path.join(tmp, `link-${rule}`);
    await fs.symlink(project, link);
    const narrow =
      rule === 'project-accounts' ? { project, allow: ['northwind'] } : { projects: [elsewhere] };
    expect((await owner.call('put', url).send(narrow)).status).toBe(200);
    const before = JSON.stringify(claudeCode());

    const widen =
      rule === 'project-accounts' ? { project: link, allow: null } : { projects: [link] };
    const held = await owner.call('put', url, 'own-tunnel').send(widen);
    expect(held.status).toBe(428);
    await fs.rm(link);
    await fs.symlink(elsewhere, link);
    expect((await owner.confirm(held.body.heldActionId, 'own-tunnel')).body).toMatchObject({
      status: 412,
      result: {
        code: 'precondition_failed',
        detail: 'Where this account may work changed. Try again.',
      },
    });
    expect(JSON.stringify(claudeCode())).toBe(before);
  });

  // Security on 7d52630: with login off and an owner present, a real API key is a program, never
  // the person, so it changes no account rule on either door.
  it.each([
    ['put', '/api/runtimes/claude-code/project-accounts', { allow: ['northwind'] }],
    ['put', '/api/runtimes/claude-code/accounts/default/only-projects', { projects: null }],
    ['put', '/api/runtimes/claude-code/accounts/northwind/no-auto-move', { noAutoMove: true }],
    [
      'put',
      '/api/runtimes/claude-code/accounts/northwind/agents-may-pick',
      { agentsMayPick: false },
    ],
    ['post', INVOKE('set_project_accounts'), { allow: ['northwind'] }],
    ['post', INVOKE('set_account_only_projects'), { id: 'default', projects: null }],
    ['post', INVOKE('set_account_no_auto_move'), { id: 'northwind', noAutoMove: true }],
    ['post', INVOKE('set_account_agents_may_pick'), { id: 'northwind', agentsMayPick: false }],
  ] as const)('with login off, refuses an API key on %s %s', async (method, url, fields) => {
    const body = 'allow' in fields ? { project, ...fields } : fields;
    const userId = readOwnerAccount()!.id;
    const { key } = await owner.auth()!.api.createApiKey({ body: { userId, name: 'made-up key' } });
    const before = JSON.stringify(claudeCode());
    configManager.set('auth', { enabled: false });
    try {
      const res = await owner
        .call(method, url)
        .unset('Cookie')
        .set('Authorization', `Bearer ${key}`)
        .send(body);
      expect([res.status, res.body.code]).toEqual([403, 'person_only']);
    } finally {
      configManager.set('auth', { enabled: true });
    }
    expect(JSON.stringify(claudeCode())).toBe(before);
  });
});

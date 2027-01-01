/**
 * Saving a choice on a connected-app row: who may, what an agent's own file may do, what one page
 * shows, and what goes when the account is disconnected.
 */
import { describe, expect, it } from 'vitest';
import type { AppRows, PermissionState } from '@dorkos/shared/permissions';
import {
  agentPatchRaises,
  defaultsPatchRaises,
  presetRaises,
} from '../../../auth/sessions/network-raise-guard.js';
import { createPermissionWorld, type FixtureAgent } from '../../__tests__/permission-fixtures.js';
import { listPermissionHistory, personWriter } from '../../permission-history.js';
import type { PermissionWriter } from '../../permission-history.js';
import type { AppRowSources } from '../app-row-entries.js';

type AppAccount = ReturnType<AppRowSources['accounts']>[number];

const PERSON = personWriter('local-trust');
const AGENT: PermissionWriter = { attribution: 'agent', actorType: 'agent', actorLabel: 'Ana' };
const surface = 'agent-page' as const;

const NOTES: AppAccount = { connectionId: 'notes1', app: 'Notes', account: 'Home', paid: false };
const VIDEO: AppAccount = { connectionId: 'video1', app: 'Video', account: 'Video', paid: true };

/** Ana was made by the owner; Bo was not. */
function world(
  options: {
    everyone?: Record<string, PermissionState>;
    ana?: Record<string, PermissionState>;
    preset?: 'careful' | 'trusted';
  } = {}
) {
  const accounts = [NOTES, VIDEO];
  const agents: FixtureAgent[] = [
    { id: 'ana', name: 'ana', projectPath: '/a/ana', permissions: { actions: options.ana ?? {} } },
    { id: 'bo', name: 'bo', projectPath: '/a/bo' },
  ];
  const w = createPermissionWorld({
    preset: options.preset ?? 'trusted',
    trustStop: 'autonomy',
    defaults: { areas: {}, actions: options.everyone ?? {} },
    agents,
    apps: {
      accounts: () => accounts,
      networkOpen: () => false,
      ownerMade: (id) => id === 'ana',
    },
  });
  return { ...w, accounts };
}

/** One row of a page, by its entry. */
function rowOf(apps: AppRows | undefined, id: string) {
  const row = [...apps!.every, ...apps!.accounts.flatMap((a) => a.rows)].find((r) => r.id === id);
  if (!row) throw new Error(`no row ${id}`);
  return row;
}

describe('who may change an app row', () => {
  it('a person may set any state, and the history names the app and the account', async () => {
    const w = world();
    const actions = { 'app_notes1.change': 'allowed', 'app_every.delete': 'blocked' } as const;
    await w.service.setDefaults({ actions, surface: 'settings' }, PERSON);
    expect(w.config.defaults.actions).toEqual(actions);
    const [line] = (await listPermissionHistory(w.activity, { limit: 1 })).entries;
    expect(JSON.stringify(line)).toContain('Notes (Home): Add and change');
  });

  it('an agent may only choose Blocked', async () => {
    const w = world({ ana: { 'app_notes1.send': 'blocked' } });
    for (const state of ['allowed', 'ask', null] as const) {
      await expect(
        w.service.setAgent('ana', { actions: { 'app_notes1.send': state }, surface }, AGENT)
      ).rejects.toMatchObject({ code: 'ALWAYS_ASKS' });
    }
    await expect(
      w.service.setDefaults({ actions: { 'app_every.skip_wait': 'allowed' }, surface }, AGENT)
    ).rejects.toMatchObject({ code: 'ALWAYS_ASKS' });
    await w.service.setAgent('ana', { actions: { 'app_every.read': 'blocked' }, surface }, AGENT);
    expect(w.agents.get('ana')?.permissions?.actions).toMatchObject({
      'app_every.read': 'blocked',
    });
  });

  it('refuses a row for an account that is not connected', async () => {
    await expect(
      world().service.setDefaults({ actions: { 'app_gone1.read': 'ask' }, surface }, PERSON)
    ).rejects.toMatchObject({ code: 'UNKNOWN_ACTION' });
  });

  it('an agent that arrives keeps only a Blocked from its folder', async () => {
    const w = world({
      everyone: { 'app_every.send': 'blocked' },
      ana: {
        'app_notes1.send': 'ask',
        'app_notes1.read': 'allowed',
        'app_notes1.change': 'blocked',
      },
    });
    await w.service.screenArrivedAgent('ana');
    expect(w.agents.get('ana')?.permissions?.actions).toEqual({ 'app_notes1.change': 'blocked' });
  });
});

describe('what a page shows', () => {
  it('shows today’s answer with nothing saved, and a spend row only where an app costs money', async () => {
    const { apps } = await world().service.getOverview();
    expect(rowOf(apps, 'app_notes1.change')).toMatchObject({
      own: null,
      shows: 'allowed',
      level: 'below-full-asks',
      from: 'preset',
    });
    expect(apps!.accounts.map((a) => a.rows.length)).toEqual([4, 5]);
    expect(apps!.waits).toBe(true);
    const careful = await world({ preset: 'careful' }).service.getOverview();
    expect(rowOf(careful.apps, 'app_notes1.delete').shows).toBe('ask');
  });

  it('says where each answer comes from, and which agents differ', async () => {
    const w = world({
      everyone: { 'app_notes1.send': 'blocked', 'app_every.read': 'ask' },
      ana: { 'app_every.send': 'allowed' },
    });
    const everyone = (await w.service.getOverview()).apps;
    expect(rowOf(everyone, 'app_notes1.send')).toMatchObject({
      shows: 'blocked',
      from: 'everyone',
      differs: [{ agentId: 'ana', agentName: 'ana', state: 'allowed', entryId: 'app_every.send' }],
    });
    expect(rowOf(everyone, 'app_notes1.read')).toMatchObject({ from: 'everyone-every-app' });
    const ana = (await w.service.getAgent('ana')).apps;
    expect(rowOf(ana, 'app_notes1.send')).toMatchObject({
      own: null,
      shows: 'allowed',
      from: 'agent-every-app',
      everyone: 'blocked',
    });
  });

  it('does not show everyone’s Allowed for an agent the owner did not make', async () => {
    const w = world({ everyone: { 'app_notes1.delete': 'allowed' }, preset: 'careful' });
    const shown = async (id: string) =>
      rowOf((await w.service.getAgent(id)).apps, 'app_notes1.delete').shows;
    expect(await shown('ana')).toBe('allowed');
    expect(await shown('bo')).toBe('ask');
  });
});

describe('a disconnected account', () => {
  it('takes its choices with it, for everyone and each agent, and Undo cannot bring them back', async () => {
    const w = world({
      everyone: { 'app_notes1.send': 'blocked', 'app_every.read': 'ask' },
      ana: { 'app_notes1.read': 'allowed', 'app_video1.read': 'blocked' },
    });
    w.accounts.splice(0, 1);
    expect(await w.service.forgetAppAccount('notes1')).toHaveLength(2);
    expect(w.config.defaults.actions).toEqual({ 'app_every.read': 'ask' });
    expect(w.agents.get('ana')?.permissions?.actions).toEqual({ 'app_video1.read': 'blocked' });
    const undone = await w.service.undo(w.events[0]!.id, {}, PERSON);
    expect(undone.skipped.map((s) => s.reason)).toEqual(['gone', 'gone']);
    expect(w.config.defaults.actions).toEqual({ 'app_every.read': 'ask' });
  });
});

describe('the wait before high-risk actions', () => {
  it('is turned off by a person, and comes back with a new preset', async () => {
    const w = world();
    const off = { actions: { 'app_every.skip_wait': 'allowed' as const }, surface };
    await w.service.setDefaults(off, PERSON);
    expect((await w.service.getOverview()).apps!.waits).toBe(false);
    await w.service.setPreset({ preset: 'careful', surface }, PERSON);
    expect((await w.service.getOverview()).apps!.waits).toBe(true);
  });
});

describe('an Undo by an agent', () => {
  it('leaves a row a person tightened as it is', async () => {
    const w = world({ everyone: { 'app_notes1.send': 'ask' } });
    const actions = { 'app_notes1.send': 'blocked' as const };
    await w.service.setDefaults({ actions, surface: 'settings' }, PERSON);
    const undone = await w.service.undo(w.events[0]!.id, {}, AGENT);
    expect(undone.skipped).toMatchObject([{ reason: 'floor' }]);
    expect(w.config.defaults.actions).toEqual(actions);
  });
});

describe('a change from the network', () => {
  it('may Block a row, and may not loosen one', async () => {
    const w = world({ everyone: { 'app_every.send': 'blocked' } });
    const now = await w.service.getOverview();
    const raises = (id: string, state: PermissionState | null) =>
      defaultsPatchRaises({ actions: { [id]: state } }, now);
    expect(raises('app_notes1.read', 'blocked')).toBe(false);
    expect(raises('app_notes1.read', 'ask')).toBe(false);
    expect(raises('app_notes1.read', 'allowed')).toBe(true);
    expect(raises('app_notes1.read', null)).toBe(true);
    // Every app's Send is Blocked, and an account's own Ask would come first.
    expect(raises('app_notes1.send', 'ask')).toBe(true);
    expect(raises('app_every.skip_wait', 'allowed')).toBe(true);
    const bo = await w.service.getAgent('bo');
    expect(agentPatchRaises({ actions: { 'app_every.send': 'ask' } }, bo)).toBe(true);
    expect(agentPatchRaises({ actions: { 'app_every.read': 'ask' } }, bo)).toBe(false);
  });

  it('may move to Careful past an Allowed row, and not past an Ask', async () => {
    const moves = async (state: PermissionState) =>
      presetRaises(
        'careful',
        undefined,
        await world({ everyone: { 'app_notes1.send': state } }).service.getOverview()
      );
    expect(await moves('allowed')).toBe(false);
    expect(await moves('ask')).toBe(true);
  });
});

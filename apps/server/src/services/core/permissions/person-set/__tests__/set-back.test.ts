/**
 * What an Undo saves when it finds a setting already back (DOR-3107): the
 * agent's own file may be all that put it back, so a value stricter than what
 * was chosen last is kept, and a looser one is not.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  resolvePermission,
  type AgentPermissions,
  type PermissionState,
} from '@dorkos/shared/permissions';
import { PersonSetPermissions } from '../../person-set-permissions.js';
import { personWriter } from '../../permission-history.js';
import { createPermissionWorld } from '../../__tests__/permission-fixtures.js';
import { applyPersonSetWrite, chose, type ChosenKey } from '../person-set-write.js';

const PERSON = personWriter('local-trust');
const surface = 'agent-page' as const;

/** Two actions of one area: one with choices of its own, one that follows the area. */
const MERGE_AND_CREATE = [
  { id: 'rooms.merge', title: 'Merge into main', tier: 'destructive', area: 'rooms' },
  { id: 'rooms.create', title: 'Open a room', tier: 'act', area: 'rooms' },
] as const;

/** Every way to fill four places from the values. */
function mixes<T>(values: readonly T[]): [T, T, T, T][] {
  return values.flatMap((a) =>
    values.flatMap((b) => values.flatMap((c) => values.map((d): [T, T, T, T] => [a, b, c, d])))
  );
}

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

/** One agent whose file holds `file`, over a real and empty person-set record. */
function agentWorld(
  file: AgentPermissions | undefined,
  options: Parameters<typeof createPermissionWorld>[0] = {}
) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'set-back-'));
  dirs.push(dir);
  let record!: PersonSetPermissions;
  const world = createPermissionWorld({
    preset: 'trusted',
    agents: [{ id: 'a', name: 'ana', projectPath: '/a/a', permissions: file }],
    ...options,
    personSet: (defaults) => {
      record = new PersonSetPermissions({
        file: path.join(dir, 'person-set.json'),
        logger: { warn: () => {} },
        defaults,
      });
      record.seed(new Map());
      return record;
    },
  });
  const overrides = async () => (await world.service.getAgent('a')).overrides;
  return { ...world, record, overrides, agent: world.agents.get('a')! };
}

describe('an Undo that finds the setting already back', () => {
  it.each([
    ['an area', { areas: { rooms: 'ask' } }, { areas: { rooms: 'allowed' } }],
    ['an action', { actions: { 'rooms.merge': 'ask' } }, { actions: { 'rooms.merge': 'allowed' } }],
    ['Files & commands', { filesAndCommands: 'act' }, { filesAndCommands: 'autonomy' }],
  ] as const)('is set back by an Undo of %s the agent’s file hid', async (_, first, looser) => {
    const w = agentWorld(undefined);
    await w.service.setAgent('a', { ...first, surface }, PERSON);
    await w.service.setAgent('a', { ...looser, surface }, PERSON);
    w.agent.permissions = first;
    expect((await w.service.undo(w.events[1]!.id, {}, PERSON)).changes).toEqual([]);
    w.agent.permissions = looser;
    expect(await w.overrides()).toEqual(first);
  });

  it('follows the default again after an Undo, though the agent’s file hid what was chosen', async () => {
    const w = agentWorld(undefined, { defaults: { areas: { rooms: 'ask' }, actions: {} } });
    const allowed = { areas: { rooms: 'allowed' as const } };
    await w.service.setAgent('a', { ...allowed, surface }, PERSON);
    delete w.agent.permissions;
    expect((await w.service.undo(w.events[0]!.id, {}, PERSON)).changes).toEqual([]);
    expect(w.record.get('a')).toBeUndefined();
  });

  it('is nothing when an Undo finds the agent’s file already back at Full autonomy', async () => {
    const w = agentWorld({ filesAndCommands: 'autonomy' }, { trustStop: 'autonomy' });
    await w.service.setAgent('a', { filesAndCommands: 'ask', surface }, PERSON);
    w.record.apply('a', chose({ filesAndCommands: null }));
    w.agent.permissions = { filesAndCommands: 'autonomy' };
    const undone = await w.service.undo(w.events[0]!.id, {}, PERSON);
    expect(undone.changes).toEqual([]);
    expect(w.record.get('a')).toBeUndefined();
  });

  it('keeps Act, though nothing is chosen any more', async () => {
    const act = { filesAndCommands: 'act' as const };
    const w = agentWorld(undefined, { trustStop: 'autonomy' });
    await w.service.setAgent('a', { ...act, surface }, PERSON);
    await w.service.setAgent('a', { filesAndCommands: null, surface }, PERSON);
    w.agent.permissions = act;
    expect((await w.service.undo(w.events[1]!.id, {}, PERSON)).changes).toEqual([]);
    delete w.agent.permissions;
    expect(await w.overrides()).toEqual(act);
  });

  it('follows a stricter default again, and drops the Ask that was chosen', async () => {
    const w = agentWorld(undefined, { defaults: { areas: { rooms: 'blocked' }, actions: {} } });
    await w.service.setAgent('a', { areas: { rooms: 'ask' }, surface }, PERSON);
    delete w.agent.permissions;
    expect((await w.service.undo(w.events[0]!.id, {}, PERSON)).changes).toEqual([]);
    expect(w.record.get('a')).toBeUndefined();
  });

  const states = ['allowed', 'ask', 'blocked'] as const;
  const choices = [undefined, ...states];
  const area: ChosenKey['key'] = { kind: 'area', area: 'rooms' };
  const action: ChosenKey['key'] = { kind: 'action', action: 'rooms.merge', area: 'rooms' };
  const settings = (
    areaState?: PermissionState,
    actionState?: PermissionState
  ): AgentPermissions => ({
    ...(areaState && { areas: { rooms: areaState } }),
    ...(actionState && { actions: { 'rooms.merge': actionState } }),
  });

  it('leaves no action looser, for every mix of defaults, choices and keys', () => {
    const rank = { allowed: 0, ask: 1, blocked: 2 };
    const looser: string[] = [];
    let saved = 0;
    for (const [everyArea, everyAction, heldArea, heldAction] of mixes(choices)) {
      const defaults = settings(everyArea, everyAction);
      const at = {
        config: {
          preset: 'trusted' as const,
          defaults: { areas: defaults.areas ?? {}, actions: defaults.actions ?? {} },
        },
        actions: new Map(MERGE_AND_CREATE.map((info) => [info.id, info])),
        globalStop: 'act' as const,
      };
      const held = settings(heldArea, heldAction);
      const answers = (agent: AgentPermissions | undefined) =>
        MERGE_AND_CREATE.flatMap(({ id, tier }) =>
          [false, true].map(
            (strangerTurn) =>
              rank[
                resolvePermission({
                  area: 'rooms',
                  actionId: id,
                  tier,
                  config: at.config,
                  agent,
                  strangerTurn,
                }).state
              ]
          )
        );
      for (const after of [null, ...states]) {
        for (const keys of [
          [{ key: area, after }],
          [{ key: action, after }],
          [
            { key: action, after: null },
            { key: area, after },
          ],
        ]) {
          const next = applyPersonSetWrite(held, { kind: 'set-back', keys }, () => at);
          const before = answers(held);
          if (JSON.stringify(next ?? {}) !== JSON.stringify(held)) saved += 1;
          if (answers(next).some((now, i) => now < before[i]!)) {
            looser.push(JSON.stringify({ defaults, held, keys, next }));
          }
        }
      }
    }
    expect(looser).toEqual([]);
    expect(saved).toBeGreaterThan(0);
  });

  it('clears an area and an action together where neither is safe to clear alone', () => {
    const at = {
      config: {
        preset: 'trusted' as const,
        defaults: { areas: { rooms: 'blocked' as const }, actions: {} },
      },
      actions: new Map(MERGE_AND_CREATE.map((info) => [info.id, info])),
      globalStop: 'act' as const,
    };
    const keys = [
      { key: action, after: null },
      { key: area, after: null },
    ];
    const held = settings('allowed', 'ask');
    expect(applyPersonSetWrite(held, { kind: 'set-back', keys }, () => at)).toBeUndefined();
  });
});

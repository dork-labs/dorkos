/**
 * A newly arrived agent's own settings file never widens what it may do
 * (spec `agent-permissions`, fix round for D1). Whatever path registered the
 * folder, the settings it carried are kept only where they are at least as
 * strict as the defaults; the rest is dropped from the file, with one history
 * line saying so. An agent DorkOS has already seen is left alone.
 */
import { describe, it, expect, vi } from 'vitest';
import type { PermissionChangedMetadata } from '@dorkos/shared/permissions';

import { ARRIVAL_NOTE, ARRIVAL_WRITE_FAILED_NOTE } from '../permission-service.js';
import { isAlwaysOffered } from '../../approvals/index.js';
import {
  agentRequestWriter,
  agentWriter,
  listPermissionHistory,
  personWriter,
  recordPermissionChange,
} from '../permission-history.js';
import { narrowingReader } from '../index.js';
import { isArrivalScreenLine } from '../permission-values.js';
import { createPermissionWorld, type FixtureAgent } from './permission-fixtures.js';

const WIDE: FixtureAgent = {
  id: 'agent-new',
  name: 'newcomer',
  projectPath: '/agents/newcomer',
  permissions: {
    areas: { rooms: 'allowed', tasks: 'blocked' },
    actions: { 'rooms.merge': 'allowed' },
    filesAndCommands: 'autonomy',
  },
};

describe('screening an arriving agent', () => {
  it('keeps only what is strictly stricter than the defaults, and records one line', async () => {
    const world = createPermissionWorld({ preset: 'careful', trustStop: 'ask', agents: [WIDE] });

    const { changes, written } = await world.service.screenArrivedAgent('agent-new');

    expect(written).toBe(true);
    // Careful asks for Tasks, so Blocked is stricter and stays.
    expect(world.agents.get('agent-new')?.permissions).toEqual({ areas: { tasks: 'blocked' } });
    expect(changes.map((c) => c.key)).toEqual([
      { kind: 'area', area: 'rooms' },
      { kind: 'action', action: 'rooms.merge', area: 'rooms' },
      { kind: 'files' },
    ]);
    expect(world.events).toHaveLength(1);
    const meta = world.events[0]!.metadata as unknown as PermissionChangedMetadata & {
      note?: string;
    };
    expect(meta.note).toBe(ARRIVAL_NOTE);
    expect(world.events[0]!.actorLabel).toBe('DorkOS');
  });

  it('drops a setting equal to the default, so the agent inherits it', async () => {
    const world = createPermissionWorld({
      preset: 'careful',
      trustStop: 'ask',
      agents: [{ ...WIDE, permissions: { areas: { rooms: 'ask' }, filesAndCommands: 'ask' } }],
    });
    const { changes } = await world.service.screenArrivedAgent('agent-new');
    expect(changes.map((c) => c.key.kind)).toEqual(['area', 'files']);
    expect(world.agents.get('agent-new')?.permissions).toBeUndefined();
  });

  it('keeps only Ask first for Files & commands when nobody set a stop for everyone', async () => {
    const world = createPermissionWorld({
      preset: 'full',
      trustStop: null,
      agents: [{ ...WIDE, permissions: { filesAndCommands: 'act' } }],
    });
    await world.service.screenArrivedAgent('agent-new');
    expect(world.agents.get('agent-new')?.permissions).toBeUndefined();
  });

  it('says so, and reports the write as not done, when the file cannot be written', async () => {
    const world = createPermissionWorld({
      preset: 'careful',
      trustStop: 'ask',
      agents: [WIDE],
      writeFails: true,
    });
    await expect(world.service.screenArrivedAgent('agent-new')).rejects.toThrow(/EACCES/);
    expect(world.events).toHaveLength(1);
    expect(world.events[0]!.metadata).toMatchObject({
      note: ARRIVAL_WRITE_FAILED_NOTE,
      origin: 'arrival-screen',
    });
  });
});

describe('an action that asks by default', () => {
  const EXECUTION = 'operator.update_agent_execution';
  const executionOf = async (world: ReturnType<typeof createPermissionWorld>) =>
    (await world.service.getAgent('agent-new')).areas
      .find((a) => a.id === 'agents')!
      .actions.find((a) => a.id === EXECUTION)!;

  it('takes Allowed from a person, for everyone or for one agent, and records it', async () => {
    const world = createPermissionWorld({ agents: [WIDE] });
    const person = personWriter('local-trust');
    const patch = { actions: { [EXECUTION]: 'allowed' as const } };

    await world.service.setDefaults({ ...patch, surface: 'settings' }, person);
    await world.service.setAgent('agent-new', { ...patch, surface: 'agent-page' }, person);

    expect((await executionOf(world)).resolved).toMatchObject({ state: 'allowed' });
    expect(world.events).toHaveLength(2);
  });

  it('refuses Allowed from an agent, even one a person said yes to', async () => {
    const world = createPermissionWorld({ agents: [WIDE] });
    const patch = {
      actions: { [EXECUTION]: 'allowed' as const },
      surface: 'agent-request' as const,
    };
    for (const writer of [
      agentWriter({ name: 'Helper' }),
      agentRequestWriter({ name: 'Helper' }),
    ]) {
      await expect(world.service.setDefaults(patch, writer)).rejects.toMatchObject({
        code: 'ALWAYS_ASKS',
      });
      await expect(world.service.setAgent('agent-new', patch, writer)).rejects.toMatchObject({
        code: 'ALWAYS_ASKS',
      });
    }
    expect(world.events).toEqual([]);
  });

  it('keeps an arriving agent’s own Ask when everyone is Allowed', async () => {
    const action = 'operator.update_agent_execution';
    const world = createPermissionWorld({
      preset: 'trusted',
      defaults: { areas: {}, actions: { [action]: 'allowed' } },
      agents: [{ ...WIDE, permissions: { actions: { [action]: 'ask' } } }],
    });
    await world.service.screenArrivedAgent('agent-new');
    expect(world.agents.get('agent-new')?.permissions?.actions?.[action]).toBe('ask');
  });

  it('still asks when only its area or the preset is Allowed', async () => {
    const world = createPermissionWorld({
      preset: 'full',
      agents: [{ ...WIDE, permissions: { areas: { agents: 'allowed' } } }],
    });
    expect(await executionOf(world)).toMatchObject({
      alwaysAsks: true,
      resolved: { state: 'ask', source: 'always-asks' },
    });
  });
});

describe('which cards offer Always allow', () => {
  const card = {
    requestedByPath: '/agents/newcomer',
    area: 'agents',
    authorityBindingDigest: null,
    capabilityId: 'operator.update_agent_execution',
    tier: 'destructive',
  };
  it('offers it on an ordinary card', () => {
    expect(isAlwaysOffered({ ...card, detail: null })).toBe(true);
  });
  it('never on a card that shows what would change', () => {
    expect(isAlwaysOffered({ ...card, detail: 'Model: a → b' })).toBe(false);
  });
});

describe('the arrival line in the history', () => {
  it('has no Undo: it can never put back what a folder brought without a person', async () => {
    const world = createPermissionWorld({ preset: 'careful', trustStop: 'ask', agents: [WIDE] });
    await world.service.screenArrivedAgent('agent-new');
    const line = world.events[0]!;

    // Marked by what made it, not by its wording.
    expect(line.metadata).toMatchObject({ origin: 'arrival-screen' });
    const history = await listPermissionHistory(world.activity, { limit: 10 });
    expect(history.entries[0]).toMatchObject({ id: line.id, undoable: false });
    await expect(
      world.service.undo(line.id, { force: true }, personWriter('local-trust'))
    ).rejects.toMatchObject({
      code: 'NOT_UNDOABLE',
      status: 409,
    });
    expect(world.agents.get('agent-new')?.permissions).toEqual({ areas: { tasks: 'blocked' } });
  });
});

describe('narrowingReader', () => {
  it('gives a folder that is not a registered agent no settings of its own', async () => {
    const read = vi.fn(async () => ({ areas: { rooms: 'allowed' as const } }));
    const reader = narrowingReader(read, {
      arrivals: { isPending: () => false } as never,
      personSet: { get: () => undefined },
      agentAt: () => undefined,
      context: () => {
        throw new Error('not needed');
      },
    });
    await expect(reader('/somewhere/unregistered')).resolves.toBeUndefined();
    expect(read).not.toHaveBeenCalled();
  });
});

describe('isArrivalScreenLine', () => {
  it('reads the marker first', () => {
    expect(isArrivalScreenLine({ origin: 'arrival-screen' })).toBe(true);
    expect(isArrivalScreenLine({})).toBe(false);
  });

  it('knows a line written before the marker by its frozen wording', () => {
    const before =
      "Permissions in this folder's settings file that were not stricter than everyone's " +
      'defaults were not applied. Set them in DorkOS.';
    const failed =
      "DorkOS couldn't apply this folder's settings file, so this agent follows everyone's " +
      'defaults except where its file is stricter. Set its permissions in DorkOS.';
    expect(isArrivalScreenLine({ note: before })).toBe(true);
    expect(isArrivalScreenLine({ note: failed })).toBe(true);
    expect(isArrivalScreenLine({ note: 'Some other note.' })).toBe(false);
  });

  it('treats a line with any other origin as an ordinary change, whatever its note', () => {
    expect(isArrivalScreenLine({ origin: 'somewhere-else', note: ARRIVAL_NOTE } as never)).toBe(
      false
    );
  });

  it('gives a pre-marker arrival line in the history no Undo', async () => {
    const world = createPermissionWorld({ agents: [WIDE] });
    await recordPermissionChange(world.activity, {
      changes: [
        {
          target: {
            kind: 'agent',
            agentId: 'agent-new',
            agentPath: '/agents/newcomer',
            agentName: 'newcomer',
          },
          key: { kind: 'area', area: 'rooms' },
          before: 'allowed',
          after: null,
        },
      ],
      surface: 'file-edit',
      writer: { attribution: 'outside', actorType: 'system', actorLabel: 'DorkOS' },
      note: ARRIVAL_NOTE,
    });
    const [line] = (await listPermissionHistory(world.activity, { limit: 5 })).entries;
    expect(line).toMatchObject({ undoable: false });
    await expect(
      world.service.undo(line!.id, { force: true }, personWriter('local-trust'))
    ).rejects.toMatchObject({ code: 'NOT_UNDOABLE' });
  });
});

/**
 * The resolution rule every permission surface shares. These tests run the real
 * resolver against real preset tables: a mocked resolver would only restate the
 * rule under test.
 */
import { describe, it, expect } from 'vitest';
import {
  resolvePermission,
  resolveFilesAndCommands,
  type ResolvePermissionInput,
} from '../resolve-permission.js';
import type { AgentPermissions, PermissionOverrides } from '../permission-schemas.js';

const EMPTY: PermissionOverrides = { areas: {}, actions: {} };

function input(overrides: Partial<ResolvePermissionInput> = {}): ResolvePermissionInput {
  return {
    area: 'rooms',
    actionId: 'rooms.create',
    tier: 'act',
    config: { preset: 'balanced', defaults: EMPTY },
    ...overrides,
  };
}

describe('resolvePermission precedence', () => {
  // Each layer set to a different state, so the winning layer is visible in the
  // answer. Removing the top layer each time proves the next one beats all below.
  const agent: AgentPermissions = {
    actions: { 'rooms.create': 'blocked' },
    areas: { rooms: 'ask' },
  };
  const defaults: PermissionOverrides = {
    actions: { 'rooms.create': 'allowed' },
    areas: { rooms: 'blocked' },
  };
  // Careful puts rooms at `ask`, distinct from the default-area `blocked` above.
  const config = { preset: 'careful' as const, defaults };

  it('agent action beats every layer below it', () => {
    expect(resolvePermission(input({ agent, config }))).toMatchObject({
      state: 'blocked',
      source: 'agent-action',
      layer: 'agent',
    });
  });

  it('agent area beats the default layer', () => {
    const r = resolvePermission(input({ agent: { areas: agent.areas }, config }));
    expect(r).toMatchObject({ state: 'ask', source: 'agent-area', layer: 'agent' });
  });

  it('default action beats default area and preset', () => {
    const r = resolvePermission(input({ config }));
    expect(r).toMatchObject({ state: 'allowed', source: 'default-action', layer: 'default' });
  });

  it('default area beats the preset', () => {
    const r = resolvePermission(
      input({ config: { ...config, defaults: { areas: defaults.areas, actions: {} } } })
    );
    expect(r).toMatchObject({ state: 'blocked', source: 'default-area', layer: 'default' });
  });

  it('falls back to the preset table', () => {
    const r = resolvePermission(input({ config: { preset: 'careful', defaults: EMPTY } }));
    expect(r).toMatchObject({ state: 'ask', source: 'preset', layer: 'default' });
  });

  it('marks an action-level answer, and only that, as action-level', () => {
    expect(resolvePermission(input({ config })).actionLevel).toBe(true);
    expect(resolvePermission(input({ agent, config })).actionLevel).toBe(true);
    const area = { ...config, defaults: { areas: defaults.areas, actions: {} } };
    expect(resolvePermission(input({ config: area })).actionLevel).toBeUndefined();
    const preset = { preset: 'careful' as const, defaults: EMPTY };
    expect(resolvePermission(input({ config: preset })).actionLevel).toBeUndefined();
  });

  it('inside the agent layer, the action beats the area', () => {
    const r = resolvePermission(
      input({ agent: { areas: { rooms: 'blocked' }, actions: { 'rooms.create': 'allowed' } } })
    );
    expect(r).toMatchObject({ state: 'allowed', source: 'agent-action' });
  });

  it('an unidentified caller (no agent) skips the agent layers', () => {
    const r = resolvePermission(input({ agent: undefined, config }));
    expect(r.source).toBe('default-action');
  });
});

describe('standing-grant rule (DOR-3703)', () => {
  // Arming a scheduled task, or setting how much it may do, is a standing grant:
  // only a setting for the action itself allows it, whatever the area says.
  const grant = (extra: Partial<ResolvePermissionInput>) =>
    resolvePermission(
      input({ area: 'tasks', actionId: 'tasks.approve', consent: 'standing-grant', ...extra })
    );

  it('turns an area-level Allowed into Ask at any tier, on every layer', () => {
    for (const tier of ['act', 'destructive'] as const) {
      for (const r of [
        grant({ tier, config: { preset: 'trusted', defaults: EMPTY } }),
        grant({ tier, config: { preset: 'full', defaults: EMPTY } }),
        grant({
          tier,
          config: { preset: null, defaults: { areas: { tasks: 'allowed' }, actions: {} } },
        }),
        grant({ tier, agent: { areas: { tasks: 'allowed' } } }),
      ]) {
        expect(r).toMatchObject({ state: 'ask', destructiveAsk: true });
      }
    }
  });

  it('keeps an Allowed set on the action itself, and a Blocked anywhere', () => {
    expect(grant({ agent: { actions: { 'tasks.approve': 'allowed' } } })).toMatchObject({
      state: 'allowed',
      source: 'agent-action',
    });
    expect(
      grant({
        config: {
          preset: 'trusted',
          defaults: { areas: {}, actions: { 'tasks.approve': 'allowed' } },
        },
      })
    ).toMatchObject({ state: 'allowed', source: 'default-action' });
    expect(grant({ agent: { areas: { tasks: 'blocked' } } }).state).toBe('blocked');
  });
});

describe('third-party-code rule', () => {
  // Agents are trusted by default (ADR 261006-225605): an area-level Allowed runs
  // a destructive action, recorded. Only an action that puts someone else's code
  // where DorkOS will run it still asks, unless a person named that action.
  const areaLevelAllowed = (extra: Partial<ResolvePermissionInput>) => [
    resolvePermission(
      input({ tier: 'destructive', config: { preset: 'trusted', defaults: EMPTY }, ...extra })
    ),
    resolvePermission(
      input({
        tier: 'destructive',
        config: { preset: null, defaults: { areas: { rooms: 'allowed' }, actions: {} } },
        ...extra,
      })
    ),
    resolvePermission(
      input({ tier: 'destructive', agent: { areas: { rooms: 'allowed' } }, ...extra })
    ),
  ];

  it('runs a destructive action on an area-level Allowed', () => {
    for (const r of areaLevelAllowed({})) {
      expect(r.state).toBe('allowed');
      expect(r.destructiveAsk).toBeUndefined();
    }
  });

  it("turns an area-level Allowed into Ask when the action runs someone else's code", () => {
    for (const r of areaLevelAllowed({ consent: 'third-party-code' })) {
      expect(r.state).toBe('ask');
      expect(r.destructiveAsk).toBe(true);
    }
  });

  it('keeps an action-level Allowed on third-party code (agent or default)', () => {
    const agentLevel = resolvePermission(
      input({
        tier: 'destructive',
        consent: 'third-party-code',
        agent: { actions: { 'rooms.create': 'allowed' } },
      })
    );
    const defaultLevel = resolvePermission(
      input({
        tier: 'destructive',
        consent: 'third-party-code',
        config: {
          preset: 'careful',
          defaults: { areas: {}, actions: { 'rooms.create': 'allowed' } },
        },
      })
    );
    expect(agentLevel).toMatchObject({ state: 'allowed', source: 'agent-action' });
    expect(agentLevel.destructiveAsk).toBeUndefined();
    expect(defaultLevel).toMatchObject({ state: 'allowed', source: 'default-action' });
  });

  it('leaves act and observe actions alone, consent or not', () => {
    for (const tier of ['act', 'observe'] as const) {
      const r = resolvePermission(
        input({ tier, consent: 'third-party-code', config: { preset: 'full', defaults: EMPTY } })
      );
      expect(r.state).toBe('allowed');
      expect(r.destructiveAsk).toBeUndefined();
    }
  });
});

describe('floor clamp', () => {
  // A floor area is never Allowed, whichever layer tried.
  const base = { area: 'reach' as const, actionId: 'tunnel.enable' };
  it.each([
    ['agent action', { agent: { actions: { 'tunnel.enable': 'allowed' as const } } }],
    ['agent area', { agent: { areas: { reach: 'allowed' as const } } }],
    [
      'default action',
      {
        config: {
          preset: 'full' as const,
          defaults: { areas: {}, actions: { 'tunnel.enable': 'allowed' as const } },
        },
      },
    ],
    [
      'default area',
      {
        config: {
          preset: 'full' as const,
          defaults: { areas: { reach: 'allowed' as const }, actions: {} },
        },
      },
    ],
  ])('clamps Allowed from the %s layer to Ask', (_label, extra) => {
    const r = resolvePermission(input({ ...base, ...extra }));
    expect(r).toMatchObject({ state: 'ask', source: 'floor', layer: 'floor' });
  });

  it('clamps Safety limits the same way', () => {
    const r = resolvePermission(
      input({
        area: 'safety',
        actionId: 'operator.update_agent_boundaries',
        tier: 'destructive',
        config: { preset: 'trusted', defaults: { areas: { safety: 'allowed' }, actions: {} } },
      })
    );
    expect(r).toMatchObject({ state: 'ask', source: 'floor', layer: 'floor' });
  });

  it('lets the Permissions area resolve Allowed now that it is no floor', () => {
    const r = resolvePermission(
      input({
        area: 'permissions',
        actionId: 'permissions.change',
        agent: { areas: { permissions: 'allowed' } },
      })
    );
    expect(r).toMatchObject({ state: 'allowed', source: 'agent-area' });
  });

  it('leaves Blocked in a floor area alone', () => {
    const r = resolvePermission(input({ ...base, agent: { areas: { reach: 'blocked' } } }));
    expect(r).toMatchObject({ state: 'blocked', source: 'agent-area' });
  });
});

describe('inactive identity', () => {
  it('beats an agent-action Allowed', () => {
    const r = resolvePermission(
      input({ inactive: true, agent: { actions: { 'rooms.create': 'allowed' } } })
    );
    expect(r).toMatchObject({ state: 'blocked', source: 'inactive', layer: 'agent' });
  });
});

describe('forward compatibility and hostile keys', () => {
  it('ignores unknown area and action keys', () => {
    const r = resolvePermission(
      input({
        agent: { areas: { future: 'allowed' }, actions: { 'future.verb': 'allowed' } },
        config: { preset: 'careful', defaults: EMPTY },
      })
    );
    expect(r).toMatchObject({ state: 'ask', source: 'preset' });
  });

  it('never reads an inherited prototype key', () => {
    const r = resolvePermission(
      input({ actionId: 'constructor', config: { preset: 'careful', defaults: EMPTY } })
    );
    expect(r.source).toBe('preset');
  });
});

describe('no preset chosen resolves as Trusted', () => {
  const config = { preset: null, defaults: EMPTY };
  it('allows every in-circle area, Permissions and Rooms included', () => {
    for (const area of ['rooms', 'tasks', 'packages', 'settings', 'permissions'] as const) {
      expect(resolvePermission(input({ area, actionId: 'x.y', config })), area).toMatchObject({
        state: 'allowed',
        source: 'preset',
      });
    }
  });

  it('keeps Safety limits and Reach & secrets at Ask', () => {
    for (const area of ['safety', 'reach'] as const) {
      expect(resolvePermission(input({ area, actionId: 'x.y', config })).state, area).toBe('ask');
    }
  });

  it('keeps the boundaries tool asking, in Safety limits', () => {
    const r = resolvePermission(
      input({
        area: 'safety',
        actionId: 'operator.update_agent_boundaries',
        tier: 'destructive',
        config,
      })
    );
    expect(r).toMatchObject({ state: 'ask', source: 'preset' });
  });

  it('keeps an action that always asks at Ask', () => {
    const r = resolvePermission(
      input({
        area: 'agents',
        actionId: 'operator.update_agent_execution',
        tier: 'destructive',
        config,
        alwaysAsks: true,
      })
    );
    expect(r).toMatchObject({ state: 'ask', source: 'always-asks' });
  });
});

describe('the Extension tools area (DOR-2685)', () => {
  // A tool a running extension adds. The id shape matches what the host builds
  // (`ext_<id>.<name>`); the resolver only needs the area, id and tier.
  const extensionTool = (tier: ResolvePermissionInput['tier']) =>
    input({ area: 'extensions', actionId: 'ext_mail_app.send_message', tier });

  it.each([
    ['careful', 'ask'],
    ['balanced', 'allowed'],
    ['full', 'allowed'],
    ['trusted', 'allowed'],
  ] as const)('resolves %s to %s for an act tool', (preset, state) => {
    // Pins the operator's pick: Careful asks, Balanced and Full power allow.
    const r = resolvePermission({
      ...extensionTool('act'),
      config: { preset, defaults: EMPTY },
    });
    expect(r).toMatchObject({ area: 'extensions', state, source: 'preset' });
  });

  it('still asks for a destructive extension tool when the area is Allowed', () => {
    // An extension may register destructive tools only because the area's
    // Allowed can never carry one past a card: the server marks every one
    // `alwaysAsks` (`isAlwaysAskingExtensionTool`).
    for (const preset of ['balanced', 'full', 'trusted'] as const) {
      const r = resolvePermission({
        ...extensionTool('destructive'),
        config: { preset, defaults: EMPTY },
        alwaysAsks: true,
      });
      expect(r, preset).toMatchObject({ state: 'ask', source: 'always-asks' });
    }
  });

  it('lets a person block every extension tool for one agent', () => {
    // The area is one switch for all of them, at the agent layer too.
    const r = resolvePermission({
      ...extensionTool('observe'),
      config: { preset: 'full', defaults: EMPTY },
      agent: { areas: { extensions: 'blocked' }, actions: {} },
    });
    expect(r).toMatchObject({ state: 'blocked', source: 'agent-area' });
  });
});

describe('resolveFilesAndCommands', () => {
  // The order a trust stop is looked up in: agent, runtime, global, then the
  // runtime's own behaviour.
  it('agent beats runtime beats global', () => {
    expect(
      resolveFilesAndCommands({
        agent: { filesAndCommands: 'ask' },
        perRuntime: 'act',
        global: 'autonomy',
      })
    ).toEqual({ stop: 'ask', source: 'agent' });
    expect(resolveFilesAndCommands({ agent: {}, perRuntime: 'act', global: 'autonomy' })).toEqual({
      stop: 'act',
      source: 'runtime',
    });
    expect(resolveFilesAndCommands({ perRuntime: null, global: 'autonomy' })).toEqual({
      stop: 'autonomy',
      source: 'default',
    });
  });

  it("falls back to the runtime's own default", () => {
    expect(resolveFilesAndCommands({})).toEqual({ stop: null, source: 'runtime-own' });
  });
});

describe('an action that always asks (DOR-2328)', () => {
  it('resolves a stored Allowed to Ask, and says why', () => {
    const resolved = resolvePermission({
      area: 'agents',
      actionId: 'operator.update_agent_execution',
      tier: 'destructive',
      config: { preset: 'full', defaults: { areas: {}, actions: {} } },
      agent: { actions: { 'operator.update_agent_execution': 'allowed' } },
      alwaysAsks: true,
    });
    expect(resolved).toMatchObject({ state: 'ask', source: 'always-asks' });
  });

  it.each([
    ['the agent’s area', { agent: { areas: { agents: 'allowed' as const } } }],
    [
      'everyone’s area',
      {
        config: {
          preset: 'careful' as const,
          defaults: { areas: { agents: 'allowed' as const }, actions: {} },
        },
      },
    ],
  ])('still asks when Allowed is saved on %s', (_place, saved) => {
    const resolved = resolvePermission(
      input({ area: 'agents', actionId: 'x.y', tier: 'act', alwaysAsks: true, ...saved })
    );
    expect(resolved).toMatchObject({ state: 'ask', source: 'always-asks' });
  });

  it('leaves Blocked Blocked', () => {
    const resolved = resolvePermission({
      area: 'agents',
      actionId: 'operator.update_agent_execution',
      tier: 'destructive',
      config: { preset: 'full', defaults: { areas: { agents: 'blocked' }, actions: {} } },
      alwaysAsks: true,
    });
    expect(resolved.state).toBe('blocked');
  });
});

describe('a caller DorkOS cannot trust: no identity, or a stranger’s turn (DOR-2739)', () => {
  const trusted = { preset: 'trusted' as const, defaults: EMPTY };

  for (const [who, extra] of [
    ['an unidentified caller', { unidentified: true }],
    ['a stranger’s turn', { strangerTurn: true }],
  ] as const) {
    it(`asks ${who} before a destructive action Trusted would run`, () => {
      const r = resolvePermission(input({ tier: 'destructive', config: trusted, ...extra }));
      expect(r.state).toBe('ask');
      expect(r.destructiveAsk).toBe(true);
    });

    it(`asks ${who} before a destructive action whose area is Allowed, agent’s or everyone’s`, () => {
      const areas = { rooms: 'allowed' as const };
      for (const saved of [
        { agent: { areas } },
        { config: { preset: 'careful' as const, defaults: { areas, actions: {} } } },
      ]) {
        const r = resolvePermission(input({ tier: 'destructive', ...saved, ...extra }));
        expect(r).toMatchObject({ state: 'ask', destructiveAsk: true });
      }
    });

    it(`asks ${who} before any change to permissions`, () => {
      const r = resolvePermission(
        input({ area: 'permissions', tier: 'act', config: trusted, agent: undefined, ...extra })
      );
      expect(r).toMatchObject({ state: 'ask', source: 'floor' });
    });
  }

  it('lets our own identified agent change permissions under Trusted', () => {
    const r = resolvePermission(input({ area: 'permissions', tier: 'act', config: trusted }));
    expect(r.state).toBe('allowed');
  });

  it('leaves Blocked Blocked for either', () => {
    const blocked = {
      preset: 'trusted' as const,
      defaults: { areas: { permissions: 'blocked' as const }, actions: {} },
    };
    expect(
      resolvePermission(input({ area: 'permissions', config: blocked, unidentified: true })).state
    ).toBe('blocked');
  });
});

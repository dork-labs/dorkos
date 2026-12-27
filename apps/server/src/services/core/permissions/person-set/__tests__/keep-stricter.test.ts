/**
 * What stays of a person's choices for an agent that leaves, arrives, or is
 * held for now: never looser than the choice, and never looser than the
 * defaults.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  resolvePermission,
  type AgentPermissions,
  type PermissionConfigInput,
} from '@dorkos/shared/permissions';
import { stricterPermissions, type NarrowingContext } from '../../arrival-narrowing.js';
import { PersonSetPermissions } from '../../person-set-permissions.js';
import { keepStricterChoices } from '../keep-stricter.js';

const context: NarrowingContext = {
  config: { preset: 'trusted', defaults: { areas: {}, actions: {} } },
  actions: new Map(),
  globalStop: 'act',
};

let dir: string;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'keep-stricter-'));
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

describe('the choices kept when an agent leaves or arrives', () => {
  const stops = ['ask', 'act', 'autonomy'] as const;
  const states = ['allowed', 'ask', 'blocked'] as const;

  it('reads no looser than the choice or the defaults, for every mix of stops', () => {
    const strict = { autonomy: 0, act: 1, ask: 2 };
    const looser: string[] = [];
    for (const chosen of stops) {
      for (const globalStop of [null, ...stops]) {
        for (const runtimeStop of stops) {
          for (const file of [undefined, ...stops]) {
            const at = { ...context, globalStop, runtimeStops: [runtimeStop] };
            const kept = keepStricterChoices({ filesAndCommands: chosen }, at);
            const read = stricterPermissions(file && { filesAndCommands: file }, kept, at);
            // What the agent runs at on that runtime, and on one with no stop of its own.
            for (const follows of [runtimeStop, globalStop ?? 'autonomy']) {
              const runs = strict[read?.filesAndCommands ?? follows];
              // Full autonomy is not kept, so there it only has to follow the stop.
              const least = chosen === 'autonomy' ? strict[follows] : strict[chosen];
              if (runs < least) {
                looser.push(JSON.stringify({ chosen, globalStop, runtimeStop, file, follows }));
              }
            }
          }
        }
      }
    }
    expect(looser).toEqual([]);
  });

  it.each([
    {},
    { alwaysAsks: true as const },
    { consent: 'standing-grant' as const },
    { consent: 'third-party-code' as const },
  ])('answers an action no looser than before, for every mix of settings (%o)', (kind) => {
    const rank = { allowed: 0, ask: 1, blocked: 2 };
    const maybe = [undefined, ...states] as const;
    const pairs = maybe.flatMap((area) => maybe.map((action) => ({ area, action })));
    const looser: string[] = [];
    for (const everyone of pairs) {
      const config: PermissionConfigInput = {
        preset: 'trusted',
        defaults: {
          areas: everyone.area ? { rooms: everyone.area } : {},
          actions: everyone.action ? { 'rooms.create': everyone.action } : {},
        },
      };
      const info = { tier: 'act' as const, area: 'rooms' as const, ...kind };
      const at = { ...context, config, actions: new Map([['rooms.create', info]]) };
      for (const set of pairs) {
        const person: AgentPermissions = {
          ...(set.area ? { areas: { rooms: set.area } } : {}),
          ...(set.action ? { actions: { 'rooms.create': set.action } } : {}),
        };
        const kept = keepStricterChoices(person, at);
        for (const strangerTurn of [false, true]) {
          const answer = (agent: AgentPermissions | undefined) =>
            rank[
              resolvePermission({ ...info, actionId: 'rooms.create', config, agent, strangerTurn })
                .state
            ];
          if (answer(kept) < Math.max(answer(person), answer(undefined))) {
            looser.push(JSON.stringify({ everyone, set, strangerTurn, kept }));
          }
        }
      }
    }
    expect(looser.slice(0, 5)).toEqual([]);
  });

  it('keeps an Ask as Blocked while the default is Blocked, and an area it does not know', () => {
    const config = {
      preset: 'trusted' as const,
      defaults: { areas: { rooms: 'blocked' as const }, actions: {} },
    };
    const person = { areas: { rooms: 'ask', later: 'blocked' }, outsideText: 'ask' };
    expect(keepStricterChoices(person as AgentPermissions, { ...context, config })).toEqual({
      areas: { rooms: 'blocked', later: 'blocked' },
      outsideText: 'ask',
    });
  });

  it('leaves the choices of an agent that is held for now alone when a tool it never had goes', () => {
    let held = true;
    const choices: AgentPermissions = { areas: { rooms: 'allowed', tasks: 'blocked' } };
    const record = new PersonSetPermissions({
      file: path.join(dir, 'person-set.json'),
      logger: { warn: () => {} },
      defaults: () => context,
      held: () => held,
    });
    record.seed(new Map([['a', choices]]));
    record.apply('a', { kind: 'forget-extension', prefix: 'ext_mail.', keep: [] });
    expect(record.get('a')).toEqual({ areas: { tasks: 'blocked' } });
    held = false;
    expect(record.get('a')).toEqual(choices);
  });
});

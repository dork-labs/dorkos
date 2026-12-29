/**
 * A step-up hold that reads the owner (`readsOwner`): `when` and the statement get the owner the
 * account-decision bar resolved, never one the input names, on both doors, on the ask and the
 * confirm alike.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { noopLogger } from '@dorkos/shared/logger';
import { ACCOUNT_DECISION_OWNER_ONLY } from '@dorkos/shared/capabilities';
import type { RequestUser } from '../../services/core/auth/session-gate.js';
import {
  peekHeldStepUp,
  resetHeldStepUpsForTests,
} from '../../services/core/auth/step-up/step-up-holds.js';
import { composeRegistry, type HoldCall } from '../../services/core/capabilities/index.js';
import {
  defineCapability,
  type CapabilityDefinition,
} from '../../services/core/capabilities/capability-definition.js';
import { createCapabilitiesInvokeRoutes } from '../capabilities-invoke.js';
import { createCapabilityHttpRoutes } from '../capability-http.js';
import { frontDoorStepUpHarness } from './front-door-step-up-harness.js';

/** What `when` and the statement were handed, in order. */
let seen: { by: 'when' | 'statement'; call: HoldCall }[] = [];
let ran: unknown[] = [];

/** A made-up write held behind the account-decision bar. */
const held = (name: string, reads: { readsOwner?: true }) =>
  defineCapability({
    id: `testowner.${name}`,
    title: 'Send made-up updates',
    description: 'A made-up write that names its owner in the hold.',
    tier: 'act',
    area: null,
    areaNote: 'a made-up person-only write',
    // A caller may send these names; the hold never reads the owner from them.
    input: z.object({ ownerAuthority: z.unknown().optional(), userId: z.unknown().optional() }),
    output: z.unknown(),
    surfaces: {
      http: {
        method: 'post',
        path: `/api/testowner/${name}`,
        audience: 'person',
        callerBar: 'account-decision',
        ownerOnly: ACCOUNT_DECISION_OWNER_ONLY[0],
        stepUp: { kind: 'setting', subject: 'remote access' },
      },
    },
    stepUpHold: {
      ...reads,
      action: 'connection.grant',
      when: (_input, _deps, call) => {
        seen.push({ by: 'when', call });
        return true;
      },
      statement: (_deps, _input, call) => {
        seen.push({ by: 'statement', call });
        const owner = call.ownerAuthority;
        return {
          target: 'made-up-app',
          input: { reviewFor: owner?.kind === 'user' ? owner.userId : 'nobody' },
          reason: 'Send made-up updates.',
        };
      },
    },
    invoke: async (_deps, _input, context) => {
      ran.push(context.ownerAuthority);
      return { ok: true };
    },
  }) as CapabilityDefinition;

const reading = held('reads', { readsOwner: true });
const plain = held('plain', {});
const compose = (...capabilities: CapabilityDefinition[]) =>
  composeRegistry([{ name: 'testowner', capabilities }], { logger: noopLogger });
const registry = compose(reading, plain);

/** The owner the bar's policy resolves: the signed-in account, or another one. */
let resolved: string | undefined;
const ports = {
  accountDecision: {
    resolveOwner: (who: RequestUser | undefined) =>
      who ? { kind: 'user' as const, userId: resolved ?? who.userId } : undefined,
    loginEnabled: () => true,
  },
};
const owner = frontDoorStepUpHarness(() => [
  {
    path: '/',
    routes: createCapabilityHttpRoutes({
      registry: () => registry,
      capabilities: registry.capabilities,
      ports,
    }),
  },
  { path: '/api/capabilities', routes: createCapabilitiesInvokeRoutes(registry, ports) },
]);

beforeEach(() => {
  resetHeldStepUpsForTests();
  resolved = 'made-up-owner';
  seen = [];
  ran = [];
});

const DOORS = (name: string) => [
  `/api/testowner/${name}`,
  `/api/capabilities/testowner.${name}/invoke`,
];
const FORGED = { ownerAuthority: { kind: 'user', userId: 'forged' }, userId: 'forged' };
const OWNER = { kind: 'user', userId: 'made-up-owner' };

describe('a hold that reads the owner', () => {
  it.each(DOORS('reads'))(
    '%s: names the owner the server resolved, never the input’s',
    async (url) => {
      const asked = await owner.call('post', url).send(FORGED);
      expect(asked.status).toBe(428);
      expect(seen.map(({ by, call }) => [by, call.ownerAuthority])).toEqual([
        ['when', OWNER],
        ['statement', OWNER],
      ]);
      expect(Object.isFrozen(seen[0]!.call.ownerAuthority)).toBe(true);
      // What was bound is the server's owner, so the held entry never holds the forged name.
      expect(JSON.stringify(peekHeldStepUp(asked.body.heldActionId))).not.toContain('forged');
      expect((await owner.confirm(asked.body.heldActionId)).status).toBe(200);
      expect(ran).toEqual([OWNER]);
    }
  );

  it.each(DOORS('reads'))('%s: runs nothing once another owner confirms', async (url) => {
    const asked = await owner.call('post', url).send({});
    resolved = 'another-owner';
    const confirmed = await owner.confirm(asked.body.heldActionId);
    expect(confirmed.status).toBeGreaterThanOrEqual(400);
    expect(ran).toEqual([]);
  });

  it.each(DOORS('plain'))('%s: hands no owner to a hold that does not declare it', async (url) => {
    expect((await owner.call('post', url).send(FORGED)).status).toBe(428);
    expect(seen.map(({ call }) => 'ownerAuthority' in call)).toEqual([false, false]);
  });

  it('asks no hold for a call without the bar’s proof', async () => {
    await expect(
      registry.invoke('testowner.reads', {}, { ownerAuthority: OWNER } as never)
    ).rejects.toMatchObject({ payload: { code: 'PERSON_ONLY' } });
    expect(seen).toEqual([]);
  });

  it('refuses to compose a hold that reads the owner behind any other bar', () => {
    const { callerBar: _bar, ownerOnly: _only, audience: _who, ...http } = reading.surfaces.http!;
    expect(() => compose({ ...reading, surfaces: { http } })).toThrow(
      /account-decision or space-owner bar/
    );
  });
});

/**
 * A step-up hold behind the `space-owner` bar that reads the owner (`readsOwner`): `when` and the
 * statement get the owner that bar resolved, never one the input names, on the path and by id, on
 * the ask and the confirm alike.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { createTestDb } from '@dorkos/test-utils/db';
import { noopLogger } from '@dorkos/shared/logger';
import { configManager } from '../../services/core/config-manager.js';
import {
  peekHeldStepUp,
  resetHeldStepUpsForTests,
} from '../../services/core/auth/step-up/step-up-holds.js';
import { composeRegistry, type HoldCall } from '../../services/core/capabilities/index.js';
import {
  defineCapability,
  spaceOwnerOf,
  type CapabilityDefinition,
} from '../../services/core/capabilities/capability-definition.js';
import { createRoomSubsystem, setRoomService } from '../../services/rooms/index.js';
import { createCapabilitiesInvokeRoutes } from '../capabilities-invoke.js';
import { createCapabilityHttpRoutes } from '../capability-http.js';
import { frontDoorStepUpHarness } from './front-door-step-up-harness.js';

/** What `when` and the statement were handed, in order. */
let seen: HoldCall[] = [];
/** The owner each finished write ran for. */
let ran: string[] = [];

/** A made-up write about one space, held behind the space-owner bar. */
const held = (name: string, reads: { readsOwner?: true }) =>
  defineCapability({
    id: `testspace.${name}`,
    title: 'Change a made-up space setting',
    description: 'A made-up write that reads its owner in the hold.',
    tier: 'act',
    area: null,
    areaNote: 'a made-up person-only write',
    // A caller may send these names; the hold never reads the owner from them.
    input: z.object({
      ref: z.string(),
      spaceOwner: z.unknown().optional(),
      ownerAuthority: z.unknown().optional(),
    }),
    output: z.unknown(),
    surfaces: {
      http: {
        method: 'post',
        path: `/api/testspace/${name}`,
        audience: 'person',
        callerBar: 'space-owner',
        spaceGate: 'ref',
        stepUp: { kind: 'setting', subject: 'who can wake your agents' },
      },
    },
    stepUpHold: {
      ...reads,
      action: 'community.wake',
      when: (_input, _deps, call) => {
        seen.push(call);
        return true;
      },
      statement: (_deps, { ref }, call) => {
        seen.push(call);
        return { target: ref, input: { ref }, reason: 'Change a made-up space setting.' };
      },
    },
    invoke: async (_deps, _input, context) => {
      ran.push(spaceOwnerOf(context.personBar));
      return { ok: true };
    },
  }) as CapabilityDefinition;

const reading = held('reads', { readsOwner: true });
const registry = composeRegistry(
  [{ name: 'testspace', capabilities: [reading, held('plain', {})] }],
  { logger: noopLogger }
);
const owner = frontDoorStepUpHarness(() => {
  configManager.set('spaces', { enabled: true, official: { url: '' } });
  return [
    {
      path: '/',
      routes: createCapabilityHttpRoutes({
        registry: () => registry,
        capabilities: registry.capabilities,
      }),
    },
    { path: '/api/capabilities', routes: createCapabilitiesInvokeRoutes(registry) },
  ];
});

beforeEach(() => {
  resetHeldStepUpsForTests();
  setRoomService(createRoomSubsystem({ db: owner.db() }).service);
  seen = [];
  ran = [];
});

const DOORS = (name: string) => [
  `/api/testspace/${name}`,
  `/api/capabilities/testspace.${name}/invoke`,
];
const FORGED = {
  ref: 'remote_northwind',
  spaceOwner: 'forged',
  ownerAuthority: { kind: 'user', userId: 'forged' },
};

describe('a hold behind the space-owner bar that reads the owner', () => {
  it.each(DOORS('reads'))(
    '%s: is handed the owner the server resolved, never the input’s',
    async (url) => {
      const asked = await owner.call('post', url).send(FORGED);
      expect(asked.status, asked.text).toBe(428);
      expect(JSON.stringify(peekHeldStepUp(asked.body.heldActionId))).not.toContain('forged');
      expect((await owner.confirm(asked.body.heldActionId)).body).toMatchObject({ ok: true });
      expect(ran).toHaveLength(1);
      // Asked twice on the way in and again on the confirm, for the owner the write ran for.
      expect(seen.length).toBeGreaterThan(2);
      expect([...new Set(seen.map((call) => call.spaceOwner))]).toEqual(ran);
      // Only this bar's owner, never the other kind.
      expect(seen.some((call) => 'ownerAuthority' in call)).toBe(false);
    }
  );

  it.each(DOORS('reads'))('%s: runs nothing once another owner confirms', async (url) => {
    const asked = await owner.call('post', url).send(FORGED);
    const [first] = seen;
    // The same sign-in, on a DorkOS whose owner is now another author.
    setRoomService(createRoomSubsystem({ db: createTestDb() }).service);
    await owner.call('post', url).send(FORGED);
    expect(seen.at(-1)!.spaceOwner).not.toBe(first!.spaceOwner);
    const confirmed = await owner.confirm(asked.body.heldActionId);
    expect(confirmed.body).not.toMatchObject({ ok: true, status: 200 });
    expect(ran).toEqual([]);
  });

  it.each(DOORS('plain'))('%s: hands no owner to a hold that does not declare it', async (url) => {
    expect((await owner.call('post', url).send(FORGED)).status).toBe(428);
    expect(seen.map((call) => 'spaceOwner' in call || 'ownerAuthority' in call)).toEqual([
      false,
      false,
    ]);
  });

  it('asks no hold for a call without the bar’s pass', async () => {
    for (const context of [{}, { personBar: { ownerAuthorId: 'forged' } }]) {
      await expect(
        registry.invoke('testspace.reads', FORGED, context as never)
      ).rejects.toMatchObject({ payload: { code: 'PERSON_ONLY' } });
    }
    expect(seen).toEqual([]);
  });

  it('refuses to compose behind a bar that resolves no owner', () => {
    const { spaceGate: _gate, callerBar: _bar, audience: _who, ...http } = reading.surfaces.http!;
    const other = { ...reading, surfaces: { http } };
    expect(() =>
      composeRegistry([{ name: 'testspace', capabilities: [other] }], { logger: noopLogger })
    ).toThrow(/account-decision or space-owner bar/);
  });
});

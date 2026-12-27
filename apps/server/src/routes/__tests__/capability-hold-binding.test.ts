/**
 * A step-up statement's `boundTo`: the hold runs only while the server still reads what the ask
 * worked out, exactly as a hand route's `binding` did, on both doors.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { Hono } from 'hono';
import { z } from 'zod';
import { noopLogger } from '@dorkos/shared/logger';
import type { ApiEnv } from '../../http/api-chain.js';
import { hashApprovalInput } from '../../services/core/approvals/approval-input-hash.js';
import {
  peekHeldStepUp,
  resetHeldStepUpsForTests,
} from '../../services/core/auth/step-up/step-up-holds.js';
import { composeRegistry } from '../../services/core/capabilities/index.js';
import { defineCapability } from '../../services/core/capabilities/capability-definition.js';
import type { HoldBinding } from '../../services/core/capabilities/context/hold-binding.js';
import { createCapabilitiesInvokeRoutes } from '../capabilities-invoke.js';
import { createCapabilityHttpRoutes } from '../capability-http.js';
import { holdForStepUp } from '../step-up-guard.js';
import { frontDoorStepUpHarness } from './front-door-step-up-harness.js';

/** The server's own stored grant, which something else may change while the sheet is up. */
let stored = { files: ['notes'], secret: 'made-up-stored-secret' };
let ran = 0;
const SHOWN = 'a'.repeat(64);
const STATEMENT = {
  target: 'made-up-app',
  input: { effect: 'made-up-grant' },
  reason: 'Let the made-up app read your notes.',
};
const read = () => ({ effect: 'made-up-grant', snapshot: structuredClone(stored) });

/** One held write; `bind` is what its statement adds. */
function held(
  name: string,
  kind: 'hold' | 'setting' | 'credential',
  bind: () => { boundTo?: HoldBinding }
) {
  return defineCapability({
    id: `testbinding.${name}` as const,
    title: 'Change a made-up grant',
    description: 'A made-up write behind "Confirm it’s you".',
    tier: 'act',
    area: null,
    areaNote: 'a made-up grant',
    input: z.object({}),
    output: z.object({ ran: z.number() }),
    surfaces: {
      http: {
        method: 'post',
        path: `/api/testbinding/${name}`,
        stepUp:
          kind === 'hold'
            ? { kind }
            : kind === 'setting'
              ? { kind, subject: 'remote access' }
              : { kind, subject: "a runtime's sign-in" },
        ...(kind === 'hold'
          ? {
              audience: 'person' as const,
              callerBar: 'person' as const,
              personCopy: { code: 'operator_only' as const, subject: 'it', agent: 'Not agents.' },
            }
          : {}),
      },
    },
    stepUpHold: {
      ...(kind === 'credential' ? {} : { action: 'extension.grant' as const }),
      statement: () => ({ ...STATEMENT, ...bind() }),
    },
    invoke: async () => ({ ran: (ran += 1) }),
  });
}
const bound = () => ({ boundTo: { worked: read(), current: read } });
const capabilities = [
  held('grant', 'hold', bound),
  held('setting', 'setting', bound),
  held('shown', 'hold', () => ({ boundTo: { ...bound().boundTo, shownHash: SHOWN } })),
  held('unbound', 'hold', () => ({})),
  held('key', 'credential', bound),
];
const registry = composeRegistry([{ name: 'testbinding', capabilities }], { logger: noopLogger });

/** The hand hold, with the binding `holdExtensionPowerChange` builds. */
const hand = new Hono<ApiEnv>();
hand.post('/grant', (c) =>
  holdForStepUp(c, {
    kind: 'extension.grant',
    ...STATEMENT,
    binding: { hash: hashApprovalInput(read()), currentHash: () => hashApprovalInput(read()) },
    commit: async () => ({ status: 200, body: { ran: (ran += 1) } }),
  })
);
const owner = frontDoorStepUpHarness(() => [
  { path: '/', routes: createCapabilityHttpRoutes({ registry: () => registry, capabilities }) },
  { path: '/api/capabilities', routes: createCapabilitiesInvokeRoutes(registry) },
  { path: '/api/hand', routes: hand },
]);

beforeEach(() => {
  resetHeldStepUpsForTests();
  stored = { files: ['notes'], secret: 'made-up-stored-secret' };
  ran = 0;
});

const HAND = '/api/hand/grant';
const DOORS = ['grant', 'setting', 'shown'].flatMap((name) => [
  `/api/testbinding/${name}`,
  `/api/capabilities/testbinding.${name}/invoke`,
]);
const ask = async (url: string) => {
  const res = await owner.call('post', url).send({});
  expect(res.status).toBe(428);
  return res;
};

describe('a hold bound to what the ask worked out', () => {
  it.each([HAND, ...DOORS])('%s runs once while the server reads the same', async (url) => {
    const res = await ask(url);
    expect(ran).toBe(0);
    const done = await owner.confirm(res.body.heldActionId);
    expect([done.status, done.body]).toEqual([200, { ok: true, status: 200, result: { ran: 1 } }]);
    expect((await owner.confirm(res.body.heldActionId)).status).toBeGreaterThanOrEqual(400);
    expect(ran).toBe(1);
  });

  it.each(DOORS)('%s runs nothing once it changed, in the hand hold’s words', async (url) => {
    const refusal = async (at: string) => {
      stored = { ...stored, files: ['notes'] };
      const { body } = await ask(at);
      stored = { ...stored, files: ['notes', 'mail'] };
      const { status, body: said } = await owner.confirm(body.heldActionId);
      return { status, code: said.code, detail: said.detail };
    };
    const want = await refusal(HAND);
    expect(want.status).toBeGreaterThanOrEqual(400);
    expect(await refusal(url)).toEqual(want);
    expect(ran).toBe(0);
  });

  it('shows the hash the hand route showed, and keeps what it read out of the hold', async () => {
    const code = async (url: string) => {
      const res = await ask(url);
      const entry = peekHeldStepUp(res.body.heldActionId)!;
      expect(JSON.stringify([res.body, entry])).not.toContain(stored.secret);
      return entry.statement.inputSha256;
    };
    expect(await code('/api/testbinding/grant')).toBe(await code(HAND));
    expect(await code('/api/testbinding/shown')).toBe(SHOWN);
  });

  it('leaves a statement that names none bound to its input alone', async () => {
    const { body } = await ask('/api/testbinding/unbound');
    expect(peekHeldStepUp(body.heldActionId)!.binding).toBeUndefined();
    stored = { ...stored, files: [] };
    expect((await owner.confirm(body.heldActionId)).status).toBe(200);
  });

  it('holds nothing for a credential, whose helper keeps no binding', async () => {
    const res = await owner.call('post', '/api/testbinding/key').send({});
    expect([res.status, ran]).toEqual([500, 0]);
  });
});

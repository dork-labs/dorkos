/**
 * What a `setting` hold may name (`STEP_UP_SUBJECTS`): for each subject a hand route passes to
 * `runFrontDoorWrite` and no moved capability names yet, a made-up capability holding under it
 * refuses a caller who is not the owner in that hand write's own status, code and sentence, and
 * holds the owner's call with the same `428`, on the REST path and on `/invoke`.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { Hono } from 'hono';
import { z } from 'zod';
import { noopLogger } from '@dorkos/shared/logger';
import type { StepUpSubject } from '@dorkos/shared/capabilities';

import type { ApiEnv } from '../../http/api-chain.js';
import { resetHeldStepUpsForTests } from '../../services/core/auth/step-up/step-up-holds.js';
import { composeRegistry } from '../../services/core/capabilities/index.js';
import { defineCapability } from '../../services/core/capabilities/capability-definition.js';
import { createCapabilityHttpRoutes } from '../capability-http.js';
import { createCapabilitiesInvokeRoutes } from '../capabilities-invoke.js';
import { runFrontDoorWrite } from '../front-door-step-up.js';
import { frontDoorStepUpHarness } from './front-door-step-up-harness.js';

/** Each subject with the step-up kind its hand route holds as. */
const SUBJECTS = [
  ['which sources DorkOS trusts', 'extensions.trust-source'],
  ['which extensions run', 'extensions.enable'],
  ['which code runs here', 'marketplace.install'],
  ['where packages come from', 'marketplace.source'],
  ['chatting from the web', 'session-relay.level'],
  ['connected apps', 'connection.grant'],
  ['the keys DorkOS uses to reach apps', 'connection.credential'],
  ['the DorkOS account', 'cloud.credits'],
  ['which document routes are on', 'canvas.route-approve'],
] as const satisfies readonly (readonly [StepUpSubject, string])[];

const STATEMENT = { target: 'made-up', input: { made: 'up' }, reason: 'Change a made-up thing.' };

const hand = new Hono<ApiEnv>();
const capabilities = SUBJECTS.map(([subject, kind], n) => {
  hand.post(`/s${n}`, (c) =>
    runFrontDoorWrite(c, { ...STATEMENT, kind, subject, run: async () => c.json({ ran: true }) })
  );
  return defineCapability({
    id: `testsubject.s${n}`,
    title: 'Change a made-up thing',
    description: 'A made-up change behind "Confirm it’s you".',
    tier: 'act',
    area: null,
    areaNote: 'a made-up change',
    input: z.object({}),
    output: z.object({ ran: z.boolean() }),
    surfaces: {
      http: {
        method: 'post',
        path: `/api/testsubject/s${n}`,
        stepUp: { kind: 'setting', subject },
      },
    },
    stepUpHold: { action: kind, statement: () => STATEMENT },
    invoke: async () => ({ ran: true }),
  });
});
const registry = composeRegistry([{ name: 'testsubject', capabilities }], { logger: noopLogger });

const owner = frontDoorStepUpHarness(() => [
  { path: '/', routes: createCapabilityHttpRoutes({ registry: () => registry, capabilities }) },
  { path: '/api/capabilities', routes: createCapabilitiesInvokeRoutes(registry) },
  { path: '/api/hand', routes: hand },
]);

beforeEach(() => resetHeldStepUpsForTests());

/** The hand write's answer, then the mount's on each door. */
async function answers(n: number, headers: Record<string, string>) {
  const urls = [
    `/api/hand/s${n}`,
    `/api/testsubject/s${n}`,
    `/api/capabilities/testsubject.s${n}/invoke`,
  ];
  const sent = [];
  for (const url of urls) sent.push(await owner.call('post', url).set(headers).send({}));
  return sent.map(({ status, body }) => {
    const { heldActionId: _id, expiresAt: _expires, ...rest } = body as Record<string, unknown>;
    return { status, body: rest };
  });
}

describe.each(SUBJECTS.map(([subject], n) => [subject, n] as const))('%s', (subject, n) => {
  it('refuses a caller holding an approval token in the hand write’s own sentence', async () => {
    const [byHand, rest, invoke] = await answers(n, { 'X-DorkOS-Approval': 'made-up' });
    expect(byHand).toMatchObject({
      status: 403,
      body: { code: 'operator_only', detail: `Only the owner can change ${subject}, in the app.` },
    });
    expect([rest, invoke]).toEqual([byHand, byHand]);
  });

  it('holds the owner’s call with the hand write’s own 428', async () => {
    const [byHand, rest, invoke] = await answers(n, {});
    expect(byHand!.status).toBe(428);
    expect([rest, invoke]).toEqual([byHand, byHand]);
  });
});

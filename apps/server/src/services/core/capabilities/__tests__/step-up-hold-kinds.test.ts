/**
 * A `hold` that picks its step-up kind per call from a closed set (`stepUpHold.actions`), and one
 * that runs behind no caller bar because its confirm rechecks the owner (`http.stepUp.recheck`):
 * the chat connection writes' two (DOR-4978). Compose refuses either one half-declared, and a held
 * call names only a kind from its set.
 */
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { noopLogger } from '@dorkos/shared/logger';
import type { HttpSurface } from '@dorkos/shared/capabilities';

import { composeRegistry, StepUpRequired, type CapabilityStepUpHold } from '../index.js';
import { defineCapability, type CapabilityDefinition } from '../capability-definition.js';
import { assertStepUpHold } from '../declarations/step-up-hold.js';

const COPY = {
  personOnly: 'Only a person can give a connection this setting.',
  ownerOnly: 'Only the owner of this DorkOS can give a connection this setting.',
} as const;

/** A made-up write held as the hold and surface say. */
function write(
  stepUpHold: CapabilityStepUpHold<{ pick: string }>,
  http: Partial<HttpSurface> = { stepUp: { kind: 'hold', recheck: 'account-owner' } }
): CapabilityDefinition {
  return defineCapability({
    id: 'testkinds.write',
    title: 'Write a made-up setting',
    description: 'A made-up setting behind "Confirm it’s you".',
    tier: 'act',
    area: null,
    areaNote: 'a made-up setting',
    input: z.object({ pick: z.string() }),
    output: z.object({ ran: z.boolean() }),
    surfaces: {
      http: { method: 'post', path: '/api/testkinds', accountOwnerCopy: COPY, ...http },
    },
    stepUpHold,
    invoke: async () => ({ ran: true }),
  }) as CapabilityDefinition;
}

/** A hold that holds every call as the kind its input names. */
const picking = {
  actions: ['relay.allowlist', 'connection.use-setting'] as const,
  statement: (_deps: unknown, { pick }: { pick: string }) => ({
    action: pick as 'relay.allowlist',
    target: 'made-up',
    input: { pick },
    reason: 'Write a made-up setting.',
  }),
};

describe('a hold that picks its kind per call', () => {
  it('names the kind its statement picked', async () => {
    const registry = composeRegistry([{ name: 'testkinds', capabilities: [write(picking)] }], {
      logger: noopLogger,
    });
    const held = await registry
      .invoke('testkinds.write', { pick: 'connection.use-setting' }, {})
      .catch((err: unknown) => err);
    expect(held).toBeInstanceOf(StepUpRequired);
    expect((held as StepUpRequired).action).toBe('connection.use-setting');
    expect((held as StepUpRequired).statement).not.toHaveProperty('action');
  });

  it('holds nothing as a kind off its set', async () => {
    const registry = composeRegistry([{ name: 'testkinds', capabilities: [write(picking)] }], {
      logger: noopLogger,
    });
    await expect(
      registry.invoke('testkinds.write', { pick: 'spending.raise' }, {})
    ).rejects.not.toBeInstanceOf(StepUpRequired);
  });

  it.each([
    ['beside one kind', { ...picking, action: 'relay.allowlist' as const }, undefined],
    ['from fewer than two', { ...picking, actions: ['relay.allowlist'] as const }, undefined],
    [
      'on a front-door hold',
      picking,
      { stepUp: { kind: 'setting', subject: 'remote access' } } as Partial<HttpSurface>,
    ],
  ])('is refused at compose %s', (_label, hold, http) => {
    expect(() => assertStepUpHold(write(hold, http))).toThrow(/Capability registry/);
  });
});

describe('a hold that rechecks the owner on the confirm', () => {
  it('stands behind no caller bar, with the owner bar’s sentences', () => {
    expect(() => assertStepUpHold(write(picking))).not.toThrow();
  });

  it.each([
    ['behind a caller bar', { callerBar: 'account-owner' } as Partial<HttpSurface>],
    ['without its sentences', { accountOwnerCopy: undefined } as Partial<HttpSurface>],
  ])('is refused at compose %s', (_label, http) => {
    const surface = { stepUp: { kind: 'hold', recheck: 'account-owner' }, ...http };
    expect(() => assertStepUpHold(write(picking, surface as Partial<HttpSurface>))).toThrow(
      /rechecks the owner/
    );
  });

  it('is still refused as a plain hold with no caller bar', () => {
    expect(() => assertStepUpHold(write(picking, { stepUp: { kind: 'hold' } }))).toThrow(
      /caller bar/
    );
  });
});

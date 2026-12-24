/**
 * A hold that decides on the request (DOR-4978, mount gap `stepup-request`): `when` and the
 * statement see the call's request facts and may wait on a lookup; with no request a hold that
 * reads it holds the call without asking; a confirming call meets `when` again, with its own
 * request, before the confirmation is spent. Driven through `registry.invoke` with made-up
 * capabilities.
 */
import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { noopLogger } from '@dorkos/shared/logger';

import {
  composeRegistry,
  personConfirmedHash,
  StepUpRequired,
  type CapabilityRequestFacts,
  type CapabilityStepUpHold,
  type HoldCall,
} from '../index.js';
import {
  CapabilityToolError,
  defineCapability,
  HoldForConfirmation,
  type CapabilityDefinition,
  type CapabilityDeps,
} from '../capability-definition.js';
import { hashApprovalInput } from '../../approvals/approval-input-hash.js';

/** A request's facts, with only the one a hold here reads. */
const requestFrom = (fromNetwork: boolean) => ({ fromNetwork }) as CapabilityRequestFacts;

const NOT_HERE = { code: 'NOT_FROM_NETWORK', error: 'Do this at this computer.' };

/** A made-up setting held for "Confirm it's you", its hold handed in. */
function held(
  id: string,
  stepUpHold: CapabilityStepUpHold<{ raise: boolean }>,
  invoke: () => Promise<{ ran: boolean }> = async () => ({ ran: true })
): CapabilityDefinition {
  return defineCapability({
    id: `testhold.${id}`,
    title: 'Change a made-up setting',
    description: 'A made-up setting behind "Confirm it’s you".',
    tier: 'act',
    area: null,
    areaNote: 'a made-up setting',
    input: z.object({ raise: z.boolean() }),
    output: z.object({ ran: z.boolean() }),
    surfaces: {
      http: {
        method: 'post',
        path: `/api/testhold/${id}`,
        stepUp: { subject: 'remote access', kind: 'setting' },
      },
    },
    stepUpHold,
    invoke,
  }) as CapabilityDefinition;
}

const STATEMENT = { target: 'made-up', input: { mode: 'up' }, reason: 'Raise a made-up setting.' };

/** A hold on a raise, refused outright from the network. */
const raiseHold = (seen: HoldCall[]) => ({
  action: 'remote-access.mode' as const,
  readsRequest: true as const,
  when: async ({ raise }: { raise: boolean }, _deps: CapabilityDeps, call: HoldCall) => {
    seen.push(call);
    if (raise && call.request!.fromNetwork) throw new CapabilityToolError(NOT_HERE);
    return raise;
  },
  statement: async (_deps: CapabilityDeps, _input: unknown, call: HoldCall) => {
    seen.push(call);
    return STATEMENT;
  },
});

function registryOf(...capabilities: CapabilityDefinition[]) {
  return composeRegistry([{ name: 'testhold', capabilities }], { logger: noopLogger });
}

/** The confirmation the mount mints once a held call's password passed. */
const confirmationFor = (id: string, input: unknown) =>
  personConfirmedHash(`testhold.${id}`, hashApprovalInput(input));

describe('a hold that reads the request', () => {
  it('hands when and the statement the request facts, and waits on them', async () => {
    const seen: HoldCall[] = [];
    const registry = registryOf(held('raise', raiseHold(seen)));
    const request = requestFrom(false);
    await expect(
      registry.invoke('testhold.raise', { raise: true }, { request })
    ).rejects.toBeInstanceOf(StepUpRequired);
    expect(seen.map((call) => call.request)).toEqual([request, request]);
    await expect(registry.invoke('testhold.raise', { raise: false }, { request })).resolves.toEqual(
      { ran: true }
    );
  });

  it('holds a call with no request without asking when (MCP, in-process)', async () => {
    const when = vi.fn(async () => false);
    const registry = registryOf(
      held('blind', { ...raiseHold([]), when }),
      held('plain', { action: 'remote-access.mode', when, statement: () => STATEMENT })
    );
    await expect(registry.invoke('testhold.blind', { raise: false })).rejects.toBeInstanceOf(
      StepUpRequired
    );
    expect(when).not.toHaveBeenCalled();
    // A hold that reads no request still asks.
    await expect(registry.invoke('testhold.plain', { raise: false })).resolves.toEqual({
      ran: true,
    });
    expect(when).toHaveBeenCalledOnce();
  });

  it('refuses a confirm the confirming request fails, and spends nothing', async () => {
    const ran = vi.fn(async () => ({ ran: true }));
    const registry = registryOf(held('raise', raiseHold([]), ran));
    const input = { raise: true };
    const confirmed = confirmationFor('raise', input);
    await expect(
      registry.invoke('testhold.raise', input, { request: requestFrom(true), confirmed })
    ).rejects.toMatchObject({ payload: NOT_HERE });
    expect(ran).not.toHaveBeenCalled();
    // Unspent: the same confirmation from this computer runs the call, once.
    await expect(
      registry.invoke('testhold.raise', input, { request: requestFrom(false), confirmed })
    ).resolves.toEqual({ ran: true });
    await expect(
      registry.invoke('testhold.raise', input, { request: requestFrom(false), confirmed })
    ).rejects.toBeInstanceOf(StepUpRequired);
    expect(ran).toHaveBeenCalledOnce();
  });

  it('runs a confirmed call its hold no longer holds: the person confirmed it', async () => {
    const ran = vi.fn(async () => ({ ran: true }));
    const registry = registryOf(held('raise', raiseHold([]), ran));
    const input = { raise: false };
    await expect(
      registry.invoke('testhold.raise', input, {
        request: requestFrom(true),
        confirmed: confirmationFor('raise', input),
      })
    ).resolves.toEqual({ ran: true });
  });

  it('takes no confirmation when it has no request to check it against', async () => {
    const ran = vi.fn(async () => ({ ran: true }));
    const registry = registryOf(held('raise', raiseHold([]), ran));
    const input = { raise: false };
    await expect(
      registry.invoke('testhold.raise', input, { confirmed: confirmationFor('raise', input) })
    ).rejects.toBeInstanceOf(StepUpRequired);
    expect(ran).not.toHaveBeenCalled();
  });

  it('runs nothing for a call that ended while the hold looked something up', async () => {
    const ran = vi.fn(async () => ({ ran: true }));
    const ended = new AbortController();
    const registry = registryOf(
      held(
        'slow',
        {
          action: 'remote-access.mode',
          when: async () => {
            ended.abort();
            await Promise.resolve();
            return false;
          },
          statement: () => STATEMENT,
        },
        ran
      )
    );
    await expect(
      registry.invoke('testhold.slow', { raise: false }, { signal: ended.signal })
    ).rejects.toThrow();
    expect(ran).not.toHaveBeenCalled();
  });

  it('builds a try-first hold from a statement that waits', async () => {
    const registry = registryOf(
      held(
        'tries',
        {
          action: 'remote-access.mode',
          tryFirst: true,
          when: async () => false,
          statement: async () => STATEMENT,
        },
        async () => {
          throw new HoldForConfirmation();
        }
      )
    );
    const refusal = await registry.invoke('testhold.tries', { raise: true }).catch((err) => err);
    expect(refusal).toBeInstanceOf(StepUpRequired);
    expect((refusal as StepUpRequired).statement).toEqual(STATEMENT);
  });

  it('refuses at compose a hold that reads the request on a capability with no HTTP surface', () => {
    const capability = held('raise', raiseHold([]));
    expect(() => registryOf({ ...capability, surfaces: {} })).toThrow(/reads the request/);
  });
});

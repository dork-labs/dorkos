/**
 * The space in a call (spec `member-checks` §5.2, M8, V5): `registry.invoke` sets
 * the space on every call from the one builder, so the handler and its preflight
 * see the builder's space whatever the caller supplied, and a named space that
 * cannot be resolved is refused `404 space_name_not_found`, never answered as private.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import type { SpaceInCall } from '@dorkos/shared/permissions';
import {
  CapabilityToolError,
  composeRegistry,
  defineCapability,
  type CapabilityInvocationContext,
} from '../../index.js';
import { toolRefusalProblem } from '../../../../../routes/capability-refusals.js';
import { createCapabilityAuthorityBinding } from '../../../../connectors/principal/capability-authority-binding.js';
import { deps } from './registry.fixtures.js';
import { setMemberDirectory } from '../../../member-checks/member-directory.js';

const seen: { step: string; space: SpaceInCall | undefined }[] = [];
const authorityBinding = createCapabilityAuthorityBinding({
  digest: 'authority-example',
  ownerKind: 'local_install',
  ownerId: 'install-example',
  agentId: 'agent-example',
  sessionId: 'session-example',
  connectionId: 'connection-example',
  operationRevisionId: 'revision-example',
});

afterEach(() => {
  seen.length = 0;
  setMemberDirectory(undefined);
});

/** A capability that records the space its preflight and handler were given. */
const probe = defineCapability({
  id: 'probe.space',
  title: 'Probe space',
  description: 'Records the space it was called in.',
  tier: 'observe',
  area: null,
  input: z.object({ space: z.string().optional() }),
  output: z.object({ ok: z.boolean() }),
  surfaces: {},
  preflight: async (_deps, _input, context) => {
    seen.push({ step: 'preflight', space: context.space });
    return { authorityBinding };
  },
  invoke: async (_deps, _input, context) => {
    seen.push({ step: 'invoke', space: context.space });
    return { ok: true };
  },
});

const domain = { name: 'probe', capabilities: [probe] };
const ANOTHER: SpaceInCall = { ref: 'dork:space:01JAAAAAAAAAAAAAAAAAAAAAAA', private: false };

describe('registry.invoke sets the space', () => {
  it('V5: gives the builder space to the preflight and the handler, with or without a context', async () => {
    // Purpose: fails if any call reached a handler without the server-set space.
    const registry = composeRegistry([domain], deps);
    await registry.invoke('probe.space', {});
    await registry.invoke('probe.space', {}, {});
    expect(seen).toEqual([
      { step: 'preflight', space: { private: true } },
      { step: 'invoke', space: { private: true } },
      { step: 'preflight', space: { private: true } },
      { step: 'invoke', space: { private: true } },
    ]);
  });

  it('V5: drops a space the caller put on the context, and reads none from the input', async () => {
    // Purpose: fails if a caller could choose the space a capability acts in, through the
    // context (preflight included) or a field of its own input.
    const registry = composeRegistry([domain], deps);
    const supplied = { space: ANOTHER } as CapabilityInvocationContext;
    await registry.invoke('probe.space', { space: ANOTHER.ref }, supplied);
    expect(seen).toEqual([
      { step: 'preflight', space: { private: true } },
      { step: 'invoke', space: { private: true } },
    ]);
  });

  it('V5: refuses a named space that cannot be resolved, 404 space_name_not_found, before anything runs', async () => {
    // Purpose: fails if an unresolved team space were answered as the private space, or
    // reached a preflight or handler.
    const registry = composeRegistry([domain], deps, undefined, () => null);
    const refusal = await registry.invoke('probe.space', {}).catch((err: unknown) => err);
    expect(refusal).toBeInstanceOf(CapabilityToolError);
    const problem = toolRefusalProblem((refusal as CapabilityToolError).payload);
    expect({ code: problem.code, status: problem.status, detail: problem.detail }).toEqual({
      code: 'space_name_not_found',
      status: 404,
      detail: 'No space uses that address there.',
    });
    expect(seen).toEqual([]);
  });

  it('passes the builder space unchanged when it names one', async () => {
    // Purpose: fails if invoke rewrote what the builder answered.
    // A space that is not private meets the member gate (G5), which lets a member through;
    // the directory here answers the Owner member, so the call reaches the handler.
    setMemberDirectory({
      memberOf: () => ({ kind: 'person', level: 'owner' }),
      ownerAccountOf: () => null,
      hasOwnerAccount: () => true,
      loginOn: () => true,
      resolveMember: () => ({
        member: { kind: 'person', level: 'owner' },
        actsAs: { operator: true },
      }),
    });
    const registry = composeRegistry([domain], deps, undefined, () => ANOTHER);
    await registry.invoke('probe.space', {}, { space: { private: true } });
    expect(seen.map((s) => s.space)).toEqual([ANOTHER, ANOTHER]);
  });
});

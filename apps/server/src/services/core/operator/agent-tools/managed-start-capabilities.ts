/** Internal host-control protocol over the ordinary spin-off action. */
import { z } from 'zod';
import {
  CapabilityToolError,
  defineCapability,
  type CapabilityDeps,
  type CapabilityDomain,
} from '../../capabilities/capability-definition.js';
import type { CapabilityHandlerContext } from '../../capabilities/registry.js';
import type { PreparedStartOwner } from '../../../conversations/chat-messages/spin-off/prepared-start-owner.js';
import { PreparedInput, prepareRegisteredSpinOff } from './prepare-spin-off.js';

import { chatStartSpinOffToolsDomain } from './start-spin-off-capability.js';

declare module '../../capabilities/capability-definition.js' {
  interface CapabilityDeps {
    /** The local conversation owner. Absent on servers that cannot prepare starts. */
    preparedStarts?: PreparedStartOwner;
  }
}

const version = z.literal(1);
const key = {
  v: version,
  sessionId: z.uuid(),
  leaseId: z.uuid(),
};
const lease = z.strictObject({ ...key, leaseSecret: z.string().regex(/^[A-Za-z0-9_-]{43}$/) });
const receipt = z.strictObject({
  ...key,
  state: z.enum([
    'prepared',
    'releasing',
    'released',
    'refused',
    'canceled',
    'uncertain',
    'expired',
  ]),
  acceptedMessageId: z.string().optional(),
});
const missing = () =>
  new CapabilityToolError({ code: 'SESSION_NOT_FOUND', error: 'No chat with that id.' });
const area = {
  area: null,
  areaNote:
    'Only the existing spin-off action authorizes work. A lease can only settle that exact request.',
} as const;

function http(path: string, method: 'get' | 'post' = 'post') {
  return {
    http: {
      method,
      path: '/api/runtime-control/' + path,
      stability: 'internal' as const,
      noStore: true as const,
    },
  };
}

const controls = {
  release: { title: 'Send the approved first message once', path: 'releases' },
  cancel: { title: 'Cancel a chat that has not started', path: 'cancellations' },
  status: { title: 'Read the outcome of a prepared chat', path: 'status' },
} as const;

/**
 * Creates internal REST declarations. The original spin-off action decides whether work
 * may begin. No MCP surface or generic invocation may receive or redeem a lease.
 */
function managedStartDomain(): CapabilityDomain {
  // Only the own REST path receives this binding. An external start has no parent turn,
  // even when the same process credential currently names a chat.
  const caller = (deps: CapabilityDeps, context: CapabilityHandlerContext) => {
    const { preparedStarts: starts, registry } = deps;
    if (!starts || !registry) throw missing();
    const identity = context.identity;
    if (
      context.callerBinding &&
      context.caller?.kind === 'agent' &&
      identity &&
      !identity.inactive
    ) {
      const owner = {
        id: context.caller.agentId,
        path: identity.agentPath,
        binding: context.callerBinding(),
      };
      if (starts.canPrepare(owner)) return { owner, identity, starts, registry };
    }
    throw new CapabilityToolError({
      code: 'AGENT_IDENTITY_UNVERIFIED',
      error: 'This request needs a registered agent.',
    });
  };
  const availability = z.strictObject({
    v: version,
    preparedStart: z.strictObject({ version, sameChatId: z.literal(true), ttlSeconds: z.int() }),
  });
  function control(operation: keyof typeof controls) {
    const { title, path } = controls[operation];
    return defineCapability({
      id: `runtime-control.${operation}`,
      title,
      description: title + ' for the agent that prepared it.',
      tier: operation === 'status' ? 'observe' : 'act',
      ...area,
      input: lease,
      output: receipt,
      surfaces: http('starts/{leaseId}/' + path),
      invoke: async (deps, input, context) => {
        const { owner, starts } = caller(deps, context);
        const state = await starts[operation](owner, input, context.signal);
        if (state.state === 'missing') throw missing();
        return {
          v: 1 as const,
          sessionId: state.sessionId,
          leaseId: state.leaseId,
          state: state.state,
          ...(state.acceptedMessageId ? { acceptedMessageId: state.acceptedMessageId } : {}),
        };
      },
    });
  }
  return {
    name: 'runtime-control',
    capabilities: [
      defineCapability({
        id: 'runtime-control.capabilities',
        title: 'Check whether a chat can be prepared',
        description: 'Check the supported version and time to release a prepared chat.',
        tier: 'observe',
        ...area,
        input: z.strictObject({}),
        output: availability,
        surfaces: http('capabilities', 'get'),
        invoke: async (deps, _input, context) => {
          const { starts } = caller(deps, context);
          return {
            v: 1 as const,
            preparedStart: {
              version: 1 as const,
              sameChatId: true as const,
              ttlSeconds: starts.admissionSeconds,
            },
          };
        },
      }),
      defineCapability({
        id: 'runtime-control.prepare',
        title: 'Prepare a spin-off chat',
        description: 'Ask to start a chat and wait before sending its first message.',
        tier: 'act',
        ...area,
        forwardsApproval: true,
        input: PreparedInput,
        output: lease.extend({ expiresAt: z.int() }),
        surfaces: http('starts'),
        invoke: async (deps, input, context) => {
          const { starts, registry, owner, identity } = caller(deps, context);
          const prepared = await prepareRegisteredSpinOff(
            registry,
            starts,
            {
              owner,
              identity,
              approvalToken: context.approvalToken,
              retryChannel: context.retryChannel,
              signal: context.signal,
            },
            input
          );
          const status = starts.status(owner, prepared);
          if (status.state !== 'prepared') throw missing();
          return { v: 1 as const, ...prepared, expiresAt: status.admissionExpiresAt };
        },
      }),
      control('release'),
      control('cancel'),
      control('status'),
    ],
  };
}

/** The ordinary action always exists. The host controls need a live local owner. */
export function spinOffDomains(includeControls: boolean): CapabilityDomain[] {
  return includeControls
    ? [chatStartSpinOffToolsDomain, managedStartDomain()]
    : [chatStartSpinOffToolsDomain];
}

/** Private continuation of one gated spin-off. No new tool or input field. */
import { AsyncLocalStorage } from 'node:async_hooks';
import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';
import { SessionStartInputShape } from '../../../../lib/session-start/input.js';
import type { AgentIdentity } from '../../agent-identity/index.js';
import type { CapabilityHandlerContext, CapabilityRegistry } from '../../capabilities/registry.js';
import type {
  ApprovedPreparedStart,
  PreparedStartAgent,
  PreparedStartKey,
  PreparedStartOwner,
} from '../../../conversations/chat-messages/spin-off/prepared-start-owner.js';

/** Registry identity of the ordinary and privately prepared spin-off. */
export const SPIN_OFF_ID = 'chat.start_spin_off';
/** The managed start accepts only the ordinary spin-off fields. */
export const PreparedInput = z.strictObject(SessionStartInputShape);
type Continuation = (
  context: CapabilityHandlerContext,
  input: unknown
) => {
  byPerson: boolean;
  accept(approved: ApprovedPreparedStart, agentId: string): string | undefined;
};
const preparing = new AsyncLocalStorage<Continuation>();

/** Called only inside this capability's authorized handler. */
export function preparationOf(context: CapabilityHandlerContext, input: unknown) {
  return preparing.getStore()?.(context, input);
}

/** Keep the lease reference out of the registry response, which is also a public tool result. */
export async function prepareRegisteredSpinOff(
  registry: CapabilityRegistry,
  starts: PreparedStartOwner,
  caller: {
    owner: PreparedStartAgent;
    identity: AgentIdentity;
    approvalToken?: string;
    retryChannel?: CapabilityHandlerContext['retryChannel'];
    signal?: AbortSignal;
  },
  raw: unknown
): Promise<PreparedStartKey> {
  const { identity, approvalToken } = caller;
  const owner = { ...caller.owner };
  const signal = AbortSignal.any(caller.signal ? [caller.signal] : []);
  if (
    identity.inactive ||
    identity.agentPath !== owner.path ||
    signal.aborted ||
    !starts.canPrepare(owner)
  )
    throw new Error('Chat preparation unavailable.');
  const input = PreparedInput.parse(raw);
  let key: PreparedStartKey | undefined;
  let used = false;
  const continueStart: Continuation = (context, parsed) => {
    if (
      used ||
      context.signal !== signal ||
      context.identity !== identity ||
      context.trusted ||
      context.sessionId ||
      !isDeepStrictEqual(input, parsed)
    )
      throw new Error('Unexpected chat preparation.');
    used = true;
    return {
      byPerson: context.approval?.via === 'approval',
      accept(approved, agentId) {
        if (
          key ||
          signal.aborted ||
          agentId !== owner.id ||
          identity.inactive ||
          identity.agentPath !== owner.path
        )
          return;
        key = starts.prepare(owner, approved) ?? undefined;
        return key?.sessionId;
      },
    };
  };
  try {
    await preparing.run(continueStart, () =>
      registry.invoke(SPIN_OFF_ID, input, {
        identity,
        agentIdentityPresented: true,
        signal,
        ...(caller.retryChannel ? { retryChannel: caller.retryChannel } : {}),
        ...(approvalToken ? { approvalToken } : {}),
      })
    );
    if (!key || signal.aborted) throw new Error('Chat preparation unavailable.');
    return key;
  } catch (error) {
    if (key) starts.cancel(owner, key);
    throw error;
  }
}

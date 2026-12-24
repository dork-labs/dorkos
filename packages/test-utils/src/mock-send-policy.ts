/**
 * The send-policy slice of the mock Transport (DOR-5314).
 *
 * @module test-utils/mock-send-policy
 */
import { vi } from 'vitest';
import { DEFAULT_AGENT_SEND_POLICY } from '@dorkos/shared/send-policy-schemas';
import type { Transport } from '@dorkos/shared/transport';

/** The send-policy methods of the Transport port. */
type SendPolicyMethods = Pick<Transport, 'getAgentSendPolicy' | 'setAgentSendPolicy'>;

/** Mock send-policy methods: every agent reads the default policy; a write echoes it back. */
export function sendPolicyTransportMocks(): SendPolicyMethods {
  return {
    getAgentSendPolicy: vi.fn(async (agentId: string) => ({
      agentId,
      policy: DEFAULT_AGENT_SEND_POLICY,
      isDefault: true,
      updatedAt: null,
    })),
    setAgentSendPolicy: vi.fn(async (agentId, policy) => ({
      agentId,
      policy,
      isDefault: false,
      updatedAt: new Date(0).toISOString(),
    })),
  };
}

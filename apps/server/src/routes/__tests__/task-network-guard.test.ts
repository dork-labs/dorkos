import { describe, expect, it } from 'vitest';
import type { RequestFacts } from '../../http/request-facts.js';
import { NOT_FROM_NETWORK } from '../../services/core/auth/sessions/network-level.js';
import { NETWORK_RAISE_REFUSAL } from '../../services/core/auth/sessions/network-raise-guard.js';
import { networkScheduleRefusal } from '../task-network-guard.js';

const NETWORK_CALLER: RequestFacts = {
  headers: { host: '192.168.1.20:4243' },
  peerAddress: '192.168.1.31',
  forwardedAddress: '192.168.1.31',
  connectionEncrypted: false,
  ingress: 'wifi',
  user: undefined,
  agentIdentity: undefined,
  method: 'PATCH',
};

describe('networkScheduleRefusal', () => {
  it('refuses applied task rules but allows an empty rule list on a Default schedule', () => {
    const existing = { permissionMode: 'default' as const, runtime: 'claude-code' };

    expect(
      networkScheduleRefusal(NETWORK_CALLER, { approvedAllow: ['Bash(ls /tmp)'] }, existing)
    ).toEqual({ error: NETWORK_RAISE_REFUSAL, code: NOT_FROM_NETWORK });
    expect(networkScheduleRefusal(NETWORK_CALLER, { approvedAllow: [] }, existing)).toBeUndefined();
  });
});

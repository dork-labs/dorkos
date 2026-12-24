/**
 * W9 part 2 (spec `space-computer-contract` §6.2): the empty-turn report wraps
 * only a runtime that runs turns here. A forwarding runtime runs none, so it is
 * not wrapped: the computer that runs its chats' turns reports their silence.
 * The pause hold's own unwrapping is C17's.
 *
 * @vitest-environment node
 */
import { describe, expect, it } from 'vitest';
import { FakeAgentRuntime } from '@dorkos/test-utils';
import {
  ForwardingRuntime,
  type ForwardingRuntimeDeps,
} from '../../hub-relay/forwarding-runtime/forwarding-runtime.js';
import { reportEmptyTurns } from '../report-empty-turns.js';

/** A forwarding runtime for one made-up computer: only its type is read here. */
function forwarding(): ForwardingRuntime {
  return new ForwardingRuntime({
    hostId: '01JZHOSTSTUDIOMAC000000000',
    runtimeType: 'claude-code',
    computerName: () => 'Studio Mac',
  } as ForwardingRuntimeDeps);
}

describe('the empty-turn report', () => {
  it('leaves a forwarding runtime as it is', () => {
    const remote = forwarding();
    expect(reportEmptyTurns(remote)).toBe(remote);
  });

  it('still wraps a runtime that runs turns here', () => {
    const local = new FakeAgentRuntime('claude-code');
    expect(reportEmptyTurns(local)).not.toBe(local);
  });
});

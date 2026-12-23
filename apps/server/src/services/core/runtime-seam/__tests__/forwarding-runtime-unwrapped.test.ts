/**
 * W9 part 2 (spec `space-computer-contract` §6.2): the pause hold and the
 * empty-turn report wrap only a runtime that runs turns here. A forwarding
 * runtime runs none, so neither wraps it: its chats' turns are started,
 * stopped and paused through the turn port, on the computer that runs them.
 *
 * @vitest-environment node
 */
import { describe, expect, it } from 'vitest';
import { FakeAgentRuntime } from '@dorkos/test-utils';
import {
  ForwardingRuntime,
  type ForwardingRuntimeDeps,
} from '../../hub-relay/forwarding-runtime/forwarding-runtime.js';
import { holdPausedAgents } from '../../../mesh/pause/hold-paused-turns.js';
import { reportEmptyTurns } from '../report-empty-turns.js';

/** A forwarding runtime for one made-up computer: only its type is read here. */
function forwarding(): ForwardingRuntime {
  return new ForwardingRuntime({
    hostId: '01JZHOSTSTUDIOMAC000000000',
    runtimeType: 'claude-code',
    computerName: () => 'Studio Mac',
  } as ForwardingRuntimeDeps);
}

describe.each([
  ['the pause hold', holdPausedAgents],
  ['the empty-turn report', reportEmptyTurns],
])('%s', (_name, decorate) => {
  it('leaves a forwarding runtime as it is', () => {
    const remote = forwarding();
    expect(decorate(remote)).toBe(remote);
  });

  it('still wraps a runtime that runs turns here', () => {
    const local = new FakeAgentRuntime('claude-code');
    expect(decorate(local)).not.toBe(local);
  });
});

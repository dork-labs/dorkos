import { describe, expect, it } from 'vitest';
import { createServerPrincipal } from '../../../principal/server-principal.js';
import { OWNER, useExecutionBrokerHarness } from './execution-broker.fixtures.js';

/**
 * DOR-5727: a token asked for in one turn must still match the same call in a later turn of the
 * same chat. Each turn gets its own runtime binding, so the binding id cannot be part of what the
 * approval is tied to.
 */
describe('connected-app approval digest across turns', () => {
  const h = useExecutionBrokerHarness();

  function turn(bindingId: string, canonicalSessionId = 'session-a') {
    return createServerPrincipal({
      kind: 'runtime',
      owner: OWNER,
      bindingId,
      runtime: 'claude-code',
      canonicalSessionId,
      agentId: 'agent-a',
      agentPath: '/agents/agent-a',
      canonicalCwd: '/agents/agent-a',
    });
  }

  async function digestFor(bindingId: string, target = h.target, sessionId = 'session-a') {
    const prepared = await h.authorization.prepare({
      capabilityId: 'connectors.execute_write',
      target,
      principal: turn(bindingId, sessionId),
    });
    return prepared.authorityBinding.approvalScope.digest;
  }

  it('gives the same digest for the same call in a later turn of the same chat', async () => {
    expect(await digestFor('binding-turn-2')).toBe(await digestFor('binding-turn-1'));
  });

  it('still gives a different digest in another chat of the same agent', async () => {
    expect(await digestFor('binding-turn-1', h.target, 'session-b')).not.toBe(
      await digestFor('binding-turn-1')
    );
  });

  it('still gives a different digest when the arguments change', async () => {
    const changed = { ...h.target, arguments: { message: 'a different note' } };
    expect(await digestFor('binding-turn-1', changed)).not.toBe(await digestFor('binding-turn-1'));
  });
});

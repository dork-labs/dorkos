/**
 * The one send resolver (spec `send-to-an-agent` §5.1 and §5.3, DOR-5316).
 */
import { describe, expect, it } from 'vitest';
import { resolveSendTarget, type SendTargetDeps } from '../send-target.js';

const OWL = '01J0000000000000000000000A';
const GONE = '01J0000000000000000000000Z';
const deps: SendTargetDeps = { agentRecord: (id) => (id === OWL ? { id } : undefined) };

describe('resolveSendTarget', () => {
  it.each([
    ['an agent id', OWL],
    ['a dork:agent: reference', `dork:agent:${OWL}`],
  ])('answers the agent for %s', async (_label, to) => {
    expect(await resolveSendTarget(deps, to)).toEqual({ ok: true, agentId: OWL });
  });

  it.each([
    ['an id no agent has', GONE],
    ['a reference to an id no agent has', `dork:agent:${GONE}`],
    ['a string that is no name', 'owl please'],
    ['a dork: string that is neither a reference nor an address', 'dork:'],
  ])('answers not found for %s', async (_label, to) => {
    expect(await resolveSendTarget(deps, to)).toEqual({ ok: false, reason: 'not-found' });
  });

  it('refuses a reference of another kind as not an agent', async () => {
    expect(await resolveSendTarget(deps, `dork:chat:${OWL}`)).toEqual({
      ok: false,
      reason: 'not-an-agent',
      kind: 'chat',
    });
  });

  it('answers a well-formed address as not supported yet', async () => {
    expect(await resolveSendTarget(deps, 'dork:acme/owl/launch')).toEqual({
      ok: false,
      reason: 'address-unsupported',
    });
  });

  it('answers a refused caller exactly as a missing agent, and asks only about a real one', async () => {
    const asked: string[] = [];
    const refuse = (id: string) => {
      asked.push(id);
      return false;
    };
    const refused = await resolveSendTarget(deps, OWL, refuse);
    const missing = await resolveSendTarget(deps, GONE, refuse);
    expect(refused).toEqual(missing);
    expect(asked).toEqual([OWL]);
  });
});

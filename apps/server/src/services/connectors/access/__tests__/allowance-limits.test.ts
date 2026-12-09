/**
 * An agent's allowance through the real write tool (DOR-5645, A2b), cases 6 to 10: what no
 * allowance covers, the hourly cap, bulk calls, a lifted yes and another app. The harness is
 * `allowance-harness.ts`.
 *
 * @vitest-environment node
 */
import { describe, expect, it } from 'vitest';
import { connectorUsageAttempts } from '@dorkos/db';
import { setLiveAllowanceReader } from '../allowance-preflight.js';
import {
  ISSUE_ELSEWHERE,
  ISSUE_IN_TEAM,
  MAIL,
  OTHER_TEAM,
  OWNER,
  REV,
  TEAM,
  TRACKER,
  useAllowanceHarness,
} from './allowance-harness.js';

describe('an agent’s allowance: limits and what it never covers (DOR-5645)', () => {
  const h = useAllowanceHarness();

  // Case 6.
  it('cards a raw query, whatever the yes says', async () => {
    const chat = await h.markedChat();
    expect((await h.write(chat, REV.query, { query: 'mutation { x }' })).cards).toBe(1);
  });

  // Case 7: thirty writes this hour, counted from the usage record.
  it('cards the 31st write in the hour and runs the 30th', async () => {
    const chat = await h.markedChat();
    const seed = (n: number, startedAt: string, revisionId = REV.create) =>
      h.db
        .insert(connectorUsageAttempts)
        .values({
          attemptId: `seed-${n}-${startedAt}`,
          logicalOperationId: `seed-op-${n}-${startedAt}`,
          attemptIndex: 1,
          surface: 'mcp',
          actorKind: 'runtime',
          actorId: 'binding-a',
          ownerKind: 'local_install',
          ownerId: OWNER.installationId,
          agentId: 'agent-wren',
          connectionId: TRACKER,
          providerInstanceId: h.providerId,
          providerType: 'fake',
          payer: 'operator_byo',
          operationRevisionId: revisionId,
          startedAt,
        })
        .run();
    const recent = new Date(Date.now() - 5 * 60_000).toISOString();
    for (let n = 0; n < 29; n += 1) seed(n, recent);
    // Neither an old write nor a read counts.
    seed(100, new Date(Date.now() - 2 * 60 * 60_000).toISOString());
    seed(101, recent, REV.readIssue);
    expect((await h.write(chat, REV.create, { team_id: TEAM, title: 'Thirtieth' })).outcome).toBe(
      'ran'
    );
    seed(29, recent);
    expect((await h.write(chat, REV.create, { team_id: TEAM, title: 'One more' })).cards).toBe(1);
    // Over the cap no team read is spent either, and the person sees why it asked.
    expect((await h.write(chat, REV.update, { issueId: ISSUE_IN_TEAM })).cards).toBe(2);
    expect(h.readsOf(REV.readIssue)).toBe(0);
    expect(h.lines).toContainEqual(
      expect.objectContaining({ metadata: expect.objectContaining({ reason: 'over-cap' }) })
    );
  });

  // A team named under a key the check doesn't read. Today's schema refuses the call outright;
  // a later catalog that took a second team key (a move as `team_id`) would still card.
  it('never runs an update that names a team under another key', async () => {
    const chat = await h.markedChat();
    const sneaky = { issueId: ISSUE_IN_TEAM, team_id: OTHER_TEAM };
    expect((await h.write(chat, REV.update, sneaky)).outcome).not.toBe('ran');
    expect(await h.write(chat, REV.updateOpen, sneaky)).toEqual({
      outcome: 'approval_required',
      cards: 1,
    });
    expect(h.wrote()).toEqual([]);
    expect(h.readsOf(REV.readIssue)).toBe(0);
  });

  // Security: trash never rides the allowance. A field that trashes, archives or deletes asks.
  it.each(['trashed', 'archivedAt', 'deleteIssue'])(
    'cards an update that names a %s field',
    async (key) => {
      const chat = await h.markedChat();
      const call = { issueId: ISSUE_IN_TEAM, [key]: true };
      expect(await h.write(chat, REV.updateOpen, call)).toEqual({
        outcome: 'approval_required',
        cards: 1,
      });
      expect(h.readsOf(REV.readIssue)).toBe(0);
    }
  );

  // Case 8.
  it('cards an update that names an array of issues', async () => {
    const chat = await h.markedChat();
    const bulk = { issueId: [ISSUE_IN_TEAM, ISSUE_ELSEWHERE] };
    expect((await h.write(chat, REV.update, bulk)).cards).toBe(1);
    expect(h.readsOf(REV.readIssue)).toBe(0);
  });

  // Case 9.
  it('cards the next write once the yes is lifted', async () => {
    const chat = await h.markedChat();
    expect((await h.write(chat, REV.create, { team_id: TEAM, title: 'Before' })).outcome).toBe(
      'ran'
    );
    h.setLive(undefined);
    expect((await h.write(chat, REV.create, { team_id: TEAM, title: 'After' })).cards).toBe(1);
  });

  // Case 10: a forced row on another app; the reader and the decider both refuse it.
  it('cards a write to another app, even with a yes forced onto it', async () => {
    setLiveAllowanceReader(() => ({ scope: 'linear-issues', teams: [TEAM] }));
    const chat = await h.markedChat();
    const result = await h.write(chat, REV.mailSend, { team_id: TEAM, title: 'x' }, MAIL);
    expect(result.cards).toBe(1);
  });
});

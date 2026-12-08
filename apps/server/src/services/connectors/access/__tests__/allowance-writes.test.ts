/**
 * An agent's allowance through the real write tool (DOR-5645, A2b), cases 1 to 5 and the pre-read:
 * who may skip the card, which teams a write touches, and how the team is read. The harness is
 * `allowance-harness.ts`.
 *
 * @vitest-environment node
 */
import { describe, expect, it } from 'vitest';
import { connectionOperationGrants, eq } from '@dorkos/db';
import { readSourcesOf } from '../../../core/turn-power/live-outsider-turns.js';
import type { AllowanceChainOrigin } from '../../../core/prompts/agent-allowance.js';
import {
  COMMENT,
  ISSUE_ELSEWHERE,
  ISSUE_IN_TEAM,
  OTHER_TEAM,
  PLANTED,
  REV,
  TEAM,
  TRACKER,
  useAllowanceHarness,
} from './allowance-harness.js';

describe('an agent’s allowance through the write tool (DOR-5645)', () => {
  const h = useAllowanceHarness();

  // Case 1.
  it('runs a create in an allowed team with no card and one Activity line', async () => {
    const chat = await h.markedChat();
    expect(await h.write(chat, REV.create, { team_id: TEAM, title: 'Water the garden' })).toEqual({
      outcome: 'ran',
      cards: 0,
    });
    expect(h.lines.filter((line) => line.eventType === 'agent.allowance_write')).toHaveLength(1);
    expect(h.readsOf(REV.readIssue)).toBe(0);
  });

  // Case 2: the default reader answers unknown; a stranger's chain asks too.
  it.each<AllowanceChainOrigin>(['unknown', 'stranger'])('cards a %s chain', async (origin) => {
    const chat = await h.markedChat(origin);
    const result = await h.write(chat, REV.create, { team_id: TEAM, title: 'Water the garden' });
    expect(result.cards).toBe(1);
    expect(h.wrote()).toEqual([]);
    // A write that will ask anyway spends no team read.
    expect((await h.write(chat, REV.update, { issueId: ISSUE_IN_TEAM })).cards).toBe(2);
    expect(h.readsOf(REV.readIssue)).toBe(0);
  });

  // Case 3: no yes for this agent, or one for another connection.
  it('cards an agent with no yes', async () => {
    h.setLive(undefined);
    const chat = await h.markedChat();
    expect((await h.write(chat, REV.create, { team_id: TEAM, title: 'Prune' })).cards).toBe(1);
  });

  // Case 4.
  it('cards a create in a team the yes does not name', async () => {
    const chat = await h.markedChat();
    expect((await h.write(chat, REV.create, { team_id: OTHER_TEAM, title: 'Prune' })).cards).toBe(
      1
    );
  });

  it('runs an update in an allowed team, reading its team first', async () => {
    const chat = await h.markedChat();
    const result = await h.write(chat, REV.update, { issueId: ISSUE_IN_TEAM, title: 'Pruned' });
    expect(result.outcome).toBe('ran');
    expect(h.readsOf(REV.readIssue)).toBe(1);
  });

  it('cards an update that moves the issue into a team the yes does not name', async () => {
    const chat = await h.markedChat();
    const move = { issueId: ISSUE_IN_TEAM, teamId: OTHER_TEAM };
    expect((await h.write(chat, REV.update, move)).cards).toBe(1);
  });

  it('cards an update of an issue in a team the yes does not name', async () => {
    const chat = await h.markedChat();
    expect((await h.write(chat, REV.update, { issueId: ISSUE_ELSEWHERE })).cards).toBe(1);
  });

  // Case 5.
  it('cards an update whose issue read fails', async () => {
    h.setReadsFail(true);
    const chat = await h.markedChat();
    expect((await h.write(chat, REV.update, { issueId: ISSUE_IN_TEAM })).cards).toBe(1);
  });

  it('runs a comment edit through comment, then issue, then team', async () => {
    const chat = await h.markedChat();
    const result = await h.write(chat, REV.editComment, { comment_id: COMMENT, body: 'Ripe.' });
    expect(result.outcome).toBe('ran');
    expect([h.readsOf(REV.readComment), h.readsOf(REV.readIssue)]).toEqual([1, 1]);
  });

  it('cards a comment edit whose comment names no issue it can read', async () => {
    const chat = await h.markedChat();
    const result = await h.write(chat, REV.editComment, { comment_id: 'comment-gone', body: 'x' });
    expect(result.cards).toBe(1);
  });

  it('cards a comment edit whose reads fail', async () => {
    h.setReadsFail(true);
    const chat = await h.markedChat();
    expect((await h.write(chat, REV.editComment, { comment_id: COMMENT, body: 'x' })).cards).toBe(
      1
    );
  });

  // Security: the pre-read runs only under the agent's own read access.
  it('cards an update when the agent has no read grant for the team check', async () => {
    h.db
      .delete(connectionOperationGrants)
      .where(eq(connectionOperationGrants.operationRevisionId, REV.readIssue))
      .run();
    const chat = await h.markedChat();
    expect((await h.write(chat, REV.update, { issueId: ISSUE_IN_TEAM })).cards).toBe(1);
    expect(h.readsOf(REV.readIssue)).toBe(0);
  });

  // Security: the pre-read never reaches the agent and never marks the turn. A read through the
  // write tool would add a `connector` source; the write's own return is marked as before.
  it('keeps the pre-read out of the turn: no app-read mark, no text handed back', async () => {
    const chat = await h.markedChat();
    const result = await h.write(chat, REV.update, { issueId: ISSUE_IN_TEAM });
    expect(result.outcome).toBe('ran');
    expect(h.readsOf(REV.readIssue)).toBe(1);
    // The write adds its own connection's source; that the pre-read adds none is shown on a write
    // that asks (`allowance-switch-on.test.ts`, a read of another Linear account).
    expect(readSourcesOf(chat)).toEqual([{ kind: 'connector', connectionId: TRACKER }]);
    expect(JSON.stringify(h.lines)).not.toContain(PLANTED);
  });
});

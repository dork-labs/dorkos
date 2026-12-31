/**
 * The rule that lets an agent the owner made write issues and comments in the team's own tracker
 * with no card, and the Activity line each such write leaves.
 *
 * @vitest-environment node
 */
import { describe, expect, it } from 'vitest';
import { AGENT_ALLOWANCE_WRITE_OPERATIONS } from '@dorkos/shared/connector-agent-allowance-schemas';
import {
  TEAM_ISSUE_WRITES,
  teamIssueWriteLine,
  teamIssueWriteWhy,
  type TeamIssueWriteFacts,
  type TeamIssueWriteRecord,
} from '../team-issue-writes.js';

const facts = (over: Partial<TeamIssueWriteFacts> = {}): TeamIssueWriteFacts => ({
  actionId: 'connectors.execute_write',
  toolkit: 'linear',
  slug: 'LINEAR_UPDATE_ISSUE',
  classification: 'write',
  argumentNames: [],
  ownerMade: true,
  personCanAnswer: true,
  ownerConfirmed: true,
  chainOrigin: 'team',
  approvedThisTurn: false,
  synced: false,
  sourcesSaved: true,
  ...over,
});

describe('teamIssueWriteWhy', () => {
  it('covers the same four issue and comment writes the per-agent yes covers', () => {
    expect(Object.keys(TEAM_ISSUE_WRITES)).toEqual(['linear']);
    expect(Object.keys(TEAM_ISSUE_WRITES.linear!).sort()).toEqual(
      [...AGENT_ALLOWANCE_WRITE_OPERATIONS].sort()
    );
    for (const slug of AGENT_ALLOWANCE_WRITE_OPERATIONS) {
      expect(teamIssueWriteWhy(facts({ slug })), slug).toBe('allowed');
    }
  });

  it.each<[string, Partial<TeamIssueWriteFacts>, string]>([
    ['a delete', { slug: 'LINEAR_DELETE_LINEAR_ISSUE' }, 'not-covered'],
    ['an archive', { slug: 'LINEAR_ARCHIVE_ISSUE' }, 'not-covered'],
    ['a name every object has', { slug: 'constructor' }, 'not-covered'],
    ['another app', { toolkit: 'slack' }, 'not-covered'],
    ['the destructive tool', { actionId: 'connectors.execute_destructive' }, 'not-covered'],
    ['a destructive class', { classification: 'destructive' }, 'not-covered'],
    ['a trash argument', { argumentNames: ['issueId', 'trashed'] }, 'unlisted-argument'],
    ['an argument the app adds later', { argumentNames: ['subscriberIds'] }, 'unlisted-argument'],
    ['another operation’s argument', { argumentNames: ['team_id'] }, 'unlisted-argument'],
    ['an agent the owner did not make', { ownerMade: false }, 'not-owner-made'],
    ['an unread maker', { ownerMade: undefined }, 'not-owner-made'],
    ['nobody to ask', { personCanAnswer: false }, 'nobody-to-ask'],
    ['no confirmation', { ownerConfirmed: undefined }, 'not-confirmed'],
    ['a synced issue', { synced: true }, 'synced'],
    ['an unread sync state', { synced: undefined }, 'sync-unknown'],
    ['sources not saved', { sourcesSaved: false }, 'sources-not-saved'],
  ])('asks for %s', (_label, over, why) => {
    expect(teamIssueWriteWhy(facts(over))).toBe(why);
  });

  it('takes every argument the operation lists, moves included', () => {
    const argumentNames = ['issueId', 'title', 'teamId', 'labelIds', 'stateId'];
    expect(teamIssueWriteWhy(facts({ argumentNames }))).toBe('allowed');
  });

  it.each(AGENT_ALLOWANCE_WRITE_OPERATIONS)('asks for %s with no sync answer', (slug) => {
    expect(teamIssueWriteWhy(facts({ slug, synced: undefined }))).toBe('sync-unknown');
  });

  it('asks once per turn for a chain it cannot place, and every time for a stranger', () => {
    expect(teamIssueWriteWhy(facts({ chainOrigin: 'unknown' }))).toBe('unplaced-chain');
    const yes = { approvedThisTurn: true };
    expect(teamIssueWriteWhy(facts({ chainOrigin: 'unknown', ...yes }))).toBe('allowed');
    expect(teamIssueWriteWhy(facts({ chainOrigin: 'stranger', ...yes }))).toBe('stranger-chain');
  });
});

describe('teamIssueWriteLine', () => {
  const record = (over: Partial<TeamIssueWriteRecord> = {}): TeamIssueWriteRecord => ({
    agentName: 'Wren',
    toolkit: 'linear',
    slug: 'LINEAR_UPDATE_ISSUE',
    issue: 'AUR-12',
    argumentNames: ['issueId', 'title'],
    sources: ['shell-network:github.com', 'web:example.com'],
    outcome: 'success',
    ...over,
  });

  it('names the agent, the issue, the fields, the sources and what happened', () => {
    expect(teamIssueWriteLine(record())).toEqual({
      summary: 'Wren changed AUR-12 without asking',
      metadata: {
        operation: 'LINEAR_UPDATE_ISSUE',
        issue: 'AUR-12',
        fields: ['title'],
        sources: ['shell-network:github.com', 'web:example.com'],
        outcome: 'success',
      },
    });
  });

  it('says a new comment was added and a new issue created', () => {
    const comment = teamIssueWriteLine(record({ slug: 'LINEAR_CREATE_LINEAR_COMMENT' }));
    expect(comment?.summary).toBe('Wren added a comment on AUR-12 without asking');
    const issue = teamIssueWriteLine(record({ slug: 'LINEAR_CREATE_LINEAR_ISSUE' }));
    expect(issue?.summary).toBe('Wren created AUR-12 without asking');
  });

  it.each([
    ['failed', 'Wren tried to write AUR-12 without asking, and it failed'],
    ['cancelled', 'Wren may have changed AUR-12 without asking: the change was stopped partway'],
    ['unknown', 'Wren may have changed AUR-12 without asking: no answer came back'],
  ] as const)('says so when the write ended as %s', (outcome, summary) => {
    expect(teamIssueWriteLine(record({ outcome }))).toMatchObject({
      summary,
      metadata: { outcome },
    });
  });

  it('never repeats a name an agent made up, and shows a missing source set as unknown', () => {
    const line = teamIssueWriteLine(
      record({ issue: 'see evil.example', argumentNames: ['made up'], sources: undefined })
    );
    expect(line?.summary).toBe('Wren changed an issue without asking');
    expect(line?.metadata).toMatchObject({ fields: [], sources: ['unknown'] });
    expect(JSON.stringify(line)).not.toMatch(/evil|made up/);
  });
});

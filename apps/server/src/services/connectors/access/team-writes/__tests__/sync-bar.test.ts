/**
 * When a connection's saved answers are enough for its team-writes switch, and the one record of
 * getting there. All ids are made up.
 *
 * @vitest-environment node
 */
import { describe, expect, it } from 'vitest';
import { activityEvents } from '@dorkos/db';
import { ActivityService } from '../../../../record/activity/activity-service.js';
import { MAIL, TRACKER, useAllowanceHarness } from '../../__tests__/allowance-harness.js';
import { readSyncBar, recordSyncBarMet, syncBarOf, type SyncBarRow } from '../sync-bar.js';
import { idOf, LATE, saveCleanRows, saveIssue } from './sync-rows.fixtures.js';

const row = (n: number, over: Partial<SyncBarRow> = {}): SyncBarRow => ({
  kind: 'issue',
  subjectId: idOf(n),
  state: 'not-synced',
  detail: 'empty',
  pullRequestLinked: true,
  ...over,
});
const team = (n: number, over: Partial<SyncBarRow> = {}) =>
  row(n, { kind: 'team', pullRequestLinked: false, ...over });
const issues = (count: number) => Array.from({ length: count }, (_, n) => row(n + 1));
const PENDING = { state: 'cant-tell', detail: 'PENDING' } as const;
const SYNCED = { state: 'synced', detail: 'jira' } as const;

describe('syncBarOf', () => {
  it('is met by 20 linked issues and a team, all of them clean', () => {
    expect(syncBarOf([...issues(20), row(21, { pullRequestLinked: false }), team(900)])).toEqual({
      met: true,
      linkedIssues: 20,
      linkedIssuesNeeded: 20,
      cleanTeams: 1,
      teams: 1,
      unanswered: 0,
      started: true,
      synced: 0,
      syncedWith: [],
    });
  });

  it.each<[string, SyncBarRow[], object]>([
    ['19 linked issues', [...issues(19), team(900)], { linkedIssues: 19 }],
    [
      'a 20th issue with no pull request',
      [...issues(19), row(20, { pullRequestLinked: false }), team(900)],
      { linkedIssues: 19 },
    ],
    [
      'a 20th issue known only by its short name',
      [...issues(19), row(20, { subjectId: 'GAR-12' }), team(900)],
      { linkedIssues: 19 },
    ],
    [
      'two synced issues',
      [...issues(20), row(21, SYNCED), row(22, { ...SYNCED, pullRequestLinked: false }), team(900)],
      { synced: 2, syncedWith: ['jira'] },
    ],
    ['a synced team', [...issues(20), team(900), team(901, SYNCED)], { synced: 1, cleanTeams: 1 }],
    [
      'an issue that can’t be told',
      [...issues(20), row(21, { state: 'cant-tell', detail: 'GRAPHQL_ERROR' }), team(900)],
      { unanswered: 1 },
    ],
    [
      'a team still waiting for its answer',
      [...issues(20), team(900), team(901, PENDING)],
      { unanswered: 1, cleanTeams: 1, teams: 2 },
    ],
    ['no team at all', issues(20), { linkedIssues: 20, teams: 0 }],
    ['nothing saved', [], { linkedIssues: 0, started: false }],
    ['only rows never asked about', [row(1, PENDING)], { unanswered: 1, started: false }],
  ])('is not met by %s', (_what, rows, counts) => {
    expect(syncBarOf(rows)).toMatchObject({ met: false, ...counts });
  });
});

describe('one connection’s bar', () => {
  const h = useAllowanceHarness();
  const lines = () => h.db.select().from(activityEvents).all();

  it('counts only its own answers', () => {
    saveCleanRows(h.db, MAIL, 20);
    saveCleanRows(h.db, TRACKER, 19);
    expect(readSyncBar(h.db, MAIL).met).toBe(true);
    expect(readSyncBar(h.db, TRACKER).met).toBe(false);
    saveIssue(h.db, TRACKER, 20, LATE);
    expect(readSyncBar(h.db, MAIL).met).toBe(true);
  });

  it('is recorded once when two checks finish together', async () => {
    const deps = { db: h.db, activity: new ActivityService(h.db) };
    const both = () =>
      Promise.all([recordSyncBarMet(deps, TRACKER), recordSyncBarMet(deps, TRACKER)]);
    saveCleanRows(h.db, TRACKER, 19);
    await both();
    expect(lines()).toEqual([]);
    saveCleanRows(h.db, TRACKER, 20);
    await both();
    expect(lines()).toHaveLength(1);
  });
});

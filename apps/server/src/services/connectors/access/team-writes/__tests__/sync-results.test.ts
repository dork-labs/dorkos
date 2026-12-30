/**
 * The saved answers about where issues are synced, over a real database, and the query that gets
 * one, through the real query authorization and broker over a scripted Linear. All ids are made up.
 *
 * @vitest-environment node
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { sessionReadOutsideText } from '../../../../core/turn-power/live-outsider-turns.js';
import { markRunningTurnOutsider } from '../../../../core/turn-power/turn-levels.js';
import { AGENT, MAIL, TRACKER, useAllowanceHarness } from '../../__tests__/allowance-harness.js';
import type { SyncAnswer, SyncSubject } from '../sync-answers.js';
import { readSyncResult } from '../sync-check.js';
import { syncResultStore, type SyncResultStore } from '../sync-results-store.js';

const ISSUE_ID = '11111111-1111-4111-8111-aaaaaaaaaaaa';
const TEAM_ID = '44444444-4444-4444-8444-444444444444';
const ISSUE: SyncSubject = { kind: 'issue', id: ISSUE_ID };
const TEAM: SyncSubject = { kind: 'team', id: TEAM_ID };

const CLEAN: SyncAnswer = { state: 'not-synced', list: 'null' };
const SYNCED: SyncAnswer = { state: 'synced', service: 'jira' };
const LATE: SyncAnswer = { state: 'cant-tell', code: 'TIMED_OUT' };

const h = useAllowanceHarness();

describe('the saved results', () => {
  let store: SyncResultStore;
  beforeEach(() => {
    store = syncResultStore(h.db);
  });

  const save = (answer: SyncAnswer, over: object = {}, connectionId = TRACKER) =>
    store.save(connectionId, ISSUE, {
      answer,
      id: ISSUE_ID,
      teamId: undefined,
      pullRequestLinked: false,
      ...over,
    });

  it('keeps a synced answer through every later one', () => {
    save(SYNCED);
    const first = store.read(TRACKER);
    expect(first).toMatchObject([{ state: 'synced', detail: 'jira', attempts: 1 }]);
    save(CLEAN);
    save(LATE);
    store.pending(TRACKER, ISSUE);
    expect(store.read(TRACKER)).toEqual(first);
  });

  it('keeps a not-synced answer through a failed check, and gives it up for a synced one', () => {
    save(CLEAN, { teamId: TEAM_ID, pullRequestLinked: true });
    const first = store.read(TRACKER);
    expect(first).toMatchObject([
      { state: 'not-synced', detail: 'null', teamId: TEAM_ID, pullRequestLinked: true },
    ]);
    save(LATE);
    store.pending(TRACKER, ISSUE);
    expect(store.read(TRACKER)).toEqual(first);
    save(SYNCED);
    expect(store.read(TRACKER)).toMatchObject([{ state: 'synced', teamId: TEAM_ID }]);
  });

  it('shows a check as missing until it is answered, in one row however the id is written', () => {
    store.pending(TRACKER, ISSUE);
    expect(store.read(TRACKER)).toMatchObject([
      { state: 'cant-tell', detail: 'PENDING', attempts: 0, checkedAt: null },
    ]);
    save(LATE);
    expect(store.read(TRACKER)).toMatchObject([{ detail: 'TIMED_OUT', attempts: 1 }]);
    store.save(
      TRACKER,
      { kind: 'issue', id: ISSUE_ID.toUpperCase() },
      { answer: CLEAN, id: ISSUE_ID, teamId: undefined, pullRequestLinked: true }
    );
    expect(store.read(TRACKER)).toMatchObject([
      { subjectId: ISSUE_ID, state: 'not-synced', attempts: 2, checkedAt: expect.any(String) },
    ]);
  });

  it('keeps each connection’s rows apart', () => {
    save(SYNCED);
    save(CLEAN, {}, MAIL);
    store.pending(MAIL, TEAM);
    expect(store.read(TRACKER)).toMatchObject([{ connectionId: TRACKER, state: 'synced' }]);
    expect(store.read(MAIL).map(({ kind, state }) => [kind, state])).toEqual([
      ['issue', 'not-synced'],
      ['team', 'cant-tell'],
    ]);
  });

  it.each<[string, SyncAnswer, SyncAnswer, object]>([
    ['a good answer after a failed one', LATE, CLEAN, { state: 'not-synced', detail: 'null' }],
    ['a good answer after a synced one', SYNCED, CLEAN, { state: 'synced', detail: 'jira' }],
    ['a failed answer that names the id', LATE, LATE, { state: 'cant-tell', detail: 'TIMED_OUT' }],
  ])('moves a short name’s row to Linear’s own id: %s', (_what, first, second, expected) => {
    const named = { kind: 'issue', id: 'gar-12' } as const;
    const result = { id: undefined, teamId: undefined, pullRequestLinked: false };
    store.pending(TRACKER, named);
    store.save(TRACKER, named, { ...result, answer: first });
    expect(store.read(TRACKER)).toMatchObject([{ subjectId: 'GAR-12', attempts: 1 }]);
    store.save(TRACKER, named, { ...result, answer: second, id: ISSUE_ID });
    expect(store.read(TRACKER)).toMatchObject([{ ...expected, subjectId: ISSUE_ID, attempts: 2 }]);
  });

  it('never loosens the row already under Linear’s own id when a short name’s joins it', () => {
    const named = { kind: 'issue', id: 'GAR-12' } as const;
    const joining = { id: ISSUE_ID, teamId: undefined, pullRequestLinked: false };
    save(CLEAN);
    store.pending(TRACKER, named);
    store.save(TRACKER, named, { ...joining, answer: LATE });
    expect(store.read(TRACKER)).toMatchObject([{ subjectId: ISSUE_ID, state: 'not-synced' }]);
    save(SYNCED);
    store.pending(TRACKER, named);
    store.save(TRACKER, named, { ...joining, answer: CLEAN });
    expect(store.read(TRACKER)).toMatchObject([{ subjectId: ISSUE_ID, state: 'synced' }]);
  });

  it.each<SyncSubject>([
    { kind: 'issue', id: 'Water the garden' },
    { kind: 'issue', id: 'GAR' },
    { kind: 'team', id: 'GAR-12' },
    { kind: 'team', id: 'Garden team' },
  ])('refuses an id that is no id or short name: $kind $id', (subject) => {
    expect(store.pending(TRACKER, subject)).toBe(false);
    expect(store.read(TRACKER)).toEqual([]);
  });

  it('throws when the rows can’t be read', () => {
    h.db.$client.exec('DROP TABLE connector_sync_results');
    expect(() => store.read(TRACKER)).toThrow();
  });
});

describe('the query for a result', () => {
  const readAs = (chat: string, asked: SyncSubject) =>
    readSyncResult(
      {
        authorization: h.linear.linearQuery,
        broker: { executeCheckedQuery: h.linear.executeCheckedQuery },
      },
      { principal: h.principalFor(chat), connectionId: TRACKER },
      asked
    );

  it('reads an issue’s team and pull request, and leaves the turn unmarked', async () => {
    h.linear.answer = () => ({
      issue: {
        id: ISSUE_ID,
        identifier: 'GAR-12',
        syncedWith: null,
        team: { id: TEAM_ID },
        attachments: {
          nodes: [{ sourceType: 'github', url: 'https://github.com/aurora/garden/pull/7' }],
        },
      },
    });
    const chat = await h.markedChat('team', null);
    expect(await readAs(chat, { kind: 'issue', id: 'GAR-12' })).toEqual({
      answer: CLEAN,
      id: ISSUE_ID,
      teamId: TEAM_ID,
      pullRequestLinked: true,
    });
    expect(h.linear.sent.map((query) => query.variables)).toEqual([{ id: 'GAR-12' }]);
    expect(h.linear.sent[0]!.document).toContain('attachments(first: 50)');
    expect(sessionReadOutsideText(chat)).toBe(false);
    // The same chat does show a mark, so the line above would have caught one.
    markRunningTurnOutsider(chat, AGENT.agentPath, { kind: 'connector', connectionId: TRACKER });
    expect(sessionReadOutsideText(chat)).toBe(true);
  });

  it('reads a team by its key, and answers a failure with a code', async () => {
    const chat = await h.markedChat('team', null);
    h.linear.answer = () => ({ team: { id: TEAM_ID, key: 'GAR', issues: { nodes: [] } } });
    expect(await readAs(chat, { kind: 'team', id: 'GAR' })).toMatchObject({
      answer: { state: 'not-synced', list: 'empty' },
      id: TEAM_ID,
    });
    h.linear.result = async () => ({
      status: 'error',
      code: 'PROVIDER_REJECTED',
      message: 'zephyr-marmalade',
      retryable: false,
    });
    expect(await readAs(chat, ISSUE)).toEqual({
      answer: { state: 'cant-tell', code: 'PROVIDER_REJECTED' },
      id: undefined,
      teamId: undefined,
      pullRequestLinked: false,
    });
  });
});

/**
 * The quiet checks after an agent's own Linear calls, through the real connector tools, preflight,
 * query authorization and broker, over a scripted Linear. All ids are made up.
 *
 * @vitest-environment node
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { activityEvents, connectionAccessLevels, connections, eq } from '@dorkos/db';
import { readSourcesOf } from '../../../../core/turn-power/live-outsider-turns.js';
import { ActivityService } from '../../../../record/activity/activity-service.js';
import {
  OTHER_TEAM,
  REV,
  TEAM,
  TRACKER,
  useAllowanceHarness,
} from '../../__tests__/allowance-harness.js';
import { setTeamWritesReady } from '../../team-writes-store.js';
import { quietSyncChecks, type QuietCheckBounds, type QuietCheckDeps } from '../quiet-checks.js';
import { syncResultStore } from '../sync-results-store.js';
import { setQuietSyncChecks } from '../team-write-run.js';
import { saveCleanRows } from './sync-rows.fixtures.js';

const TEAM_ID = '44444444-4444-4444-8444-444444444444';
const NEXT_TEAM = '55555555-5555-4555-8555-555555555555';
/** Linear's own ids for the made-up issues. */
const IDS: Record<string, string> = {
  'GAR-12': '11111111-1111-4111-8111-aaaaaaaaaaaa',
  'GAR-13': '22222222-2222-4222-8222-bbbbbbbbbbbb',
  'GAR-14': '33333333-3333-4333-8333-cccccccccccc',
};
const ISSUE_ID = IDS['GAR-12']!;
const NEVER = () => new Promise<never>(() => {});
const GRAPHQL_ERROR = async () => ({
  status: 'success' as const,
  data: { data: null, errors: [{ message: 'zephyr-marmalade' }] },
});

const h = useAllowanceHarness();

/** The issue or team Linear answers with, whichever name it was asked by. */
function answerFor({ variables }: { variables: Record<string, unknown> }) {
  const { id, teamId } = variables;
  if (teamId) return { team: { id: teamId, key: 'GAR', issues: { nodes: [] } } };
  const [identifier, own] = Object.entries(IDS).find((names) => names.includes(id as string))!;
  return {
    issue: {
      id: own,
      identifier,
      syncedWith: [],
      team: { id: TEAM_ID },
      attachments: { nodes: [] },
    },
  };
}

/** Boot's own quiet checks, with no rests between them unless a test says otherwise. */
function wire(
  bounds: Partial<QuietCheckBounds> = {},
  timeoutMs = 5_000,
  activity: QuietCheckDeps['activity'] = new ActivityService(h.db)
) {
  const { linearQuery: authorization, executeCheckedQuery } = h.linear;
  setQuietSyncChecks(
    quietSyncChecks(
      { authorization, broker: { executeCheckedQuery }, db: h.db, activity, timeoutMs },
      { gapMs: 0, retryWaitsMs: [1, 1], ...bounds }
    )
  );
}

const rows = () => syncResultStore(h.db).read(TRACKER);
const asked = () => h.linear.sent.map(({ variables }) => variables.id ?? variables.teamId);
const settled = (id: string) =>
  vi.waitFor(() =>
    expect(rows()).toContainEqual(expect.objectContaining({ subjectId: id, state: 'not-synced' }))
  );

/** One read of an issue from a new chat. */
const readIssue = async (issue: string) =>
  h.read(await h.markedChat('team', null), REV.readIssue, { issue_id: issue });

/** One write from a new chat, which Linear answers with `answer`. */
async function write(rev: string, args: Record<string, unknown>, answer: object = {}) {
  h.setDuringCall(() => ({ status: 'success', data: answer }));
  return h.write(await h.markedChat('team', null), rev, args);
}
const comment = (issueId: string) => write(REV.comment, { issueId, body: 'Done.' });

beforeEach(() => {
  h.linear.answer = answerFor;
  // A person's yes for these teams, so a write still runs once another chat has read the app.
  h.setLive({ teams: [TEAM, OTHER_TEAM] });
  wire();
});
afterEach(() => setTeamWritesReady(undefined));

describe('the agent’s call', () => {
  /** A write and then a read in one chat, and the marks they left. */
  async function callsOf() {
    const chat = await h.markedChat('team', null);
    const wrote = await h.write(chat, REV.comment, { issueId: 'GAR-12', body: 'Done.' });
    const read = await h.read(chat, REV.readIssue, { issue_id: 'GAR-13' });
    return { wrote, read, marks: readSourcesOf(chat) };
  }

  it.each<[string, () => void, number]>([
    ['never answers', () => void (h.linear.result = NEVER), 1],
    ['fails', () => void (h.linear.result = () => Promise.reject(new Error('no'))), 3],
    [
      'throws as it is handed the call',
      () =>
        setQuietSyncChecks({
          note: () => {
            throw new Error('no');
          },
          stop: () => {},
        }),
      0,
    ],
  ])('comes out the same when the check %s', async (_what, arrange, sent) => {
    setQuietSyncChecks(undefined);
    const without = await callsOf();
    expect(without).toMatchObject({ wrote: { outcome: 'ran', cards: 0 }, read: 'ran' });
    expect(without.marks).not.toEqual([]);
    wire();
    arrange();
    expect(await callsOf()).toEqual(without);
    await vi.waitFor(() => expect(h.linear.sent.length).toBeGreaterThanOrEqual(sent));
  });
});

describe('what is asked and saved', () => {
  it('asks once about an issue that was read, however often, and not about its team', async () => {
    await readIssue('GAR-12');
    await settled(ISSUE_ID);
    await readIssue('gar-12');
    await readIssue(ISSUE_ID);
    // Asked after both, so an extra question would show before it.
    await readIssue('GAR-13');
    await settled(IDS['GAR-13']!);
    expect(asked()).toEqual(['GAR-12', 'GAR-13']);
    expect(rows().map((row) => row.subjectId)).toEqual([ISSUE_ID, IDS['GAR-13']]);
  });

  it.each<[string, string, Record<string, unknown>, object, string[]]>([
    [
      'a new issue',
      REV.create,
      { team_id: TEAM_ID, title: 'Water it' },
      { id: ISSUE_ID },
      [ISSUE_ID, TEAM_ID],
    ],
    ['a comment', REV.comment, { issueId: 'GAR-12', body: 'Done.' }, {}, ['GAR-12', TEAM_ID]],
    [
      // Its short name changes with the move, so it is asked about by its id.
      'a move',
      REV.update,
      { issueId: 'GAR-12', teamId: NEXT_TEAM },
      { issue: { id: ISSUE_ID } },
      [ISSUE_ID, NEXT_TEAM, TEAM_ID],
    ],
    [
      'a comment’s edit',
      REV.editComment,
      { comment_id: NEXT_TEAM, body: 'Done.' },
      { comment: { id: NEXT_TEAM, issue: { identifier: 'GAR-12' } } },
      ['GAR-12', TEAM_ID],
    ],
  ])('saves the issue and every team after %s', async (_what, rev, args, answer, expected) => {
    expect(await write(rev, args, answer)).toEqual({ outcome: 'ran', cards: 0 });
    // Saved before anything is asked.
    expect(rows().map((row) => row.detail)).toEqual(rows().map(() => 'PENDING'));
    expect(rows()).not.toEqual([]);
    await settled(ISSUE_ID);
    await settled(TEAM_ID);
    expect(asked()).toEqual(expected);
    expect(rows().every((row) => row.state === 'not-synced')).toBe(true);
  });

  it('counts the team of a write to an issue that was only read before', async () => {
    await readIssue('GAR-12');
    await settled(ISSUE_ID);
    await comment('GAR-12');
    await settled(TEAM_ID);
    expect(asked()).toEqual(['GAR-12', TEAM_ID]);
  });

  it('keeps a failed check under the short name until a later one answers', async () => {
    wire({ restMs: 0 });
    h.linear.result = GRAPHQL_ERROR;
    await comment('GAR-12');
    await vi.waitFor(() =>
      expect(rows()).toMatchObject([
        { subjectId: 'GAR-12', state: 'cant-tell', detail: 'GRAPHQL_ERROR', attempts: 1 },
      ])
    );
    delete h.linear.result;
    await readIssue('GAR-13');
    await settled(ISSUE_ID);
    await settled(TEAM_ID);
    expect(rows().map((row) => row.subjectId)).not.toContain('GAR-12');
    expect(rows()).toContainEqual(expect.objectContaining({ subjectId: ISSUE_ID, attempts: 2 }));
  });
});

describe('what keeps it small', () => {
  it.each<[string, () => void, number, string]>([
    ['three times when no answer comes', () => void (h.linear.result = NEVER), 3, 'TIMED_OUT'],
    [
      'once when Linear answers with an error',
      () => void (h.linear.result = GRAPHQL_ERROR),
      1,
      'GRAPHQL_ERROR',
    ],
  ])('asks %s, then lets the row rest', async (_what, arrange, attempts, detail) => {
    wire({}, 50);
    arrange();
    await readIssue('GAR-12');
    await vi.waitFor(() => expect(rows()).toMatchObject([{ detail, attempts }]));
    delete h.linear.result;
    wire();
    await readIssue('GAR-12');
    await readIssue('GAR-13');
    await settled(IDS['GAR-13']!);
    expect(asked().filter((id) => id === 'GAR-12')).toHaveLength(attempts);
  });

  it('does nothing while the switch is ready, and checks a confirmed one again once it isn’t', async () => {
    h.db
      .update(connections)
      .set({ teamWritesConfirmedAt: '2026-12-24T12:00:00.000Z' })
      .where(eq(connections.id, TRACKER))
      .run();
    setTeamWritesReady(() => true);
    await comment('GAR-12');
    await readIssue('GAR-14');
    expect(rows()).toEqual([]);
    setTeamWritesReady(() => {
      throw new Error('no answer');
    });
    await readIssue('GAR-13');
    await settled(IDS['GAR-13']!);
    expect(asked()).toEqual(['GAR-13']);
  });

  it('does nothing after a write that failed', async () => {
    h.setDuringCall(() => ({ status: 'error', code: 'E', message: 'no' }));
    await h.write(await h.markedChat('team', null), REV.comment, { issueId: 'GAR-12', body: 'x' });
    expect(h.wrote()).toHaveLength(1);
    expect(rows()).toEqual([]);
  });

  it('keeps a write’s row when the queue is full', async () => {
    wire({ queued: 1 });
    let release = () => {};
    const open = new Promise<void>((resolve) => (release = resolve));
    h.linear.result = async () => {
      await open;
      return GRAPHQL_ERROR();
    };
    await readIssue('GAR-12');
    await vi.waitFor(() => expect(asked()).toEqual(['GAR-12']));
    await readIssue('GAR-13');
    await comment('GAR-14');
    release();
    await vi.waitFor(() => expect(asked()).toEqual(['GAR-12', 'GAR-13']));
    expect(rows()).toContainEqual(
      expect.objectContaining({ subjectId: 'GAR-14', detail: 'PENDING', attempts: 0 })
    );
  });
});

describe('an agent with no Read level', () => {
  /** Take the agent's level away, keeping its hand-picked actions; the result gives it back. */
  function takeLevel(): () => void {
    const levels = h.db.select().from(connectionAccessLevels).all();
    h.db.delete(connectionAccessLevels).run();
    return () => void h.db.insert(connectionAccessLevels).values(levels).run();
  }
  /** Long enough for a check that was wrongly queued to show. */
  const quietly = () => new Promise((resolve) => setTimeout(resolve, 20));

  it('asks and saves nothing after a read, and leaves the rows there alone', async () => {
    wire({ restMs: 0 });
    h.linear.result = GRAPHQL_ERROR;
    await readIssue('GAR-12');
    await vi.waitFor(() => expect(rows()).toMatchObject([{ detail: 'GRAPHQL_ERROR' }]));
    const before = rows();
    takeLevel();
    await readIssue('GAR-12');
    await readIssue('GAR-13');
    await quietly();
    expect(rows()).toEqual(before);
    expect(asked()).toEqual(['GAR-12']);
  });

  it('leaves a write’s row waiting for the next agent that can read', async () => {
    const giveBack = takeLevel();
    await comment('GAR-12');
    await quietly();
    expect(rows()).toMatchObject([{ subjectId: 'GAR-12', detail: 'PENDING', checkedAt: null }]);
    expect(asked()).toEqual([]);
    giveBack();
    await readIssue('GAR-13');
    await settled(ISSUE_ID);
    await settled(TEAM_ID);
  });

  it('still leaves the team’s row after a write to an issue already answered', async () => {
    await readIssue('GAR-12');
    await settled(ISSUE_ID);
    takeLevel();
    await comment('GAR-12');
    await quietly();
    expect(rows()).toContainEqual(
      expect.objectContaining({ kind: 'team', subjectId: TEAM_ID, detail: 'PENDING' })
    );
    expect(asked()).toEqual(['GAR-12']);
  });

  it('still has the team asked when its write joins another’s open check', async () => {
    let release = () => {};
    const open = new Promise<void>((resolve) => (release = resolve));
    h.linear.result = async () => {
      await open;
      return { status: 'success', data: answerFor(h.linear.sent.at(-1)!) };
    };
    await readIssue('GAR-12');
    await vi.waitFor(() => expect(asked()).toEqual(['GAR-12']));
    const giveBack = takeLevel();
    await comment('GAR-12');
    giveBack();
    release();
    await settled(TEAM_ID);
    expect(asked()).toEqual(['GAR-12', TEAM_ID]);
  });

  it('has the team asked when another agent reads the issue by its other name', async () => {
    const giveBack = takeLevel();
    await comment(ISSUE_ID);
    await quietly();
    expect(rows()).toMatchObject([{ subjectId: ISSUE_ID, detail: 'PENDING' }]);
    giveBack();
    // Only the read's own check, so bringing old rows back can't hide a lost team.
    wire({ triedAgain: 0 });
    await readIssue('GAR-12');
    await settled(ISSUE_ID);
    await settled(TEAM_ID);
    expect(asked()).toEqual(['GAR-12', TEAM_ID]);
  });

  it('is not what the app’s own refusal is: that one is saved and rests', async () => {
    const code = 'CONNECTOR_GRANT_REQUIRED';
    h.linear.result = async () => ({ status: 'error', code, message: 'no', retryable: false });
    await readIssue('GAR-12');
    await vi.waitFor(() => expect(rows()).toMatchObject([{ detail: code, attempts: 1 }]));
  });

  it('is not what a paused account is: a read’s row is still saved', async () => {
    h.setDuringCall(
      () =>
        void h.db
          .update(connections)
          .set({ enabled: false })
          .where(eq(connections.id, TRACKER))
          .run()
    );
    await readIssue('GAR-12');
    await vi.waitFor(() =>
      expect(rows()).toMatchObject([{ subjectId: 'GAR-12', detail: 'CONNECTOR_NOT_EXECUTABLE' }])
    );
  });
});

describe('the first time a connection’s answers are enough', () => {
  const lines = () => h.db.select().from(activityEvents).all();
  const readyAt = () =>
    h.db.select().from(connections).where(eq(connections.id, TRACKER)).get()!.teamWritesReadyAt;

  it('stops asking and leaves one line, tried again when it couldn’t be saved', async () => {
    const real = new ActivityService(h.db);
    const lost = vi.fn(async () => false);
    wire({}, 5_000, { get: (id) => real.get(id), tryEmit: lost });
    saveCleanRows(h.db, TRACKER, 19);
    let release = () => {};
    const open = new Promise<void>((resolve) => (release = resolve));
    const url = 'https://github.com/aurora/garden/pull/7';
    h.linear.result = async () => {
      await open;
      const { issue } = answerFor({ variables: { id: 'GAR-12' } });
      const attachments = { nodes: [{ sourceType: 'github', url }] };
      return { status: 'success', data: { issue: { ...issue, attachments } } };
    };
    await readIssue('GAR-12');
    await vi.waitFor(() => expect(asked()).toEqual(['GAR-12']));
    // Waiting its turn as the last answer needed comes in.
    await readIssue('GAR-13');
    expect(readyAt()).toBeNull();
    release();
    await vi.waitFor(() => expect(lost).toHaveBeenCalledOnce());
    const first = readyAt();
    expect(first).toEqual(expect.any(String));
    expect(lines()).toEqual([]);

    // As after a restart: the next call brings the line back, and later ones add nothing.
    wire();
    await readIssue('GAR-14');
    await vi.waitFor(() => expect(lines()).toHaveLength(1));
    wire();
    await readIssue('GAR-14');
    await comment('GAR-14');
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(lines()).toMatchObject([
      {
        actorType: 'system',
        category: 'permissions',
        eventType: 'connectors.team_writes_ready',
        resourceId: TRACKER,
        summary:
          'Linear (Work) looked clean on 20 issues with linked pull requests and 1 team, so agents’ issue and comment changes can now be allowed without asking',
      },
    ]);
    expect(readyAt()).toBe(first);
    expect(asked()).toEqual(['GAR-12']);
  });
});

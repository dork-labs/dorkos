/**
 * The owner's team-writes switch at both places a write can ask: a runtime's own card
 * (`allowanceSkipsRuntimeCard`) and DorkOS's gate, through the real write tool, preflight and
 * registry. One table of writes that still ask runs at both. Also the record every unasked write
 * leaves. The one card a turn the server can't place gets: `team-issue-writes-whole-turn.test.ts`.
 *
 * @vitest-environment node
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  connectionAccessLevels,
  connections,
  connectorUnaskedWrites,
  connectorUsageAttempts,
  eq,
  type Db,
} from '@dorkos/db';
import type { MessageOpts } from '@dorkos/shared/agent-runtime';
import type { TrustedSource } from '@dorkos/shared/permissions';
import type { ChainOrigin } from '@dorkos/shared/turn-start-carries';
import { setUnaskedWriteStore } from '../../../core/prompts/team-write-records.js';
import { resetTurnYeses } from '../../../core/prompts/team-write-turn-yes.js';
import { setChainOriginDb } from '../../../core/turn-power/chain-origin/origin-records.js';
import {
  isTrustedSource,
  setTrustedSourcesPort,
  trustEndedIds,
} from '../../../core/turn-power/mark-record/trusted-sources.js';
import { allowanceSkipsRuntimeCard } from '../../../runtimes/allowance-card.js';
import {
  resetMarkOutcomes,
  setMarkOutcomeSink,
  settleMarkCard,
  type MarkOutcomeRow,
} from '../../../core/turn-power/mark-record/mark-outcomes.js';
import { sessionReadOutsideText } from '../../../core/turn-power/live-outsider-turns.js';
import { ConnectorAccessQueryService } from '../../execution/access-query-service.js';
import { setTeamWriteSyncCheck } from '../team-write-preflight.js';
import { LATE, saveCleanRows, saveIssue } from '../team-writes/__tests__/sync-rows.fixtures.js';
import { linearSyncCheck } from '../team-writes/sync-check.js';
import { connectedAppFacts } from '../team-writes/unasked-writes-store.js';
import { setTeamWritesReady } from '../team-writes-store.js';
import { AGENT, MAIL, OWNER, REV, TRACKER, useAllowanceHarness } from './allowance-harness.js';
import { steerInto, turn } from './team-write-turns.js';

const CREATE = { team_id: 'team-aurora', title: 'Water the garden' };
const CHANGE = { issueId: 'GAR-12', title: 'Water the garden twice' };
const COMMENT_ON = { issueId: 'GAR-12', body: 'Done.' };
const STORED = { id: 'ts_garden01', addedAt: '2026-12-01T12:00:00.000Z' };

/** What the usage page lists for the owner. */
const usageList = (db: Db) =>
  new ConnectorAccessQueryService(
    db,
    {} as never,
    {} as never,
    {} as never,
    {} as never
  ).listOperatorUsage(OWNER, {}).items;

describe('the team-writes switch at both gates', () => {
  const h = useAllowanceHarness({ realOrigins: true });
  let ownerMade: boolean;
  let trusted: unknown[];
  let synced: () => Promise<boolean | undefined>;

  const confirm = (at: string | null) =>
    h.db
      .update(connections)
      .set({ teamWritesConfirmedAt: at })
      .where(eq(connections.id, TRACKER))
      .run();

  beforeEach(() => {
    ownerMade = true;
    trusted = [];
    synced = async () => false;
    h.setLive(undefined);
    confirm('2026-12-24T12:00:00.000Z');
    setTeamWritesReady(() => true);
    setTeamWriteSyncCheck(() => synced());
    setTrustedSourcesPort({
      ...connectedAppFacts(h.db),
      list: () => trusted,
      ownerMadeAt: () => ownerMade,
    });
    setChainOriginDb(h.db);
  });
  afterEach(() => {
    setTeamWritesReady(undefined);
    setTeamWriteSyncCheck(undefined);
    setTrustedSourcesPort(undefined);
    setChainOriginDb(undefined);
    setUnaskedWriteStore(undefined);
    resetTurnYeses();
    setMarkOutcomeSink(undefined);
    resetMarkOutcomes();
  });

  /** Whether the runtime's own gate would skip its card. */
  const runtimeSkips = (chat: string, operationRevisionId: string, args: object) =>
    allowanceSkipsRuntimeCard(
      h.principalFor(chat),
      'connectors.execute_write',
      { connectionId: TRACKER, operationRevisionId, arguments: args },
      AGENT
    );

  const records = () => h.db.select().from(connectorUnaskedWrites).all();
  const linesOfRule = () => h.lines.filter((line) => line.eventType === 'agent.team_issue_write');

  it.each([
    ['a new issue', REV.create, CREATE],
    ['a changed issue', REV.update, CHANGE],
    ['a comment', REV.comment, COMMENT_ON],
  ])('runs %s with no card, one record and one line', async (_what, rev, args) => {
    const chat = await turn('team');
    expect(await runtimeSkips(chat, rev, args)).toBe(true);
    expect(await h.write(chat, rev, args)).toEqual({ outcome: 'ran', cards: 0 });
    expect(records()).toMatchObject([
      {
        app: 'linear',
        agentId: 'agent-wren',
        agentPath: AGENT.agentPath,
        sessionId: chat,
        target: 'issueId' in args ? 'GAR-12' : null,
        argumentNamesJson: JSON.stringify(Object.keys(args)),
        chainOrigin: 'team',
        originInferred: false,
        sourcesJson: JSON.stringify(['web:example.com']),
        outcome: 'success',
      },
    ]);
    expect(linesOfRule()).toHaveLength(1);
    expect(JSON.stringify([records(), h.lines])).not.toMatch(/garden|Done/);
  });

  it.each<[string, () => void, ChainOrigin?, (readonly [string, object])?]>([
    ['the owner has not confirmed', () => confirm(null)],
    [
      'only writes back is ticked',
      () => {
        confirm(null);
        h.db
          .update(connections)
          .set({ writesBackAttestedAt: '2026-12-01T12:00:00.000Z' })
          .where(eq(connections.id, TRACKER))
          .run();
      },
    ],
    ['the account is not ready', () => setTeamWritesReady(undefined)],
    [
      'the ready check throws',
      () =>
        setTeamWritesReady(() => {
          throw new Error('no answer');
        }),
    ],
    [
      'the call carries an argument that is not listed',
      () => {},
      'team',
      [REV.updateOpen, { ...CHANGE, subscriberIds: ['person-1'] }],
    ],
    ['the owner did not make the agent', () => void (ownerMade = false)],
    ['somebody outside the team started the chain', () => {}, 'stranger'],
    ['the issue is synced', () => void (synced = async () => true)],
    ['nobody can tell whether it is synced', () => setTeamWriteSyncCheck(undefined)],
    [
      'the sync check fails',
      () => void (synced = async () => Promise.reject(new Error('no answer'))),
    ],
    ['no record can be saved', () => setUnaskedWriteStore(undefined)],
  ])('still asks at both when %s', async (_why, arrange, origin = 'team', call) => {
    arrange();
    const [rev, args] = call ?? [REV.update, CHANGE];
    const chat = await turn(origin);
    expect(await runtimeSkips(chat, rev, args)).toBe(false);
    expect(await h.write(chat, rev, args as Record<string, unknown>)).toEqual({
      outcome: 'approval_required',
      cards: 1,
    });
    expect(h.wrote()).toEqual([]);
    expect(records()).toEqual([]);
  });

  it.each([
    ['the account', { kind: 'connection', connectionId: TRACKER }],
    ['the app’s own site', { kind: 'host', host: 'linear.app' }],
  ])('runs with no card while %s is on the trusted list', async (_what, entry) => {
    trusted = [{ ...entry, ...STORED }];
    const chat = await turn('team');
    expect(await runtimeSkips(chat, REV.update, CHANGE)).toBe(true);
    expect(trustEndedIds(trusted as TrustedSource[])).toEqual([]);
    expect(await h.write(chat, REV.update, CHANGE)).toEqual({ outcome: 'ran', cards: 0 });
    expect(records()).toHaveLength(1);
    expect(trustEndedIds(trusted as TrustedSource[])).toEqual([STORED.id]);
  });

  it.each(['team', 'unknown'] as const)(
    'lets nothing through in a run nobody watches (%s)',
    async (origin) => {
      const chat = await turn(origin, { unattended: true } as MessageOpts);
      expect(await runtimeSkips(chat, REV.create, CREATE)).toBe(false);
      expect((await h.write(chat, REV.create, CREATE)).outcome).not.toBe('ran');
      expect(records()).toEqual([]);
    }
  );

  it('asks on DorkOS’s card when the runtime skipped its own and the record then can’t be saved', async () => {
    const chat = await turn('team', {}, false);
    setUnaskedWriteStore({
      open: () => {
        throw new Error('disk full');
      },
      complete: () => {},
      check: () => {},
    });
    expect(await runtimeSkips(chat, REV.create, CREATE)).toBe(true);
    expect(await h.write(chat, REV.create, CREATE)).toMatchObject({ cards: 1 });
    expect(h.wrote()).toEqual([]);
  });

  it('asks on DorkOS’s card when a message joins between the two', async () => {
    const chat = await turn('team', {}, false);
    expect(await runtimeSkips(chat, REV.create, CREATE)).toBe(true);
    steerInto(chat);
    expect(await h.write(chat, REV.create, CREATE)).toMatchObject({ cards: 1 });
    expect(h.wrote()).toEqual([]);
  });

  describe('with the check boot wires, over a scripted Linear', () => {
    const ISSUE = '11111111-1111-4111-8111-111111111111';
    const NOTE = '22222222-2222-4222-8222-222222222222';
    const issue = (over: object = {}) => ({
      id: ISSUE,
      identifier: 'GAR-12',
      syncedWith: [],
      ...over,
    });
    const note = (over: object = {}) => ({
      comment: { id: NOTE, syncedWith: [], externalThread: null, issue: issue(), ...over },
    });
    const EDIT_NOTE = { comment_id: NOTE, body: 'Done.' };
    const MOVE = { ...CHANGE, teamId: CREATE.team_id };
    const team = (...nodes: object[]) => ({
      team: { id: CREATE.team_id, key: 'GAR', issues: { nodes } },
    });
    const SYNCED = { syncedWith: [{ service: 'jira' }] };
    // The outer setup swapped the checks for stand-ins; this puts boot's own back.
    beforeEach(() => {
      h.linear.wireAsBoot();
      saveCleanRows(h.db, TRACKER, 20);
    });

    it.each<[string, string, Record<string, unknown>, object]>([
      ['a change by short name', REV.update, CHANGE, { issue: issue() }],
      ['a change by id', REV.update, { ...CHANGE, issueId: ISSUE }, { issue: issue() }],
      ['a new comment', REV.comment, COMMENT_ON, { issue: issue({ syncedWith: null }) }],
      ['a comment’s edit', REV.editComment, EDIT_NOTE, note()],
      ['a new issue', REV.create, CREATE, team(issue(), issue({ syncedWith: null }))],
      ['a new issue in an empty team', REV.create, CREATE, team()],
      ['a move', REV.update, MOVE, { issue: issue(), ...team(issue()) }],
    ])('lets %s through, and leaves no trace on the turn', async (_what, rev, args, answer) => {
      h.linear.answer = () => answer;
      const chat = await turn('team', {}, false);
      // Read as the write is sent, after both checks: the write's own answer marks the turn.
      let markedByChecks: boolean | undefined;
      h.setDuringCall(() => void (markedByChecks = sessionReadOutsideText(chat)));
      expect(await runtimeSkips(chat, rev, args)).toBe(true);
      expect(await h.write(chat, rev, args)).toEqual({ outcome: 'ran', cards: 0 });
      expect(markedByChecks).toBe(false);
      // One query per gate: each id rides as a variable, never in the document.
      const id = args.issueId ?? args.comment_id;
      const teamId = args.team_id ?? args.teamId;
      const variables = { ...(id ? { id } : {}), ...(teamId ? { teamId } : {}) };
      expect(h.linear.sent.map((query) => query.variables)).toEqual([variables, variables]);
      for (const sent of Object.values(variables)) {
        expect(h.linear.sent[0]!.document).not.toContain(sent);
      }
      expect(h.calls().map((call) => call.capabilityId)).toEqual(['connectors.execute_write']);
      // Both queries are on the usage record, and no list shows them as the agent's.
      const kept = h.db.select().from(connectorUsageAttempts).all();
      expect(kept.map((row) => row.argumentsHash)).toEqual([
        expect.stringMatching(/^dorkos-check:sha256:[0-9a-f]{64}$/),
        expect.stringMatching(/^dorkos-check:sha256:[0-9a-f]{64}$/),
      ]);
      expect(usageList(h.db)).toEqual([]);
    });

    const late = () => new Promise<never>(() => {});
    it.each<[string, () => void, (readonly [string, Record<string, unknown>])?]>([
      [
        'the issue is synced',
        () =>
          void (h.linear.answer = () => ({ issue: issue({ syncedWith: [{ service: 'jira' }] }) })),
      ],
      [
        'the comment’s issue is synced',
        () =>
          void (h.linear.answer = () =>
            note({ issue: issue({ syncedWith: [{ service: 'jira' }] }) })),
        [REV.editComment, EDIT_NOTE],
      ],
      [
        'the comment has an outside thread',
        () => void (h.linear.answer = () => note({ externalThread: { subType: 'slack' } })),
        [REV.editComment, EDIT_NOTE],
      ],
      [
        'another issue comes back',
        () => void (h.linear.answer = () => ({ issue: issue({ identifier: 'GAR-13' }) })),
      ],
      [
        'the query fails',
        () =>
          void (h.linear.result = async () => ({
            status: 'error',
            code: 'PROVIDER_REJECTED',
            message: 'no',
            retryable: false,
          })),
      ],
      ['the provider throws', () => void (h.linear.result = () => Promise.reject(new Error('no')))],
      [
        'the new issue’s team has a synced issue',
        () => void (h.linear.answer = () => team(issue(), issue(SYNCED))),
        [REV.create, CREATE],
      ],
      [
        'the new issue’s team can’t be read',
        () => void (h.linear.result = () => Promise.reject(new Error('no'))),
        [REV.create, CREATE],
      ],
      [
        'the new issue names no team',
        () => void (h.linear.answer = () => team()),
        [REV.createOpen, { title: CREATE.title }],
      ],
      [
        'only the team an issue moves to has a synced issue',
        () => void (h.linear.answer = () => ({ issue: issue(), ...team(issue(SYNCED)) })),
        [REV.update, MOVE],
      ],
      [
        'a move names no usable team',
        () => void (h.linear.answer = () => ({ issue: issue(), ...team() })),
        [REV.update, { ...MOVE, teamId: ' ' }],
      ],
      [
        'no answer comes in time',
        () => {
          h.linear.result = late;
          const { linearQuery: authorization, executeCheckedQuery } = h.linear;
          const broker = { executeCheckedQuery };
          setTeamWriteSyncCheck(linearSyncCheck({ authorization, broker, timeoutMs: 20 }));
        },
      ],
      [
        'a saved answer about the confirmed account can’t tell',
        () => {
          h.linear.answer = () => ({ issue: issue() });
          saveIssue(h.db, TRACKER, 21, LATE);
        },
      ],
      [
        'the saved answers can’t be read',
        () => {
          h.linear.answer = () => ({ issue: issue() });
          h.db.$client.exec('DROP TABLE connector_sync_results');
        },
      ],
      [
        'the agent holds no Read level',
        () => {
          h.linear.answer = () => ({ issue: issue() });
          h.db.delete(connectionAccessLevels).run();
        },
      ],
    ])('asks at both when %s', async (_why, arrange, call) => {
      arrange();
      const [rev, args] = call ?? [REV.update, CHANGE];
      const chat = await turn('team', {}, true);
      expect(await runtimeSkips(chat, rev, args)).toBe(false);
      expect(await h.write(chat, rev, args)).toEqual({ outcome: 'approval_required', cards: 1 });
      expect(h.wrote()).toEqual([]);
    });
  });

  it.each<[string | undefined, () => void, ChainOrigin?]>([
    [undefined, () => confirm(null)],
    [undefined, () => void (ownerMade = false)],
    ['synced', () => void (synced = async () => true)],
    ['sync-unknown', () => setTeamWriteSyncCheck(undefined)],
    ['unplaced-chain', () => {}, 'unknown'],
    // The card says no more than it does for a chain nobody can place; the rows say who.
    ['unplaced-chain', () => {}, 'stranger'],
    ['sources-not-saved', () => setUnaskedWriteStore(undefined)],
  ])(
    'says why on the card’s rows, asked and answered: %s',
    async (why, arrange, origin = 'team') => {
      const rows: MarkOutcomeRow[] = [];
      setMarkOutcomeSink((row) => void rows.push(row));
      arrange();
      const chat = await turn(origin);
      const asked = await h.writeWith(chat, REV.update, CHANGE);
      settleMarkCard(asked.approvalId!, 'denied');
      expect(rows.map((row) => row.outcome)).toEqual(['asked', 'card-denied']);
      for (const row of rows) {
        expect(row).toMatchObject({ startedBy: origin });
        expect((row as { teamWriteWhy?: string }).teamWriteWhy).toBe(why);
      }
    }
  );

  it.each<[string, () => Promise<string>, object]>([
    ['a chain nobody can place', () => turn('unknown'), { startedBy: 'unknown' }],
    [
      'a chat with turns from before the record',
      () => turn('team', {}, true, false),
      { startedBy: 'unknown', unknownForHistory: true },
    ],
    [
      'a turn a schedule started',
      () => turn('unknown', { contextPlace: 'task' }),
      { startedBy: 'unknown', startedAs: 'schedule' },
    ],
    [
      'a card no mark raised',
      () => {
        setUnaskedWriteStore(undefined);
        return turn('team', {}, false);
      },
      { startedBy: 'team', teamWriteWhy: 'sources-not-saved', unmarked: true },
    ],
  ])(
    'names what is behind the card on its rows, and no argument: %s',
    async (_what, run, cause) => {
      const rows: MarkOutcomeRow[] = [];
      setMarkOutcomeSink((row) => void rows.push(row));
      const asked = await h.writeWith(await run(), REV.update, CHANGE);
      settleMarkCard(asked.approvalId!, 'granted');
      expect(rows.map((row) => row.outcome)).toEqual(['asked', 'card-granted']);
      for (const row of rows) {
        // Exactly this and nothing else: no field holds what the write would send.
        expect(row).toEqual({
          kind: 'card',
          agentPath: AGENT.agentPath,
          // The connector's own door names its chat in the principal alone, which no row reads.
          turnId: null,
          markEvents: [],
          action: 'connectors.execute_write',
          approvalId: asked.approvalId,
          outcome: row.outcome,
          app: 'linear',
          operation: 'LINEAR_UPDATE_ISSUE',
          teamWriteWhy: 'unplaced-chain',
          ...cause,
        });
      }
    }
  );

  it('stops trusting the app everywhere once a write is on record', async () => {
    // A second account of the same app, and its own site; the mail account is another app.
    const second = 'connection-second-tracker';
    const row = h.db.select().from(connections).where(eq(connections.id, TRACKER)).get()!;
    h.db
      .insert(connections)
      .values({ ...row, id: second, externalAccountRef: 'account-second' as never })
      .run();
    const reads = () =>
      [
        { kind: 'connector', connectionId: second },
        { kind: 'web', tool: 'WebFetch', host: 'linear.app', soleHost: true },
        { kind: 'connector', connectionId: 'connection-gone' },
        { kind: 'connector', connectionId: MAIL },
      ].map((source) => isTrustedSource(source as never, { agentPath: AGENT.agentPath }));
    const everything = [
      { kind: 'connection', connectionId: second, ...STORED },
      { kind: 'host', host: 'linear.app', ...STORED },
      { kind: 'connection', connectionId: 'connection-gone', ...STORED },
      { kind: 'connection', connectionId: MAIL, ...STORED },
    ];
    trusted = everything;
    expect(reads()).toEqual([true, true, true, true]);
    trusted = [];
    const chat = await turn('team');
    expect((await h.write(chat, REV.create, CREATE)).outcome).toBe('ran');
    trusted = everything;
    expect(reads()).toEqual([false, false, false, true]);
  });

  it.each([
    ['an error from the app', { status: 'error', code: 'E', message: 'no' }, 'failed'],
    ['a timeout', { status: 'outcome_unknown', code: 'T', message: 'no answer' }, 'unknown'],
    ['a cancel', { status: 'cancelled', code: 'C', message: 'stopped' }, 'cancelled'],
    ['a throw', undefined, 'unknown'],
  ])('completes the record after %s', async (_what, answer, outcome) => {
    const chat = await turn('team');
    h.setDuringCall(() => {
      // Saved before the write was sent.
      expect(records()).toMatchObject([{ outcome: null, completedAt: null }]);
      if (!answer) throw new Error('the connection dropped');
      return answer;
    });
    await h.write(chat, REV.update, CHANGE);
    expect(records()).toMatchObject([{ outcome, completedAt: expect.any(String) }]);
    expect(linesOfRule()).toMatchObject([{ metadata: { outcome } }]);
  });
});

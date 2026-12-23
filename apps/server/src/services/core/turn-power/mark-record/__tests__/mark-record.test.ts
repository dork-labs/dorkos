/**
 * The mark record (spec `fewer-asks` §5.1): one `turn.marked` audit row per new distinct mark
 * source per turn, through the real level seam and the real audit log. It records only: what a
 * row says never changes a mark.
 *
 * @vitest-environment node
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createTestDb } from '@dorkos/test-utils/db';
import { auditEvents, type Db } from '@dorkos/db';
import type { AgentRuntime, MessageOpts } from '@dorkos/shared/agent-runtime';
import type { StreamEvent } from '@dorkos/shared/types';
import { CLAUDE_CODE_CAPABILITIES } from '../../../../runtimes/claude-code/runtime-constants.js';
import { setContinuationHoldDb } from '../../continuation-hold.js';
import { carryTurnLevel, markRunningTurnOutsider, recordTurnLevels } from '../../turn-levels.js';
import { resetLiveOutsiderTurns } from '../../live-outsider-turns.js';
import { markSourceFields, resetMarkRecord, setTurnMarkedSink, turnIdOf } from '../mark-record.js';
import { noteBeatStartSources } from '../beat-start-sources.js';
import { noteSpinOffLaunch } from '../start-kind.js';
import { writeTurnMarkedRow } from '../../../../record/audit/turn-marked-rows.js';
import { resetSessionKeys } from '../../../../session/resolution/session-key-registry.js';
import { resetChosenTurns } from '../../full-autonomy.js';
import { AuditLog } from '../../../../record/audit/audit-log.js';
import { AccountIds } from '../../../../record/audit/account-ids.js';
import { initAuditTrail, resetAuditTrail } from '../../../../record/audit/audit-trail.js';
import {
  clearTestHomes,
  registerTestHomes,
} from '../../../agent-identity/__tests__/agent-home-fixture.js';

const WREN = '/agents/wren';
let db: Db;
let auditDb: Db;
let counter = 0;
const fresh = () => `mark-record-${(counter += 1)}`;

/** Run one turn on `sessionId` through the real turn recorder. */
async function turn(sessionId: string, opts?: MessageOpts) {
  const runtime = recordTurnLevels(
    {
      type: 'claude-code',
      getCapabilities: () => CLAUDE_CODE_CAPABILITIES,
      async *sendMessage(): AsyncGenerator<StreamEvent> {
        yield { type: 'done', data: {} } as StreamEvent;
      },
    } as unknown as AgentRuntime,
    () => 'bypassPermissions'
  );
  for await (const _event of runtime.sendMessage(sessionId, 'hi', opts)) {
    // drain
  }
}

/** Every `turn.marked` row, with its mark source parsed. */
function markedRows() {
  return auditDb
    .select()
    .from(auditEvents)
    .all()
    .filter((row) => row.action === 'turn.marked')
    .map((row) => ({
      ...row,
      markSource: (
        JSON.parse(row.change!) as { field: string; after: Record<string, unknown> }[]
      )[0]!.after,
    }));
}

beforeEach(() => {
  db = createTestDb();
  auditDb = createTestDb();
  setContinuationHoldDb(db);
  initAuditTrail({
    log: new AuditLog(auditDb),
    accounts: new AccountIds({ db: auditDb, installId: 'inst-1', readOwnerAccount: () => null }),
  });
  setTurnMarkedSink(writeTurnMarkedRow);
  resetLiveOutsiderTurns();
  resetMarkRecord();
  resetChosenTurns();
  registerTestHomes([WREN]);
});
afterEach(() => {
  setContinuationHoldDb(undefined);
  setTurnMarkedSink(undefined);
  resetAuditTrail();
  resetLiveOutsiderTurns();
  resetMarkRecord();
  resetSessionKeys();
  clearTestHomes();
});

describe('one turn.marked row per new distinct source', () => {
  it('writes one row for forty reads of the same source, and one more for a new source', async () => {
    const chat = fresh();
    await turn(chat, { cwd: WREN });
    const gh = { kind: 'shell-network', tool: 'Bash', verb: 'gh pr', host: 'github.com' } as const;
    for (let i = 0; i < 40; i += 1) markRunningTurnOutsider(chat, WREN, gh);
    markRunningTurnOutsider(chat, WREN, {
      kind: 'connector',
      connectionId: 'conn-1',
      toolkit: 'linear',
    });

    const rows = markedRows();
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({
      operation: 'access',
      outcome: 'ok',
      targetType: 'turn',
      targetId: turnIdOf(chat),
      sessionId: chat,
    });
    expect(rows[0]!.markSource).toEqual({ ...gh, turnId: turnIdOf(chat), effect: 'gates' });
    expect(rows[0]!.summary).toBe(
      "A turn ran gh pr against github.com, so DorkOS can't vouch for what it says next."
    );
    expect(rows[1]!.markSource).toMatchObject({ kind: 'connector', connectionId: 'conn-1' });
  });

  it('writes the same source again on the next turn, under that turn', async () => {
    const chat = fresh();
    await turn(chat, { cwd: WREN });
    markRunningTurnOutsider(chat, WREN, { kind: 'web', tool: 'WebFetch', host: 'example.com' });
    const first = turnIdOf(chat);
    await turn(chat, { cwd: WREN });
    markRunningTurnOutsider(chat, WREN, { kind: 'web', tool: 'WebFetch', host: 'example.com' });

    const webRows = markedRows().filter((row) => row.markSource.kind === 'web');
    expect(webRows.map((row) => row.targetId)).toEqual([first, turnIdOf(chat)]);
    expect(first).not.toBe(turnIdOf(chat));
  });

  it('still writes a row for a session this process sent no turn on, with no turn id', () => {
    const chat = fresh();
    markRunningTurnOutsider(chat, WREN, {
      kind: 'mcp',
      tool: 'mcp__notion__search',
      server: 'notion',
    });

    expect(markedRows()).toHaveLength(1);
    expect(markedRows()[0]!.markSource).toMatchObject({ kind: 'mcp', turnId: null });
  });
});

describe('how a turn started, and marks it inherited', () => {
  it('writes a start row naming a stranger when a Telegram stranger starts the turn', async () => {
    const chat = fresh();
    await turn(chat, { cwd: WREN, turnStarter: 'telegram', carriedMarks: { outsider: true } });

    expect(markedRows().map((row) => row.markSource)).toEqual([
      { kind: 'start', startKind: 'stranger', turnId: turnIdOf(chat), effect: 'gates' },
    ]);
  });

  it('names a marked start it cannot place as unknown, never a guess', async () => {
    const chat = fresh();
    await turn(chat, { cwd: WREN, carriedMarks: { outsider: true } });

    expect(markedRows().map((row) => row.markSource)).toEqual([
      { kind: 'start', startKind: 'unknown', turnId: turnIdOf(chat), effect: 'gates' },
    ]);
  });

  it('names why a heartbeat started marked, a beat from before marks were kept apart', async () => {
    const chat = fresh();
    noteBeatStartSources(chat, [{ kind: 'unknown', reason: 'pre-upgrade-beat-record' }]);
    await turn(chat, { cwd: WREN, contextPlace: 'heartbeat', carriedMarks: { outsider: true } });
    expect(markedRows().map((row) => row.markSource)).toEqual([
      { kind: 'start', startKind: 'heartbeat', turnId: turnIdOf(chat), effect: 'gates' },
      {
        kind: 'unknown',
        reason: 'pre-upgrade-beat-record',
        turnId: turnIdOf(chat),
        effect: 'gates',
      },
    ]);
    expect(markedRows()[1]!.summary).toContain('from before DorkOS kept its mark');
  });

  it('names a spin-off start only from the launch the server noted, never a stranger', async () => {
    const spinOff = fresh();
    noteSpinOffLaunch('launch-1');
    const carried = { cwd: WREN, turnStarter: 'agent', carriedMarks: { outsider: true } } as const;
    await turn(spinOff, { ...carried, messageId: 'launch-1' });
    // The same options with no note, and a stranger's ceiling on a noted launch.
    const unnoted = fresh();
    await turn(unnoted, { ...carried, messageId: 'launch-2' });
    const stranger = fresh();
    noteSpinOffLaunch('launch-3');
    await turn(stranger, {
      ...carried,
      messageId: 'launch-3',
      permissionCeiling: 'runtime-default',
    });

    const kindOf = (chat: string) =>
      markedRows().find((row) => row.markSource.turnId === turnIdOf(chat))?.markSource.startKind;
    expect(kindOf(spinOff)).toBe('spin-off');
    expect(kindOf(unnoted)).toBe('unknown');
    expect(kindOf(stranger)).toBe('stranger');
    expect(markSourceFields({ kind: 'start', startKind: 'spin-off' })).toEqual({
      kind: 'start',
      startKind: 'spin-off',
    });
  });

  it('writes no start row for a turn that started clean', async () => {
    await turn(fresh(), { cwd: WREN });
    expect(markedRows()).toEqual([]);
  });

  it("names a previous turn's read record on the new turn, not the old one", async () => {
    const chat = fresh();
    await turn(chat, { cwd: WREN });
    markRunningTurnOutsider(chat, WREN, { kind: 'web', tool: 'WebSearch' });
    // A turn that is not the owner's clean send keeps the read's mark.
    await turn(chat, { cwd: WREN, turnStarter: 'agent-message' });

    const inherited = markedRows().filter((row) => row.markSource.kind === 'previous-turn');
    expect(inherited.map((row) => row.targetId)).toEqual([turnIdOf(chat)]);
  });

  it('names a mark carried from another conversation as carried', async () => {
    const from = fresh();
    const to = fresh();
    await turn(from, { cwd: WREN });
    markRunningTurnOutsider(from, WREN, { kind: 'web', tool: 'WebFetch' });
    // The carry itself writes the row: nothing else notes the mark here.
    carryTurnLevel(from, to);

    expect(
      markedRows().some((row) => row.sessionId === to && row.markSource.kind === 'carried')
    ).toBe(true);
  });
});

describe('what a row never holds', () => {
  it('drops every field that is not a plain name, so no text, argument, file or address lands', async () => {
    const chat = fresh();
    await turn(chat, { cwd: WREN });
    const secret = 'sk-live-abcdef0123456789';
    markRunningTurnOutsider(chat, WREN, {
      kind: 'shell-network',
      tool: `Bash ${secret}`,
      verb: `curl -H "Authorization: Bearer ${secret}"`,
      host: 'https://api.example.com/v1/users?token=abc',
      repo: '../../../etc/passwd',
    });
    markRunningTurnOutsider(chat, WREN, {
      kind: 'file-place',
      tool: 'Read',
      place: '/tmp/salary-review.txt' as 'temp',
    });

    const stored = JSON.stringify(auditDb.select().from(auditEvents).all());
    for (const leaked of [secret, 'Authorization', 'api.example.com/v1', 'passwd', 'salary']) {
      expect(stored).not.toContain(leaked);
    }
    expect(markedRows().map((row) => row.markSource.kind)).toEqual(['shell-network', 'file-place']);
  });

  it('keeps a read of the own folder in a temp folder as that place, so it can be counted', async () => {
    const chat = fresh();
    await turn(chat, { cwd: WREN });
    markRunningTurnOutsider(chat, WREN, {
      kind: 'file-place',
      tool: 'Read',
      place: 'own-folder-in-temp',
    });
    expect(markedRows().at(-1)?.markSource).toMatchObject({ place: 'own-folder-in-temp' });
  });

  it('keeps names that fit, lower-casing a host', () => {
    expect(markSourceFields({ kind: 'web', tool: 'WebFetch', host: 'Docs.Example.COM' })).toEqual({
      kind: 'web',
      tool: 'WebFetch',
      host: 'docs.example.com',
    });
  });
});

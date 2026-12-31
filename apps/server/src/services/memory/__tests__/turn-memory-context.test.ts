/**
 * One `turn.memory_context` row per turn start (spec `fewer-asks` W4): how many memory lines were
 * stamped as outside words and how many pending edits waited, as counts, through the real turn
 * recorder, the real sink and a real audit log.
 *
 * @vitest-environment node
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createTestDb } from '@dorkos/test-utils/db';
import { auditEvents, type Db } from '@dorkos/db';
import type { AgentRuntime } from '@dorkos/shared/agent-runtime';
import type { StreamEvent } from '@dorkos/shared/types';
import { markRunningTurnOutsider, recordTurnLevels } from '../../core/turn-power/turn-levels.js';
import { resetLiveOutsiderTurns } from '../../core/turn-power/live-outsider-turns.js';
import { writeTurnMarkedRow } from '../../record/audit/turn-marked-rows.js';
import { resetChosenTurns } from '../../core/turn-power/full-autonomy.js';
import {
  resetMarkRecord,
  setTurnMarkedSink,
  setTurnStartedSink,
  type TurnStarted,
} from '../../core/turn-power/mark-record/mark-record.js';
import { AuditLog } from '../../record/audit/audit-log.js';
import { AccountIds } from '../../record/audit/account-ids.js';
import { initAuditTrail, resetAuditTrail } from '../../record/audit/audit-trail.js';
import {
  clearTestHomes,
  registerTestHomes,
} from '../../core/agent-identity/__tests__/agent-home-fixture.js';
import { CLAUDE_CODE_CAPABILITIES } from '../../runtimes/claude-code/runtime-constants.js';
import { writeTurnMemoryContext } from '../../../startup/records/memory-context-port.js';
import { getMemoryProvider, resetMemoryProvider } from '../index.js';

const OUT = "while reading words DorkOS can't vouch for";
const MEMORY = [
  '## Notes',
  '',
  '- the operator ships on Fridays (noted in a direct chat, 2026-12-01)',
  `- a visitor said the build server moved (noted in #lobby, ${OUT}, 2026-12-02)`,
  `- the lobby kiosk is new (noted in a direct chat, ${OUT}, 2026-12-03)`,
  '',
].join('\n');
const PENDING = [
  '---',
  'name: pending-edits',
  'description: "Waiting edits"',
  '---',
  `- {"id":"pe-0000abcd","action":"remove","old":"ships on","marks":[]} (noted in #lobby, ${OUT}, 2026-12-02)`,
  '',
].join('\n');

let root: string;
let agentPath: string;
let auditDb: Db;
let counter = 0;
let writes: Promise<void>[] = [];

const dork = (...parts: string[]) => path.join(agentPath, '.dork', ...parts);

/** Run one turn through the real turn recorder, in the agent's home, and wait for its row. */
async function turn(sessionId = `memory-context-${(counter += 1)}`): Promise<string> {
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
  for await (const _event of runtime.sendMessage(sessionId, 'hi', { cwd: agentPath })) {
    // drain
  }
  await Promise.all(writes);
  return sessionId;
}

/** Every `turn.memory_context` row, its change parsed. */
function rows() {
  return auditDb
    .select()
    .from(auditEvents)
    .all()
    .filter((row) => row.action === 'turn.memory_context')
    .map((row) => ({
      ...row,
      source: JSON.parse(row.source) as { sessionId?: string; turnId?: string },
      after: (JSON.parse(row.change!) as { after: Record<string, unknown> }[])[0]!.after,
    }));
}

beforeEach(async () => {
  resetMemoryProvider();
  resetChosenTurns();
  resetMarkRecord();
  root = await mkdtemp(path.join(os.tmpdir(), 'dorkos-memory-context-'));
  agentPath = path.join(root, 'agents', 'wren');
  await mkdir(dork('memory'), { recursive: true });
  vi.stubEnv('DORK_HOME', path.join(root, 'dork-home'));
  auditDb = createTestDb();
  initAuditTrail({
    log: new AuditLog(auditDb),
    accounts: new AccountIds({ db: auditDb, installId: 'inst-1', readOwnerAccount: () => null }),
  });
  registerTestHomes([agentPath]);
  writes = [];
  setTurnStartedSink((started) => {
    writes.push(writeTurnMemoryContext(started));
  });
});

afterEach(async () => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  setTurnStartedSink(undefined);
  setTurnMarkedSink(undefined);
  resetLiveOutsiderTurns();
  resetAuditTrail();
  resetChosenTurns();
  resetMarkRecord();
  clearTestHomes();
  vi.unstubAllEnvs();
  await rm(root, { recursive: true, force: true });
});

describe('turn.memory_context', () => {
  it('a clean turn with two stamped lines and one pending edit writes {2, 1}, counts only', async () => {
    await writeFile(dork('MEMORY.md'), MEMORY, 'utf8');
    await writeFile(dork('memory', 'pending-edits.md'), PENDING, 'utf8');
    const session = await turn();

    const [row, ...rest] = rows();
    expect(rest).toEqual([]);
    expect(row).toMatchObject({ operation: 'access', outcome: 'ok', targetType: 'turn' });
    expect(row!.source.sessionId).toBe(session);
    expect(row!.source.turnId).toMatch(new RegExp(`^${session}#\\d+$`));
    expect(row!.targetId).toBe(row!.source.turnId);
    expect(row!.after).toEqual({
      turnId: row!.source.turnId,
      startedAt: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T/),
      stampedLines: 2,
      pendingEdits: 1,
    });
    expect(JSON.stringify(row)).not.toContain('build server');
    expect(row!.summary).toBe(
      'Started a turn with 2 memory notes DorkOS can’t vouch for and 1 memory edit waiting.'
    );
  });

  it('on another memory backend, both counts are null', async () => {
    await writeFile(dork('MEMORY.md'), MEMORY, 'utf8');
    const provider = getMemoryProvider();
    const info = provider.info;
    vi.spyOn(provider, 'info', 'get').mockReturnValue({ ...info, id: 'acme-memory' });
    await turn();

    expect(rows()[0]!.after).toMatchObject({ stampedLines: null, pendingEdits: null });
  });

  it('a count that cannot be read is null, not zero', async () => {
    await mkdir(dork('MEMORY.md'), { recursive: true });
    await mkdir(dork('memory', 'pending-edits.md'), { recursive: true });
    await turn();

    expect(rows()[0]!.after).toMatchObject({ stampedLines: null, pendingEdits: null });
    expect(rows()[0]!.summary).toBe('Started a turn. Some of its memory couldn’t be counted.');
  });

  it('a turn whose memory holds neither says only that it started', async () => {
    await turn();

    expect(rows()[0]!.after).toMatchObject({ stampedLines: 0, pendingEdits: 0 });
    expect(rows()[0]!.summary).toBe('Started a turn.');
  });

  it('a mark written while the counts are still being read joins its own turn by startedAt', async () => {
    await writeFile(dork('MEMORY.md'), MEMORY, 'utf8');
    setTurnMarkedSink(writeTurnMarkedRow);
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-22T10:00:00.000Z'));
    // Hold the count reads until the turn has already written a mark row.
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const provider = getMemoryProvider();
    const read = provider.getSnapshot.bind(provider);
    vi.spyOn(provider, 'getSnapshot').mockImplementation(async (ref) => {
      await gate;
      return read(ref);
    });
    const session = `memory-context-${(counter += 1)}`;
    const pending = turn(session);
    await vi.waitFor(() => expect(writes).toHaveLength(1));
    vi.setSystemTime(new Date('2026-12-22T10:00:05.000Z'));
    markRunningTurnOutsider(session, agentPath, {
      kind: 'web',
      tool: 'WebFetch',
      host: 'example.com',
    });
    vi.setSystemTime(new Date('2026-12-22T10:00:09.000Z'));
    release();
    await pending;

    const marked = auditDb
      .select()
      .from(auditEvents)
      .all()
      .find((row) => row.action === 'turn.marked')!;
    const [context] = rows();
    expect(context!.at > marked.at).toBe(true);
    // QA's join: the latest memory-context row of the same turn that started at or before the mark.
    expect(context!.targetId).toBe(marked.targetId);
    expect(context!.after.startedAt).toBe('2026-12-22T10:00:00.000Z');
    expect((context!.after.startedAt as string) <= marked.at).toBe(true);
  });

  it('a restart that hands the same turn id again writes a second row with its own id and time', async () => {
    await writeFile(dork('MEMORY.md'), MEMORY, 'utf8');
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-22T10:00:00.000Z'));
    const started: TurnStarted = {
      sessionId: 'memory-context-restart',
      turnId: 'memory-context-restart#7',
      place: { cwd: agentPath },
      startedAt: '2026-12-22T09:59:59.000Z',
    };
    await writeTurnMemoryContext(started);
    vi.setSystemTime(new Date('2026-12-22T10:05:00.000Z'));
    await writeTurnMemoryContext(started);

    const [first, second] = rows();
    expect(first!.source.turnId).toBe(second!.source.turnId);
    expect(first!.id).not.toBe(second!.id);
    expect(first!.at).not.toBe(second!.at);
  });
});

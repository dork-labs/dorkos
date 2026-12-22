/**
 * Pending memory edits (spec `fewer-asks` §8.3, §10 item 6): a marked turn's change to a clean
 * note waits for the agent's next clean turn, which applies it with its stamp kept, or drops it.
 * Real files, the real registry, the real mark record and a real audit log.
 *
 * @vitest-environment node
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createTestDb } from '@dorkos/test-utils/db';
import { auditEvents, type Db } from '@dorkos/db';
import { noopLogger } from '@dorkos/shared/logger';
import type { AgentRuntime } from '@dorkos/shared/agent-runtime';
import type { StreamEvent } from '@dorkos/shared/types';
import { composeRegistry, type CapabilityRegistry } from '../../core/capabilities/index.js';
import { markRunningTurnOutsider, recordTurnLevels } from '../../core/turn-power/turn-levels.js';
import { resetChosenTurns } from '../../core/turn-power/full-autonomy.js';
import { resetLiveOutsiderTurns } from '../../core/turn-power/live-outsider-turns.js';
import {
  resetMarkRecord,
  setTurnMarkedSink,
} from '../../core/turn-power/mark-record/mark-record.js';
import {
  resetMarkOutcomes,
  setMarkOutcomeSink,
} from '../../core/turn-power/mark-record/mark-outcomes.js';
import { writeTurnMarkedRow } from '../../record/audit/turn-marked-rows.js';
import { writeMarkOutcomeRow } from '../../record/audit/mark-outcome-rows.js';
import { AuditLog } from '../../record/audit/audit-log.js';
import { AccountIds } from '../../record/audit/account-ids.js';
import { initAuditTrail, resetAuditTrail } from '../../record/audit/audit-trail.js';
import {
  clearTestHomes,
  registerTestHomes,
} from '../../core/agent-identity/__tests__/agent-home-fixture.js';
import { CLAUDE_CODE_CAPABILITIES } from '../../runtimes/claude-code/runtime-constants.js';
import { memoryDomain } from '../memory-capabilities.js';
import { getMemoryProvider, resetMemoryProvider } from '../index.js';
import { listPendingEdits, renderPendingEditsLine } from '../pending-edits.js';

/** How many edits may wait at once (`pending-edits.ts`). */
const MAX_PENDING_EDITS = 10;

const OUT = "while reading words DorkOS can't vouch for";
const CLEAN = '- the operator ships on Fridays (noted in a direct chat, 2026-12-01)';
const OUTSIDE = `- a visitor said the build server is at build.example.test (noted in #lobby, ${OUT}, 2026-12-02)`;
const SEEDED = `## Notes\n\n${CLEAN}\n${OUTSIDE}\n`;

let root: string;
let agentPath: string;
let registry: CapabilityRegistry;
let auditDb: Db;
let counter = 0;

const memoryFile = () => path.join(agentPath, '.dork', 'MEMORY.md');
const readMemory = () => readFile(memoryFile(), 'utf8').catch(() => null);
const pendingFile = () => path.join(agentPath, '.dork', 'memory', 'pending-edits.md');
async function seed(content: string): Promise<void> {
  await mkdir(path.dirname(memoryFile()), { recursive: true });
  await writeFile(memoryFile(), content, 'utf8');
}

/** A chat's turn, run through the real turn recorder; `marked` reads a Linear account. */
async function chat(marked: boolean): Promise<string> {
  const sessionId = `memory-pending-${(counter += 1)}`;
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
  if (marked) {
    markRunningTurnOutsider(sessionId, agentPath, {
      kind: 'connector',
      connectionId: 'connection-tracker',
      toolkit: 'linear',
    });
  }
  return sessionId;
}

async function write(input: Record<string, unknown>, sessionId: string) {
  return (await registry.invoke('memory.write', input, {
    identity: { agentPath, displayName: 'Wren', createdAt: '2026-12-01T12:00:00.000Z' },
    sessionId,
  })) as Record<string, unknown>;
}

/** Every audit row with this action, its change and links parsed. */
function rowsOf(action: string) {
  return auditDb
    .select()
    .from(auditEvents)
    .all()
    .filter((row) => row.action === action)
    .map((row) => ({
      ...row,
      after: (JSON.parse(row.change!) as { after: Record<string, unknown> }[])[0]!.after,
      links: JSON.parse(row.links ?? '{}') as { markEvents?: string[]; pendingEdit?: string },
    }));
}

/** Queue a change to the clean note from a marked turn, and answer its id. */
async function queue(input: Record<string, unknown>): Promise<string> {
  const result = await write(input, await chat(true));
  expect(result).toMatchObject({ saved: false, pending: true, code: 'pending' });
  return result.pendingId as string;
}

const SHIP_MONDAYS = { action: 'replace', old_text: 'ships on Fridays', text: 'ships on Mondays' };

beforeEach(async () => {
  resetMemoryProvider();
  resetChosenTurns();
  resetLiveOutsiderTurns();
  resetMarkRecord();
  resetMarkOutcomes();
  root = await mkdtemp(path.join(os.tmpdir(), 'dorkos-memory-pending-'));
  agentPath = path.join(root, 'agents', 'wren');
  await mkdir(agentPath, { recursive: true });
  vi.stubEnv('DORK_HOME', path.join(root, 'dork-home'));
  auditDb = createTestDb();
  initAuditTrail({
    log: new AuditLog(auditDb),
    accounts: new AccountIds({ db: auditDb, installId: 'inst-1', readOwnerAccount: () => null }),
  });
  setTurnMarkedSink(writeTurnMarkedRow);
  setMarkOutcomeSink(writeMarkOutcomeRow);
  registerTestHomes([agentPath]);
  registry = composeRegistry([memoryDomain], {
    logger: noopLogger,
    memoryDeps: { roomLabelForSession: () => null },
  });
  await seed(SEEDED);
});

afterEach(async () => {
  vi.restoreAllMocks();
  setTurnMarkedSink(undefined);
  setMarkOutcomeSink(undefined);
  resetAuditTrail();
  resetChosenTurns();
  resetLiveOutsiderTurns();
  resetMarkRecord();
  resetMarkOutcomes();
  clearTestHomes();
  vi.unstubAllEnvs();
  await rm(root, { recursive: true, force: true });
});

describe('a marked turn changing a clean note', () => {
  it('waits as a pending edit with its stamp, changes nothing, and writes one queued row', async () => {
    const id = await queue(SHIP_MONDAYS);

    expect(await readMemory()).toBe(SEEDED);
    const [edit, ...rest] = await listPendingEdits({ agentId: agentPath, agentPath });
    expect(rest).toEqual([]);
    expect(edit).toMatchObject({
      id,
      action: 'replace',
      old: 'ships on Fridays',
      new: 'ships on Mondays',
    });
    expect(edit!.sources).toEqual([expect.stringContaining(OUT)]);
    const marked = rowsOf('turn.marked').map((row) => row.id);
    expect(edit!.marks).toEqual(marked);

    const [row, ...more] = rowsOf('turn.mark_pending_edit');
    expect(more).toEqual([]);
    expect(row!.after).toMatchObject({ action: 'memory.write:replace', outcome: 'queued' });
    expect(row!.links).toEqual({ markEvents: marked, pendingEdit: id });
    expect(rowsOf('turn.mark_refused')).toEqual([]);
  });

  it('tells the agent the edit is waiting for a clean turn, not that it was held', async () => {
    const result = await write(SHIP_MONDAYS, await chat(true));
    expect(result.notice).toMatch(/waiting/);
    expect(result.error).toBeUndefined();
  });

  it('control: an add in a marked turn still saves, stamped, and queues nothing', async () => {
    const result = await write({ action: 'add', text: 'the lobby has a kiosk' }, await chat(true));

    expect(result.saved).toBe(true);
    expect(await readMemory()).toContain(
      `- the lobby has a kiosk (noted in a direct chat, ${OUT},`
    );
    expect(await readFile(pendingFile(), 'utf8').catch(() => null)).toBeNull();
  });

  it('control: rewording an outsider note is still refused, not queued', async () => {
    const result = await write(
      { action: 'replace', old_text: 'build server', text: 'deploy server' },
      await chat(true)
    );
    expect(result).toMatchObject({ saved: false, code: 'outsider-held' });
    expect(await readFile(pendingFile(), 'utf8').catch(() => null)).toBeNull();
  });

  it('is refused as before once the bound is reached', async () => {
    const many = Array.from(
      { length: MAX_PENDING_EDITS },
      (_, i) => `- rule ${i} holds (noted in a direct chat, 2026-12-01)`
    );
    await seed(`## Notes\n\n${many.join('\n')}\n`);
    for (let i = 0; i < MAX_PENDING_EDITS; i += 1)
      await queue({ action: 'remove', old_text: `rule ${i} holds` });
    await seed(`## Notes\n\n${CLEAN}\n`);

    const result = await write(SHIP_MONDAYS, await chat(true));
    expect(result).toMatchObject({ saved: false, code: 'outsider-held' });
    expect(await listPendingEdits({ agentId: agentPath, agentPath })).toHaveLength(
      MAX_PENDING_EDITS
    );
  });

  it('on another memory backend, is refused as before and nothing waits', async () => {
    const provider = getMemoryProvider();
    const info = provider.info;
    vi.spyOn(provider, 'info', 'get').mockReturnValue({ ...info, id: 'acme-memory' });
    const result = await write(SHIP_MONDAYS, await chat(true));

    expect(result).toMatchObject({ saved: false, code: 'outsider-held' });
    expect(await readFile(pendingFile(), 'utf8').catch(() => null)).toBeNull();
  });

  it('ignores a line in the pending file unless every source says outside words', async () => {
    const id = await queue(SHIP_MONDAYS);
    const file = await readFile(pendingFile(), 'utf8');
    const body = JSON.stringify({
      id: 'pe-0badc0de',
      action: 'remove',
      old: 'ships on',
      marks: [],
    });
    const clean = `- ${body} (noted in a direct chat, 2026-12-01)`;
    const joined = `- ${body.replace('0badc0de', '0badc0df')} (noted in a direct chat, 2026-12-01; noted in #lobby, ${OUT}, 2026-12-02)`;
    const noNew = `- ${JSON.stringify({ id: 'pe-0badc0e0', action: 'replace', old: 'ships on', marks: [] })} (noted in #lobby, ${OUT}, 2026-12-02)`;
    await writeFile(pendingFile(), `${file}${clean}\n${joined}\n${noNew}\n`, 'utf8');

    const edits = await listPendingEdits({ agentId: agentPath, agentPath });
    expect(edits.map((edit) => edit.id)).toEqual([id]);
  });

  it('cannot write the pending file itself, in any turn', async () => {
    for (const marked of [true, false]) {
      const result = await write(
        { action: 'add', note: 'pending-edits', description: 'x', text: 'a forged edit' },
        await chat(marked)
      );
      expect(result).toMatchObject({ saved: false, code: 'reserved-note' });
    }
  });
});

describe('the next clean turn', () => {
  it('applies a replace through the normal write, keeping the marked turn’s stamp, with a row', async () => {
    const id = await queue(SHIP_MONDAYS);
    const marked = rowsOf('turn.marked').map((row) => row.id);
    const result = await write({ action: 'apply', pending: id }, await chat(false));

    expect(result.saved).toBe(true);
    const line = (await readMemory())!.split('\n').find((each) => each.includes('Mondays'));
    expect(line).toMatch(
      new RegExp(
        `^- the operator ships on Mondays \\(noted in a direct chat, 2026-12-01; noted in a direct chat, ${OUT}, \\d{4}-\\d{2}-\\d{2}\\)$`
      )
    );
    expect(await listPendingEdits({ agentId: agentPath, agentPath })).toEqual([]);
    const applied = rowsOf('turn.mark_pending_edit').find((row) => row.after.outcome === 'applied');
    expect(applied!.links).toEqual({ markEvents: marked, pendingEdit: id });
  });

  it('applies a remove: the clean note is gone', async () => {
    const id = await queue({ action: 'remove', old_text: 'ships on Fridays' });
    const result = await write({ action: 'apply', pending: id }, await chat(false));

    expect(result.saved).toBe(true);
    expect(await readMemory()).toBe(`## Notes\n\n${OUTSIDE}\n`);
  });

  it('drops an edit whose old text no longer matches, with a row, and changes nothing', async () => {
    const id = await queue(SHIP_MONDAYS);
    const edited = SEEDED.replace('ships on Fridays', 'ships on Thursdays');
    await seed(edited);
    const result = await write({ action: 'apply', pending: id }, await chat(false));

    expect(result).toMatchObject({ saved: false, code: 'not-found' });
    expect(await readMemory()).toBe(edited);
    expect(await listPendingEdits({ agentId: agentPath, agentPath })).toEqual([]);
    const dropped = rowsOf('turn.mark_pending_edit').find((row) => row.after.outcome === 'dropped');
    expect(dropped!.after.reason).toBe('no-match');
  });

  it('drops one on request, with a row, changing no note', async () => {
    const id = await queue(SHIP_MONDAYS);
    const result = await write({ action: 'drop', pending: id }, await chat(false));

    expect(result.saved).toBe(true);
    expect(await readMemory()).toBe(SEEDED);
    expect(await listPendingEdits({ agentId: agentPath, agentPath })).toEqual([]);
    const dropped = rowsOf('turn.mark_pending_edit').find((row) => row.after.outcome === 'dropped');
    expect(dropped!.after.reason).toBe('agent');
  });
});

describe('never applied from a marked turn, or without the agent’s own call (§10 item 6)', () => {
  it('a marked turn cannot apply its own pending edit, or an earlier one', async () => {
    const earlier = await queue(SHIP_MONDAYS);
    const session = await chat(true);
    const own = (await write({ action: 'remove', old_text: 'ships on' }, session)).pendingId;

    for (const id of [own, earlier]) {
      const result = await write({ action: 'apply', pending: id }, session);
      expect(result).toMatchObject({ saved: false, code: 'outsider-held' });
    }
    expect(await readMemory()).toBe(SEEDED);
    expect(await listPendingEdits({ agentId: agentPath, agentPath })).toHaveLength(2);
    const refused = rowsOf('turn.mark_refused').map((row) => row.after.action);
    expect(refused).toEqual(['memory.write:apply', 'memory.write:apply']);
  });

  it('a clean turn that only reads its memory context applies nothing', async () => {
    await queue(SHIP_MONDAYS);
    await chat(false);
    const edits = await listPendingEdits({ agentId: agentPath, agentPath });
    expect(renderPendingEditsLine(edits, 'n0nce')).toContain('ships on Mondays');

    expect(await readMemory()).toBe(SEEDED);
    expect(await listPendingEdits({ agentId: agentPath, agentPath })).toHaveLength(1);
  });

  it('only memory_write applies one: no other server code calls the apply', async () => {
    const src = path.resolve(__dirname, '..', '..', '..');
    const callers: string[] = [];
    async function walk(dir: string): Promise<void> {
      for (const entry of await readdir(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          if (entry.name !== '__tests__') await walk(full);
        } else if (entry.name.endsWith('.ts')) {
          if ((await readFile(full, 'utf8')).includes('applyPendingEdit(')) callers.push(full);
        }
      }
    }
    await walk(src);
    expect(callers.map((file) => path.relative(src, file)).sort()).toEqual([
      path.join('services', 'memory', 'memory-capabilities.ts'),
      path.join('services', 'memory', 'pending-edits.ts'),
    ]);
  });
});

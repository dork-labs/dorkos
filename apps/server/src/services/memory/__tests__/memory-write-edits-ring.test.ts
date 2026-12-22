/**
 * Marked-turn edits keep their snapshots in their own ring (Security S3), so a
 * turn that read outside words cannot rotate a tidy's snapshot out by making
 * many small edits, and a refused edit leaves no snapshot behind. Real files,
 * through the registry; the turn is marked the way the server marks one.
 *
 * @vitest-environment node
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { noopLogger } from '@dorkos/shared/logger';
import type { AgentRuntime } from '@dorkos/shared/agent-runtime';
import type { StreamEvent } from '@dorkos/shared/types';
import { SNAPSHOTS_KEPT, listMemorySnapshots, snapshotMemory } from '@dorkos/memory';
import { composeRegistry, type CapabilityRegistry } from '../../core/capabilities/index.js';
import { markRunningTurnOutsider, recordTurnLevels } from '../../core/turn-power/turn-levels.js';
import { resetChosenTurns } from '../../core/turn-power/full-autonomy.js';
import { resetLiveOutsiderTurns } from '../../core/turn-power/live-outsider-turns.js';
import { CLAUDE_CODE_CAPABILITIES } from '../../runtimes/claude-code/runtime-constants.js';
import { memoryDomain } from '../memory-capabilities.js';
import { resetMemoryProvider } from '../index.js';
import { memoryHistoryDir } from '../tidy/tidy-requests.js';

const OUT = "while reading words DorkOS can't vouch for";
const CLEAN = '- the operator ships on Fridays (noted in a direct chat, 2026-12-01)';
const outsider = (n: number) =>
  `- a visitor named widget ${String(n).padStart(2, '0')} (noted in #lobby, ${OUT}, 2026-12-02)`;

let root: string;
let agentPath: string;
let registry: CapabilityRegistry;
let counter = 0;

const memoryFile = () => path.join(agentPath, '.dork', 'MEMORY.md');
const editsDir = () => path.join(memoryHistoryDir(agentPath), 'edits');

/** A chat whose turn ran at Full autonomy and then read outside words. */
async function markedChat(): Promise<string> {
  const sessionId = `edits-ring-${(counter += 1)}`;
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
  for await (const _event of runtime.sendMessage(sessionId, 'hi')) {
    // drain
  }
  markRunningTurnOutsider(sessionId, agentPath);
  return sessionId;
}

async function write(input: Record<string, unknown>, sessionId: string) {
  return (await registry.invoke('memory.write', input, {
    identity: { agentPath, displayName: 'Wren', createdAt: '2026-12-01T12:00:00.000Z' },
    sessionId,
  })) as Record<string, unknown>;
}

beforeEach(async () => {
  resetMemoryProvider();
  resetChosenTurns();
  resetLiveOutsiderTurns();
  root = await mkdtemp(path.join(os.tmpdir(), 'dorkos-edits-ring-'));
  agentPath = path.join(root, 'agents', 'wren');
  await mkdir(path.join(agentPath, '.dork'), { recursive: true });
  vi.stubEnv('DORK_HOME', path.join(root, 'dork-home'));
  registry = composeRegistry([memoryDomain], {
    logger: noopLogger,
    memoryDeps: { roomLabelForSession: () => null },
  });
});

afterEach(async () => {
  resetChosenTurns();
  resetLiveOutsiderTurns();
  vi.unstubAllEnvs();
  await rm(root, { recursive: true, force: true });
});

describe('the marked-edit ring', () => {
  it('keeps a tidy snapshot after more marked removes than the ring holds', async () => {
    const notes = Array.from({ length: SNAPSHOTS_KEPT + 1 }, (_, i) => outsider(i + 1));
    await writeFile(memoryFile(), `## Notes\n\n${CLEAN}\n${notes.join('\n')}\n`, 'utf8');
    const tidy = await snapshotMemory(agentPath, memoryHistoryDir(agentPath), 'tidy-manual');

    for (let n = 1; n <= SNAPSHOTS_KEPT + 1; n += 1) {
      const result = await write(
        { action: 'remove', old_text: `widget ${String(n).padStart(2, '0')}` },
        await markedChat()
      );
      expect(result.saved).toBe(true);
    }

    expect((await listMemorySnapshots(memoryHistoryDir(agentPath))).map((s) => s.id)).toEqual([
      tidy.id,
    ]);
    const edits = await listMemorySnapshots(editsDir());
    expect(edits).toHaveLength(SNAPSHOTS_KEPT);
    expect(edits.every((s) => s.reason === 'marked-edit')).toBe(true);
  });

  it('leaves no snapshot when a marked edit is not saved (it waits)', async () => {
    await writeFile(memoryFile(), `## Notes\n\n${CLEAN}\n${outsider(1)}\n`, 'utf8');
    const result = await write(
      { action: 'remove', old_text: 'ships on Fridays' },
      await markedChat()
    );

    expect(result).toMatchObject({ saved: false, code: 'pending' });
    expect(await listMemorySnapshots(editsDir())).toEqual([]);
    expect(await listMemorySnapshots(memoryHistoryDir(agentPath))).toEqual([]);
  });
});

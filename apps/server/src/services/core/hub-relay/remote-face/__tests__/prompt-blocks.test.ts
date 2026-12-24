/**
 * The prompt blocks a remote turn reads (spec `space-computer-contract` §5.2;
 * the lead's ruling on W15): the home's own port answers each, and the
 * agent's memory goes only to the computer the agent is placed on.
 */
import { describe, expect, it } from 'vitest';
import type { AgentHome } from '@dorkos/shared/agent-facts';
import type { MemorySnapshot } from '@dorkos/shared/memory-provider';
import type { Task, TaskRun } from '@dorkos/shared/types';
import { buildPromptBlocks, type PromptBlockFacts } from '../prompt-blocks.js';

const AGENT = '01KJXYKJYW4N8QGQ5W4GB6YA01';
const HOME = '/agents/agent-1' as AgentHome;
const SNAPSHOT: MemorySnapshot = {
  status: 'present',
  content: 'The deploy key lives in the vault.',
  bytes: 34,
  truncated: false,
};

/** The home's port, counting its memory reads. */
function port(over: Partial<PromptBlockFacts> = {}) {
  const reads = { memory: 0 };
  const facts: PromptBlockFacts = {
    memorySnapshot: async () => {
      reads.memory += 1;
      return SNAPSHOT;
    },
    memoryNotesLine: async () => {
      reads.memory += 1;
      return 'Notes: deploys.md';
    },
    taskAppend: (task) => `Task ${task.id}`,
    renderDocEvents: () => '<doc_events>fenced</doc_events>',
    unmarkedTurnClause: () => 'carries no outsider mark',
    ...over,
  };
  return { facts, reads };
}

describe('buildPromptBlocks', () => {
  it('sends the port’s own answers, memory included, to the computer the agent is placed on', async () => {
    const { facts } = port();
    const task = { task: { id: 'task-1' } as Task, run: {} as TaskRun };
    const docEvents = { events: [] } as never;
    await expect(
      buildPromptBlocks(facts, {
        request: { agentId: AGENT, docEvents },
        computerId: 'computer-1',
        placement: () => 'computer-1',
        agentHome: HOME,
        task,
      })
    ).resolves.toEqual({
      memory: { snapshot: SNAPSHOT, notesLine: 'Notes: deploys.md' },
      taskAppend: 'Task task-1',
      docEvents: '<doc_events>fenced</doc_events>',
      unmarkedTurnClause: 'carries no outsider mark',
    });
  });

  it('sends no memory, and never reads it, for a computer the agent is not placed on', async () => {
    for (const placedOn of ['computer-2', null]) {
      const { facts, reads } = port();
      const blocks = await buildPromptBlocks(facts, {
        request: { agentId: AGENT },
        computerId: 'computer-1',
        placement: () => placedOn,
        agentHome: HOME,
      });
      expect(blocks).toEqual({ unmarkedTurnClause: 'carries no outsider mark' });
      expect(reads.memory).toBe(0);
    }
  });

  it('reads a memory the provider could not give as a Mac does: unreadable, with no notes line', async () => {
    const { facts } = port({
      memorySnapshot: () => Promise.reject(new Error('disk gone')),
      memoryNotesLine: () => Promise.reject(new Error('no notes here')),
    });
    const blocks = await buildPromptBlocks(facts, {
      request: { agentId: AGENT },
      computerId: 'computer-1',
      placement: () => 'computer-1',
      agentHome: HOME,
    });
    expect(blocks.memory).toEqual({
      snapshot: expect.objectContaining({ status: 'error', content: '' }),
      notesLine: '',
    });
    expect(JSON.stringify(blocks)).not.toContain('disk gone');
  });

  it('sends the plain message, never the provider’s own, for a snapshot that answers an error', async () => {
    const raw = 'EACCES: permission denied, open /agents/agent-1/.dork/MEMORY.md';
    const { facts: plain } = port({
      memorySnapshot: () => Promise.reject(new Error('disk gone')),
    });
    const thrown = await buildPromptBlocks(plain, {
      request: { agentId: AGENT },
      computerId: 'computer-1',
      placement: () => 'computer-1',
      agentHome: HOME,
    });
    const { facts } = port({
      memorySnapshot: async () => ({
        status: 'error',
        content: '',
        bytes: 0,
        truncated: false,
        error: raw,
      }),
    });
    const blocks = await buildPromptBlocks(facts, {
      request: { agentId: AGENT },
      computerId: 'computer-1',
      placement: () => 'computer-1',
      agentHome: HOME,
    });
    expect(JSON.stringify(blocks)).not.toContain('EACCES');
    expect(blocks.memory?.snapshot).toEqual(thrown.memory?.snapshot);
    expect(blocks.memory?.notesLine).toBe('Notes: deploys.md');
  });

  it('sends no memory, and never reads it, for an agent whose manifest turns memory off', async () => {
    const { facts, reads } = port();
    const blocks = await buildPromptBlocks(facts, {
      request: { agentId: AGENT },
      computerId: 'computer-1',
      placement: () => 'computer-1',
      agentHome: HOME,
      manifest: { conventions: { memory: false } },
    });
    expect(blocks).toEqual({ unmarkedTurnClause: 'carries no outsider mark' });
    expect(reads.memory).toBe(0);
    // Left on, or not set, it goes as before.
    for (const manifest of [{ conventions: { memory: true } }, { conventions: {} }, {}]) {
      const on = await buildPromptBlocks(port().facts, {
        request: { agentId: AGENT },
        computerId: 'computer-1',
        placement: () => 'computer-1',
        agentHome: HOME,
        manifest,
      });
      expect(on.memory?.snapshot).toEqual(SNAPSHOT);
    }
  });
});

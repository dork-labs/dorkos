import { expect, it, vi } from 'vitest';
import { UNWIRED_AGENT_FACTS, type AgentHome } from '@dorkos/shared/agent-facts';
import { setSessionAgentFacts } from '../../../session/turn-port/agent-facts.js';
import { fillPauseSet } from '../../../session/turn-port/pause/pause-set.js';
import { holdPausedAgents } from '../../../session/turn-port/pause/hold-paused-turns.js';
import { AgentPausedError, setTurnHeldSink } from '../../../session/turn-port/pause/turn-held.js';
import { engine, makeRuntime, projectDir } from './runtime-fixture.js';
it('preflight skips the actual isolated Beat with zero model calls', async () => {
  const run = vi.fn(engine().run);
  const runtime = makeRuntime({ engineFactory: () => engine(run) });
  runtime.ensureSession('beat', { cwd: projectDir, permissionMode: 'default' });
  expect(
    await runtime.runBeat('beat', {
      id: 'skip',
      prompt: 'Check progress',
      decide: async () => ({ action: 'skip', reason: 'Nothing changed.' }),
    })
  ).toEqual({ kind: 'skipped', reason: 'Nothing changed.' });
  expect(run).not.toHaveBeenCalled();
  expect(runtime.sessions.models.archive('beat')).toEqual([]);
});
it.each(['quiet', 'raises'] as const)(
  'returns structured %s intent without adding prose to main conversation',
  async (kind) => {
    const runtime = makeRuntime({
      engineFactory: () =>
        engine(async (request) => {
          expect(request.context.scope).toBe(`beat:${kind}`);
          await request.tools
            .find((tool) => tool.name === 'end_beat')!
            .execute(
              kind === 'quiet'
                ? { kind }
                : { kind, raises: [{ message: 'The report is ready.', rung: 'report' }] },
              request.context
            );
          const message = { role: 'assistant', content: 'Internal check prose.' };
          request.onEvent({
            type: 'text',
            scope: request.context.scope,
            delta: 'Internal check prose.',
          });
          await request.onMessage(message);
          return { scope: request.context.scope, messages: [message], stopReason: 'stop' };
        }),
    });
    runtime.ensureSession('beat', { cwd: projectDir, permissionMode: 'default' });
    const result = await runtime.runBeat('beat', { id: kind, prompt: 'Check progress' });
    expect(result.kind).toBe(kind);
    expect(runtime.sessions.models.archive('beat')).toEqual([]);
    expect(runtime.sessions.models.outcomes('beat', `beat:${kind}`)[0]?.result).toEqual(result);
  }
);
it('refuses a Beat for a paused agent before any model call, and records it', async () => {
  const run = vi.fn(engine().run);
  const runtime = makeRuntime({ engineFactory: () => engine(run) });
  runtime.ensureSession('beat', { cwd: projectDir, permissionMode: 'default' });
  const held = vi.fn();
  setTurnHeldSink(held);
  setSessionAgentFacts({
    ...UNWIRED_AGENT_FACTS,
    home: (dir) =>
      dir === projectDir
        ? { kind: 'home', home: projectDir as AgentHome, via: 'exact' }
        : { kind: 'none' },
  });
  fillPauseSet([
    { agentId: 'agent-1', name: 'Doe', pausedAt: '2026-12-01T09:00:00Z', home: projectDir },
  ]);
  try {
    // The pause hold at the runtime seam, as every registered runtime is wrapped.
    const seamed = holdPausedAgents(runtime as never) as unknown as typeof runtime;
    await expect(
      seamed.runBeat('beat', { id: 'held', prompt: 'Check progress' })
    ).rejects.toBeInstanceOf(AgentPausedError);
    expect(run).not.toHaveBeenCalled();
    // The computer's record says what and where, never who (Security Must 2).
    expect(held).toHaveBeenCalledWith({ via: 'turn', sessionId: 'beat', runtime: 'doe' });
  } finally {
    fillPauseSet([]);
    setSessionAgentFacts(undefined);
    setTurnHeldSink(undefined);
  }
});

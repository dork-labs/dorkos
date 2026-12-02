/**
 * A run the dispatcher launches records the agent its turn's DorkOS tools are
 * bound to (Security's fast follow to C10-4, after #4948): the `started` fact
 * carries the id of the agent at `forAgent`, the same folder as the turn's
 * `tools.agentPath`, so the run's agent and its tool binding's agent agree.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { logger } from '../../../../lib/logger.js';
import type { RunFact } from '@dorkos/shared/turn-port';
import { setRunAgentResolver, setTurnFactsSink } from '../../turn-port/index.js';
import { recordTurnStart } from '../run-turn.js';
import type { DispatchPlan } from '../types.js';

const AGENT = '01HZY8X3K7Q4M2N6P9R5T1V0WB';

function startedFactOf(forAgent: string | undefined): RunFact | undefined {
  const reported: RunFact[] = [];
  setTurnFactsSink({ report: (fact) => reported.push(fact), dispatcher: {} as never });
  recordTurnStart(
    {
      runId: '01HZY8X3K7Q4M2N6P9R5T1V0WR',
      sessionId: 'chat-demo-1',
      messageId: 'message-1',
      runtime: { type: 'codex' },
      // Every real plan has its chat's projector; this one runs in no folder.
      projector: { cwd: undefined },
      turn: forAgent === undefined ? {} : { forAgent },
    } as unknown as DispatchPlan,
    1
  );
  return reported.find((fact) => fact.kind === 'started');
}

afterEach(() => {
  setTurnFactsSink(undefined);
  setRunAgentResolver(undefined);
});

describe('a dispatched run records its agent', () => {
  it('names the agent at the folder its tools are bound to', () => {
    setRunAgentResolver((folder) => (folder === '/agents/atlas' ? AGENT : undefined));
    expect(startedFactOf('/agents/atlas')).toMatchObject({ kind: 'started', agentId: AGENT });
  });

  it('never stores a resolvable agent as none, and logs a folder it cannot resolve', () => {
    setRunAgentResolver((folder) => (folder === '/agents/atlas' ? AGENT : undefined));
    const warn = vi.spyOn(logger, 'warn');
    expect(startedFactOf('/agents/atlas')).toHaveProperty('agentId', AGENT);
    expect(warn).not.toHaveBeenCalled();
    startedFactOf('/agents/gone');
    expect(warn).toHaveBeenCalledWith('[runs] a dispatched run could not record its agent', {
      runId: '01HZY8X3K7Q4M2N6P9R5T1V0WR',
    });
    warn.mockRestore();
  });

  it('names none when the turn has no agent folder, or no agent lives there', () => {
    setRunAgentResolver(() => undefined);
    expect(startedFactOf(undefined)).not.toHaveProperty('agentId');
    expect(startedFactOf('/agents/nobody')).not.toHaveProperty('agentId');
  });
});

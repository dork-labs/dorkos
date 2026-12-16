/**
 * Admission answers `machine_full` for three limits: the agent-chat limit
 * (`runtimes.maxAgentChats`), the scheduler's (`scheduler.maxConcurrentRuns`)
 * and the web's new-chat limit. Only the first has the control the app's
 * "Change limit" button opens, so only its wait carries `reason:
 * 'machine_full'` on the run's slot-wait status (DOR-3441).
 *
 * Runs the real `admit` and the real run stream over a face double that holds
 * one queued run.
 */
import { describe, expect, it } from 'vitest';
import { SLOT_WAIT_STATUS } from '@dorkos/shared/schemas';
import type { TurnOrigin } from '@dorkos/shared/turn-port';
import { admit, type AdmissionDeps } from '../admission.js';
import { runTurnEvents, type RunTurnFace } from '../run-turn-stream.js';
import type { RunStore, TurnRun } from '../run-store.js';

/** No limit is full; each case fills the one it is about. */
const ROOMY: AdmissionDeps = {
  runs: { liveRunOf: () => undefined, shownRunsOf: () => ({ open: [] }) } as unknown as RunStore,
  pausedAgent: () => undefined,
  machineFull: () => false,
  scheduleFull: () => false,
  webChatsFull: () => false,
};

/** Admit `origin`'s run with one limit full, then read the status its stream says first. */
async function firstWaitStatus(
  origin: TurnOrigin,
  full: Partial<AdmissionDeps>,
  unattended?: true
): Promise<Record<string, unknown>> {
  const run = {
    id: `run-${origin.kind}`,
    sessionId: `chat-${origin.kind}`,
    agentId: null,
    chatSeq: 1,
    notAfter: null,
    status: 'queued',
    origin,
  } as unknown as TurnRun & { origin: TurnOrigin };

  const verdict = admit(run, unattended ? { unattended } : {}, { ...ROOMY, ...full });
  expect(verdict).toEqual({ wait: 'machine_full' });

  const waiting = { ...run, waitReason: 'machine_full' } as TurnRun;
  const face = {
    get: () => waiting,
    watch: () => () => undefined,
    watchEvents: () => () => undefined,
    stop: async () => undefined,
  } as RunTurnFace;
  const stream = runTurnEvents(face, run.id, { notStarted: () => 'not started' });
  const first = await stream.next();
  await stream.return(undefined);
  const event = first.value as { type: string; data: Record<string, unknown> };
  expect(event.type).toBe('system_status');
  expect(event.data.status).toBe(SLOT_WAIT_STATUS);
  return event.data;
}

describe('which full limit a waiting run names', () => {
  it('names the agent-chat limit, the one a person can raise', async () => {
    const data = await firstWaitStatus({ kind: 'agent-launch' }, { machineFull: () => true });
    expect(data.reason).toBe('machine_full');
  });

  it('names nothing for a scheduled run the scheduler’s limit holds', async () => {
    const data = await firstWaitStatus({ kind: 'schedule' }, { scheduleFull: () => true }, true);
    expect(data).not.toHaveProperty('reason');
  });

  it('names nothing for a new chat from the web its own limit holds', async () => {
    const data = await firstWaitStatus(
      { kind: 'session-relay', newChat: true },
      { webChatsFull: () => true }
    );
    expect(data).not.toHaveProperty('reason');
  });
});

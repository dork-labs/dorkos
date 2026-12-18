/**
 * A call from an agent computer that needs a person's yes (spec
 * `space-computer-contract` §5.3, step W12): it waits with no live chat on the
 * home, its card on the person's Needs you list; a yes resumes it with the real
 * result; and one given up, or ended by a later boot, runs nothing and takes
 * its card back. The gate, the approval service and its store are real.
 *
 * @vitest-environment node
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import type { Db } from '@dorkos/db';
import { noopLogger } from '@dorkos/shared/logger';
import { createTestDb } from '@dorkos/test-utils/db';
import {
  composeRegistry,
  defineCapability,
  initCapabilityTierGate,
  resetCapabilityTierGate,
} from '../../../services/core/capabilities/index.js';
import { invokeCapabilityAsMcpResult } from '../../../services/core/capabilities/mcp-projection.js';
import { ApprovalService } from '../../../services/core/approvals/index.js';
import { CallAbandoned } from '../../../services/core/hub-relay/tools-receiver/index.js';
import { outcomeOf } from '../../../services/tools-port/outcome.js';
import { endHeldCall } from '../held-call-ending.js';

const AGENT = {
  agentPath: '/projects/prober',
  displayName: 'Prober',
  createdAt: new Date().toISOString(),
};

let db: Db;
let approvals: ApprovalService;
let ran: string[];

const registry = () =>
  composeRegistry(
    [
      {
        name: 'gated',
        capabilities: [
          defineCapability({
            id: 'gated.destroy',
            title: 'Destroy the thing',
            description: 'Deletes the named thing.',
            tier: 'destructive',
            area: null,
            input: z.object({ name: z.string() }),
            output: z.object({ deleted: z.string() }),
            surfaces: { mcp: { toolName: 'gated_destroy', servers: ['in-session'] } },
            invoke: async (_deps, input) => {
              ran.push((input as { name: string }).name);
              return { deleted: (input as { name: string }).name };
            },
          }),
        ],
      },
    ],
    { logger: noopLogger }
  );

/** Call the tool as a held wire call does: no live chat, the approval service to wait on. */
function call(signal: AbortSignal) {
  return invokeCapabilityAsMcpResult(
    registry(),
    'gated.destroy',
    { name: 'production' },
    { identity: AGENT, sessionId: 'remote-chat-1' },
    { approvals, signal }
  ).then(outcomeOf);
}

/** The card the call is waiting on, once it is on the person's list. */
async function card() {
  await vi.waitFor(() => expect(approvals.listPending()).toHaveLength(1));
  return approvals.listPending()[0]!;
}

beforeEach(() => {
  db = createTestDb();
  approvals = new ApprovalService(db);
  initCapabilityTierGate({ approvals });
  ran = [];
});

afterEach(() => resetCapabilityTierGate());

describe('a held call from an agent computer', () => {
  it('waits with its card on the person’s list, and a yes runs it', async () => {
    const signal = new AbortController().signal;
    const answer = call(signal);
    const waiting = await card();
    expect(ran).toEqual([]);
    approvals.grant(waiting.approvalId);
    const outcome = endHeldCall(db, await answer, signal, AGENT.agentPath);
    expect(outcome).toEqual({ ok: true, output: expect.stringContaining('production') });
    expect(ran).toEqual(['production']);
  });

  it('runs nothing and takes its card back when the computer gives it up', async () => {
    const abort = new AbortController();
    const answer = call(abort.signal);
    await card();
    abort.abort();
    const outcome = endHeldCall(db, await answer, abort.signal, AGENT.agentPath);
    // The check-back answer, as before, and no card left for anyone to answer.
    expect(outcome.ok && String(outcome.output)).toContain('approval_required');
    expect(approvals.listPending()).toEqual([]);
    expect(ran).toEqual([]);
  });

  it('answers call_abandoned when a later boot ends it', async () => {
    const abort = new AbortController();
    const answer = call(abort.signal);
    await card();
    abort.abort(new CallAbandoned());
    const outcome = endHeldCall(db, await answer, abort.signal, AGENT.agentPath);
    expect(outcome).toMatchObject({ ok: false, code: 'call_abandoned' });
    expect(approvals.listPending()).toEqual([]);
    expect(ran).toEqual([]);
  });
});

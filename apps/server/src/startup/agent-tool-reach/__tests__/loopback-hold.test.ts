/**
 * Holds for DorkOS tools on the loopback listener (spec
 * `computer-side-starts-alone` §5.1, C10-5b; proof D3; Security's H1, H2, H4,
 * H5; the architect's stop-mid-hold row). Each runtime's own live turn facts
 * (Codex, OpenCode, Doe) feed the surface; the hold is the shared one Claude
 * Code's tools use, over a real approval service.
 */
import { describe, expect, it, vi } from 'vitest';
import { createTestDb } from '@dorkos/test-utils/db';
import { ApprovalService, hashApprovalInput } from '../../../services/core/approvals/index.js';
import { CAPABILITY_APPROVAL_HOLD_CAP_MS } from '@dorkos/shared/constants';
import { awaitCapabilityApproval } from '../../../services/core/capabilities/capability-approval-hold.js';
import type {
  RuntimeToolCaller,
  RuntimeToolTurnFacts,
} from '../../../services/core/connections-lease/index.js';
import { CONNECTOR_RUNTIME_TOOL_TIMEOUT_MS } from '../../../services/runtimes/connector-tools.js';
import { CodexToolTurnContext } from '../../../services/runtimes/codex/tool-turn/tool-turn-context.js';
import { OpenCodeToolTurnContext } from '../../../services/runtimes/opencode/tool-turn/context.js';
import { DoeToolTurnContext } from '../../../services/runtimes/doe/tool-turn/context.js';
import { holdTestTurnRules } from '../../../__tests__/setup/turn-rules-wiring.js';
import type { LoopbackCaller } from '../../../services/core/connections-lease/index.js';
import { loopbackHold } from '../loopback-hold.js';

const LOSS = {
  bindingId: 'binding-1',
  runtime: 'codex' as const,
  reason: 'revoked',
  expiresAt: '2099-01-01T00:00:00.000Z',
  at: '2026-12-02T00:00:00.000Z',
};
/** A binding that stays current. */
const BOUND = () => true;
const caller = { principal: { claims: { kind: 'runtime' } } } as unknown as LoopbackCaller;

/** A principals port whose binding's live owner reads `read`. */
const principalsReading = (read: () => RuntimeToolTurnFacts) => ({
  resolveToolTurn: async () => ({ read }) as unknown as RuntimeToolCaller,
});

/** One live turn of each runtime, what it delivered, and a way to end it as that runtime does. */
function liveTurn(runtime: 'codex' | 'opencode' | 'doe') {
  const controller = new AbortController();
  const delivered: Array<{ type: string }> = [];
  const policy = { effectiveMode: 'default', chosenMode: 'default', unattended: false };
  if (runtime === 'codex') {
    const turn = new CodexToolTurnContext(
      () => true,
      () => policy,
      controller.signal
    );
    turn.setDelivery((events) => delivered.push(...(events as Array<{ type: string }>)));
    return { read: () => turn.read()!, end: () => turn.close(), lost: turn.leaseLost, delivered };
  }
  if (runtime === 'opencode') {
    // The turn holds its rules object, as every sent turn does (C16).
    holdTestTurnRules({ sessionId: 'chat-loopback', runId: 'run-loopback' });
    const turn = new OpenCodeToolTurnContext(
      () => true,
      () => 'default',
      { unattended: false, runId: 'run-loopback' },
      controller.signal,
      'chat-loopback'
    );
    turn.attach((event) => delivered.push(event as { type: string }));
    return {
      read: () => turn.read()!,
      end: () => controller.abort(),
      lost: turn.leaseLost,
      delivered,
    };
  }
  const queue = { push: (event: { type: string }) => delivered.push(event) };
  const turn = new DoeToolTurnContext(
    queue as unknown as ConstructorParameters<typeof DoeToolTurnContext>[0],
    controller.signal,
    () => true,
    policy
  );
  // Doe's lease-lost handler aborts its turn (execute-turn.ts).
  return {
    read: () => turn.read()!,
    end: () => controller.abort(),
    lost: () => controller.abort(),
    delivered,
  };
}

/** A fresh ask on a real approval service, as the gate mints it. */
function freshAsk(approvals: ApprovalService) {
  const ticket = approvals.request({
    wholeRequest: { arguments: {} },
    capabilityId: 'test.update',
    inputHash: hashApprovalInput({ subject: 'a' }),
    summary: 'Change the thing',
    requestingSession: { sessionId: 's1', cwd: '/work/a' },
  });
  const payload = {
    status: 'approval_required' as const,
    capabilityId: 'test.update',
    capabilityTitle: 'Change the thing',
    tier: 'destructive' as const,
    approvalId: ticket.approvalId,
    approvalToken: ticket.token,
    expiresAt: ticket.expiresAt,
    reason: 'no_approval' as const,
    message: 'Approval required.',
    retry: {
      channel: 'mcp-argument' as const,
      field: 'approvalToken' as const,
      instructions: 'Retry.',
    },
  };
  return { ticket, payload };
}

const cards = (turn: { delivered: Array<{ type: string }> }) =>
  turn.delivered.filter((event) => event.type === 'capability_approval_required');

describe('anything uncertain holds nothing: the poll answer, never a run (H4)', () => {
  const approvals = new ApprovalService(createTestDb());
  const signal = new AbortController().signal;

  it('when the binding has no live owner', async () => {
    const hold = loopbackHold(
      { resolveToolTurn: async () => Promise.reject(new Error('no owner')) },
      approvals,
      BOUND
    );
    await expect(hold(caller, signal)).resolves.toBeUndefined();
  });

  it('when the owner refuses its read', async () => {
    const hold = loopbackHold(
      principalsReading(() => {
        throw new Error('not current');
      }),
      approvals,
      BOUND
    );
    await expect(hold(caller, signal)).resolves.toBeUndefined();
  });

  it('when the turn is unattended', async () => {
    const turn = liveTurn('doe');
    const hold = loopbackHold(
      principalsReading(() => ({ ...turn.read(), unattended: true })),
      approvals,
      BOUND
    );
    await expect(hold(caller, signal)).resolves.toBeUndefined();
  });
});

describe('the surface comes from the server’s turn facts, never the call (H5)', () => {
  it('holds on the turn’s own queue and ends with the turn or the call', async () => {
    const turn = liveTurn('codex');
    const facts = turn.read();
    const call = new AbortController();
    const surface = await loopbackHold(
      principalsReading(turn.read),
      new ApprovalService(createTestDb()),
      BOUND
    )(caller, call.signal);
    expect(surface?.session).toBe(facts.session);
    expect(surface?.signal?.aborted).toBe(false);
    call.abort();
    expect(surface?.signal?.aborted).toBe(true);
  });

  it('reads whether anyone is there fresh, and a refused read means nobody', async () => {
    let refuse = false;
    const turn = liveTurn('doe');
    const surface = await loopbackHold(
      principalsReading(() => {
        if (refuse) throw new Error('gone');
        return turn.read();
      }),
      new ApprovalService(createTestDb()),
      BOUND
    )(caller, new AbortController().signal);
    expect(surface?.unattended?.()).toBe(false);
    refuse = true;
    expect(surface?.unattended?.()).toBe(true);
  });
});

describe.each(['codex', 'opencode', 'doe'] as const)(
  'a held call on %s (D3, H1, H2)',
  (runtime) => {
    it('waits, shows one card, and one answer returns it once', async () => {
      const approvals = new ApprovalService(createTestDb());
      const turn = liveTurn(runtime);
      const surface = (await loopbackHold(
        principalsReading(turn.read),
        approvals,
        BOUND
      )(caller, new AbortController().signal))!;
      const { ticket, payload } = freshAsk(approvals);
      const held = awaitCapabilityApproval({ ...surface, approvals }, payload);
      await vi.waitFor(() => expect(cards(turn)).toHaveLength(1));
      approvals.grant(ticket.approvalId);
      await expect(held).resolves.toBe('granted');
      expect(cards(turn)).toHaveLength(1);
    });

    it('ends when the turn stops: the card closes, the claim goes back, a later yes is not spent here', async () => {
      const approvals = new ApprovalService(createTestDb());
      const turn = liveTurn(runtime);
      const surface = (await loopbackHold(
        principalsReading(turn.read),
        approvals,
        BOUND
      )(caller, new AbortController().signal))!;
      const { ticket, payload } = freshAsk(approvals);
      const held = awaitCapabilityApproval({ ...surface, approvals }, payload);
      await vi.waitFor(() => expect(cards(turn)).toHaveLength(1));
      turn.end();
      await expect(held).resolves.toBe('timeout');
      // The out-of-band deliverer may claim the answer again: the dead call holds no claim.
      expect(approvals.claimVerdictDelivery(ticket.approvalId)).toBe(true);
      expect(approvals.grant(ticket.approvalId)).toBeUndefined();
    });

    it('ends when its binding is revoked mid-hold: the claim goes back, a later yes runs nothing here', async () => {
      const approvals = new ApprovalService(createTestDb());
      const turn = liveTurn(runtime);
      const surface = (await loopbackHold(
        principalsReading(turn.read),
        approvals,
        BOUND
      )(caller, new AbortController().signal))!;
      const { ticket, payload } = freshAsk(approvals);
      const held = awaitCapabilityApproval({ ...surface, approvals }, payload);
      await vi.waitFor(() => expect(cards(turn)).toHaveLength(1));
      turn.lost(LOSS);
      await expect(held).resolves.toBe('timeout');
      expect(approvals.claimVerdictDelivery(ticket.approvalId)).toBe(true);
    });

    it('a yes that lands as the call ends does not resume it: the claim goes back', async () => {
      const approvals = new ApprovalService(createTestDb());
      const turn = liveTurn(runtime);
      const call = new AbortController();
      const surface = (await loopbackHold(
        principalsReading(turn.read),
        approvals,
        BOUND
      )(caller, call.signal))!;
      const { ticket, payload } = freshAsk(approvals);
      const held = awaitCapabilityApproval({ ...surface, approvals }, payload);
      await vi.waitFor(() => expect(cards(turn)).toHaveLength(1));
      approvals.grant(ticket.approvalId);
      call.abort();
      await expect(held).resolves.toBe('timeout');
      expect(approvals.claimVerdictDelivery(ticket.approvalId)).toBe(true);
    });
  }
);

describe('the runtimes wait as long as a hold can last', () => {
  it('the tool timeout is longer than the hold cap', () => {
    expect(CONNECTOR_RUNTIME_TOOL_TIMEOUT_MS).toBeGreaterThan(CAPABILITY_APPROVAL_HOLD_CAP_MS);
  });
});

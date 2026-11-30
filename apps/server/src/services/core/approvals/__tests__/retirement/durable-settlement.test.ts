/** A held approval retires once in the original OpenCode stream and its SQLite record. */
import { expect, it, onTestFinished, vi } from 'vitest';
import { toolTurnFixture } from '../../../../runtimes/opencode/__tests__/tool-turn/fixture.js';
import { awaitCapabilityApproval } from '../../../capabilities/capability-approval-hold.js';
import {
  enforceCapabilityTier,
  initCapabilityTierGate,
  resetCapabilityTierGate,
} from '../../../capabilities/tier-enforcement.js';
import { SessionEventStore, SessionStateProjector } from '../../../../session/index.js';
import { feedProjector } from '../../../../session/session-event-normalizer.js';
import { retirementFixture } from './fixture.js';

it('retires a held card once and retains the same record after reopening SQLite', async () => {
  const f = await retirementFixture();
  onTestFinished(() => f.close());
  const turn = await toolTurnFixture();
  onTestFinished(() => turn.close());
  initCapabilityTierGate({ approvals: f.service });
  onTestFinished(resetCapabilityTierGate);

  const sessionId = 's1';
  const store = new SessionEventStore(f.db);
  const projector = new SessionStateProjector(sessionId);
  projector.enablePersistence(store, 'record');
  const stream = feedProjector(projector, turn.makeStream());
  await Promise.race([
    vi.waitFor(() => expect(turn.sidecar.client.session.promptAsync).toHaveBeenCalled()),
    stream.then(() => {
      throw new Error('The turn ended before its model request');
    }),
  ]);
  const caller = await turn.caller();
  const facts = caller.read();
  const action = {
    id: 'fixture.old.archive',
    title: 'Archive note',
    tier: 'destructive',
    area: null,
  } as const;
  const decision = enforceCapabilityTier({
    action,
    input: { note: 'example' },
    permission: null,
    retryChannel: 'mcp-argument',
    requestingSession: { sessionId: caller.sessionId, cwd: caller.workingDirectory },
  });
  if (decision.outcome !== 'approval_required') throw new Error('Expected an approval request');
  const approvalId = decision.payload.approvalId;
  const held = awaitCapabilityApproval(
    { approvals: f.service, session: facts.session, signal: facts.signal },
    decision.payload
  );
  await vi.waitFor(() =>
    expect(
      store.readAll(sessionId).filter((event) => event.type === 'capability_approval_required')
    ).toMatchObject([{ approval: { approvalId } }])
  );
  expect(f.service.retireRenamedActions([action.id])).toBe(1);
  await expect(held).resolves.toBe('expired');
  await turn.finish();
  await stream;
  expect(f.service.retireRenamedActions([action.id])).toBe(0);
  expect(f.service.claimVerdictDelivery(approvalId)).toBe(false);

  f.reopen();
  const reopened = new SessionEventStore(f.db);
  const events = reopened.readAll(sessionId);
  expect(events.filter((event) => event.type === 'capability_approval_required')).toMatchObject([
    { approval: { approvalId } },
  ]);
  expect(events.filter((event) => event.type === 'capability_approval_resolved')).toMatchObject([
    { approvalId, outcome: 'expired' },
  ]);
  expect(new Set(events.map((event) => event.seq)).size).toBe(events.length);
  expect(reopened.readAll('another-chat')).toEqual([]);
});

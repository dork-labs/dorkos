/** A clean-start card an earlier version left open ends at startup (DOR-3349). */
import path from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { formatApprovalVerdict } from '../../../../runtimes/shared/approval-verdict-block.js';
import {
  describeApprovalCapability,
  endCleanStartCards,
} from '../../../../../startup/describe-approval-capability.js';
import { startApprovalVerdictDelivery, type VerdictWake } from '../../approval-verdict-delivery.js';
import { retirementFixture, type RetirementFixture } from './fixture.js';

/** The card's id, as the earlier version saved it. */
const CARD = 'chat.start_spin_off.clear_mark';

let f: RetirementFixture;
beforeEach(async () => {
  f = await retirementFixture();
});
afterEach(async () => {
  await f.close();
});

it('takes the open card away, takes no yes for it, and tells the chat it can ask again', () => {
  const card = f.service.request({
    wholeRequest: { arguments: {} },
    capabilityId: CARD,
    inputHash: 'spin-off-clear:made-up.hash',
    summary: 'Allow, and it starts without the limits.',
    requestingSession: { sessionId: 'made-up-launcher', cwd: path.dirname(f.file) },
  });
  const other = f.ask('fixture.current.delete', 'other');
  // The call that waited on it held its answer, and died with the restart.
  f.service.claimVerdictDelivery(card.approvalId);
  f.reopen();
  f.service.releaseStaleVerdictClaims();
  const woken: Parameters<VerdictWake>[0][] = [];
  const stop = startApprovalVerdictDelivery(f.service, (wake, claim) => {
    if (!claim()) return false;
    woken.push(wake);
    return true;
  });
  try {
    expect(endCleanStartCards(f.service)).toBe(1);
  } finally {
    stop();
  }
  expect(f.service.listPending().map((row) => row.approvalId)).toEqual([other.approvalId]);
  expect(f.service.grant(card.approvalId)).toBeDefined();
  expect(woken.map((wake) => wake.start.sessionId)).toEqual(['made-up-launcher']);
  expect(formatApprovalVerdict(woken[0]!.start.approvalVerdict!)).toContain('ask again');
  // Its title still reads in Activity.
  expect(describeApprovalCapability(undefined, CARD)?.title).toBe(
    'An agent wants to start a new chat'
  );
});

/**
 * @vitest-environment node
 *
 * Who stopped or answered a remote run is the home's record (spec
 * `space-computer-contract` §5.2; Security's rule for W16): each stop and
 * answer through a computer's face writes one audit row whose actor is the
 * request's own scope, naming the computer and the run; nothing the computer
 * answers names who.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Db } from '@dorkos/db';
import { createTestDb } from '@dorkos/test-utils/db';
import type { RemoteComputerFace } from '../../../services/core/hub-relay/remote-face/remote-face.js';
import { AccountIds } from '../../../services/record/audit/account-ids.js';
import { runWithAuditActor } from '../../../services/record/audit/audit-context.js';
import { AuditLog } from '../../../services/record/audit/audit-log.js';
import { initAuditTrail, resetAuditTrail } from '../../../services/record/audit/audit-trail.js';
import { recordUnusedAnswer, recordedControls } from '../remote-run-controls.js';

const HOST = 'dork:host:01KJXYKJYW4N8QGQ5W4GB6YH01';
const RUN = '01KJXYKJYW4N8QGQ5W4GB6YR01';
const SAM = { kind: 'person', accountId: 'acct-sam', name: 'Sam' } as const;

let db: Db;
beforeEach(() => {
  db = createTestDb();
  initAuditTrail({
    log: new AuditLog(db),
    accounts: new AccountIds({ db, installId: 'inst-1', readOwnerAccount: () => null }),
  });
});
afterEach(() => resetAuditTrail());

/** A computer's face that answers as given, and claims nothing about who. */
const face = {
  stop: async () => ({ outcome: 'closed', runtime: 'claude-code' }),
  answer: async () => true,
} as unknown as RemoteComputerFace;

/** The audit rows written. */
const rows = () =>
  db.$client
    .prepare(
      'select actor_id, actor_kind, action, outcome, target_id, container_id from audit_events'
    )
    .all();

describe('a remote run’s stop and answer, recorded on the home', () => {
  it('names the request’s own actor, the computer and the run', async () => {
    const controls = recordedControls(face, HOST);
    await runWithAuditActor({ actor: SAM, surface: 'http' }, async () => {
      await controls.stop(RUN);
      await controls.answer(RUN, 'toolu_1', { kind: 'tool', approved: true });
    });
    const common = { actor_id: 'acct-sam', actor_kind: 'person', target_id: RUN };
    expect(rows()).toEqual([
      { ...common, action: 'hub.relay.turn.stop', outcome: 'ok', container_id: HOST },
      { ...common, action: 'hub.relay.turn.answer', outcome: 'ok', container_id: HOST },
    ]);
  });

  it('keeps a stop of one background item before it is sent, and none for a whole run', async () => {
    const order: string[] = [];
    const sending = {
      stop: async (_runId: string, item?: string) => {
        order.push(`sent ${item ?? 'the run'}`);
        return { outcome: 'closed', runtime: 'claude-code' };
      },
    } as unknown as RemoteComputerFace;
    const controls = recordedControls(sending, HOST, (runId, item) => {
      order.push(`kept ${runId} ${item}`);
    });
    await controls.stop(RUN, 'bash-1');
    await controls.stop(RUN);
    expect(order).toEqual([`kept ${RUN} bash-1`, 'sent bash-1', 'sent the run']);
  });

  it('tells the person, in Activity, of an answer a computer’s restart left unused (D19)', () => {
    recordUnusedAnswer(HOST, RUN);
    expect(rows()).toEqual([
      expect.objectContaining({
        action: 'hub.relay.turn.answer_unused',
        outcome: 'failed',
        target_id: RUN,
        container_id: HOST,
      }),
    ]);
  });
});

/**
 * @vitest-environment node
 *
 * The status handler's release wiring at startup (spec
 * `space-computer-contract` §5.2 item 6, W15; Security's Should on #6211): a
 * run a computer's status puts back in line is let go on that computer's own
 * face, by its channel id, so its next start renders fresh; a run it leaves
 * alone is not.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createTestDb } from '@dorkos/test-utils/db';
import { homeComputers } from '../../services/core/hub-relay/index.js';
import { installComputerFaces } from '../../services/core/hub-relay/remote-face/computer-faces.js';
import { installRunRecord, uninstallRunRecord } from '../../services/runs/index.js';
import type { RunStore } from '../../services/runs/run-store.js';
import { remoteRunLeases } from '../../services/runs/remote-runs/remote-lease.js';
import { remoteRunOwner } from '../../services/runs/wire-receipts/remote-owner.js';
import { reconcileRemoteRuns } from '../computers/remote-reconcile.js';

const RECORD = '01KJXYKJYW4N8QGQ5W4GB6YH71';
const BOOT = '01KJXYKJYW4N8QGQ5W4GB6YB71';
const COMPUTER = 'computer-release-1';

let store: RunStore;
let released: { computerId: string; runId: string }[];

beforeEach(() => {
  store = installRunRecord(createTestDb(), { epoch: 'home-boot', ownerHolds: () => true });
  released = [];
  installComputerFaces({
    release: (computerId, runId) => released.push({ computerId, runId }),
    releaseRun: () => {},
    for: () => null,
  });
});
afterEach(() => {
  installComputerFaces(null);
  uninstallRunRecord();
});

/** A run sent to the computer's boot, still `starting`. */
function sentRun(): string {
  const queued = store.create({
    chatKey: `chat-${Math.random()}`,
    status: 'queued',
    openedBy: 'caller',
    origin: null,
  });
  const owner = remoteRunOwner(`dork:host:${RECORD}`, BOOT);
  const run = store.move(queued, 'starting', { ownerEpoch: owner, leaseUntil: null });
  remoteRunLeases.lease(run.id);
  return run.id;
}

/** The computer's status, as the home applied it. */
function applied(statusId: string, held: string[]): void {
  homeComputers.reports.apply(COMPUTER, statusId, {
    bootId: BOOT,
    held: held.map((runId) => ({ runId, rulesVersion: 1 })),
    owed: [],
    owedMore: false,
    chats: [],
    facts: [],
    factsMore: false,
    asks: [],
    runtimes: [],
    outboxFull: false,
  });
}

describe('the status handler at startup', () => {
  it('lets go of a run it puts back in line on that computer’s face, and of no other', () => {
    const lost = sentRun();
    const held = sentRun();
    applied('01KJXYKJYW4N8QGQ5W4GB6YS01', [held]);
    reconcileRemoteRuns(RECORD, COMPUTER);
    // Back in line (the installed record's worker may then settle it): no longer sent.
    expect(store.get(lost)?.status).not.toBe('starting');
    expect(store.get(held)?.status).toBe('starting');
    expect(released).toEqual([{ computerId: COMPUTER, runId: lost }]);
  });
});

/**
 * Where signing everyone out sits in taking an assignment
 * (`hub-assignment-sync.ts`): before the hub serves the new proof, serves at
 * all, or confirms; on a waking hub and on one already serving; and a failure
 * leaves the hub refusing, the counter unapplied, until a later read succeeds.
 */
import type { IncomingMessage } from 'node:http';

import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import type { HubAssignment, HubSecretSettingWritten } from '@dork-labs/cloud-api';

import { env } from '../../../../env.js';

/** This server's role, read by `currentServerRole`; set per test, put back after. */
const startingRole = env.DORKOS_SERVER_ROLE;
const role = {
  set value(next: typeof env.DORKOS_SERVER_ROLE) {
    env.DORKOS_SERVER_ROLE = next;
  },
};
afterAll(() => {
  env.DORKOS_SERVER_ROLE = startingRole;
});
role.value = 'hub';

const sync = await import('../hub-assignment-sync.js');
const serving = await import('../hub-serving.js');
const inFlight = await import('../hub-in-flight.js');

const HOST = 'hub-1.example.invalid';
const OLD_PROOF = { header: 'x-example-proof', secret: 'a'.repeat(40) };
const NEW_PROOF = { header: 'x-example-proof', secret: 'b'.repeat(40) };

/** An assigned assignment with `proof`, carrying `epoch` when given. */
function assigned(
  assignmentId: string,
  proof: typeof OLD_PROOF,
  epoch?: number
): Extract<HubAssignment, { state: 'assigned' }> {
  return {
    state: 'assigned',
    assignmentId,
    assignedAt: '2026-11-03T09:00:00Z',
    ownerAccountId: 'acct_1',
    issuer: 'https://accounts.example.invalid',
    address: `https://${HOST}`,
    frontDoorProof: proof,
    ...(epoch === undefined
      ? {}
      : { sessionsEndEpoch: epoch, sessionsEndExposureSince: '2026-12-01T10:00:00Z' }),
  };
}

const LISTED: HubSecretSettingWritten[] = [
  { kind: 'provider-key', provider: 'anthropic', writtenAt: '2026-12-02T09:00:00Z' },
];

/** Whether a request through the front door with `proof` is let in now. */
function admits(proof: typeof OLD_PROOF): boolean {
  const req = {
    url: '/api/config',
    method: 'GET',
    headers: { host: HOST },
    rawHeaders: ['host', HOST, proof.header, proof.secret],
  } as unknown as IncomingMessage;
  return serving.admitHubRequest(req) === null;
}

/** A hub whose other steps all succeed, recording what happened in order. */
function hub(read: () => HubAssignment) {
  const events: string[] = [];
  const confirmed: Parameters<
    import('../hub-assignment-sync.js').HubAssignmentSyncDeps['confirm']
  >[] = [];
  let applied = {
    epoch: 0,
    exposureSince: null as string | null,
    secretsListed: [] as HubSecretSettingWritten[],
  };
  let failApply = false;
  const deps: import('../hub-assignment-sync.js').HubAssignmentSyncDeps = {
    readAssignment: async () => read(),
    confirm: async (...args) => {
      events.push('confirm');
      confirmed.push(args);
    },
    signingPublicKey: () => 'k'.repeat(43),
    ownerExists: () => true,
    createOwner: async () => {},
    linkOwner: async () => {},
    readPin: () => ({
      ownerAccountId: 'acct_1',
      issuer: 'https://accounts.example.invalid',
      pinnedAt: '2026-11-03T09:00:00Z',
    }),
    writePin: () => {},
    sessionsEnd: {
      applied: () => applied,
      apply: async (request) => {
        events.push(
          `apply: ${serving.hubServingState().state}, old proof ${admits(OLD_PROOF)}, new proof ${admits(NEW_PROOF)}`
        );
        if (failApply) throw new Error('made to fail');
        applied = {
          epoch: request.epoch,
          exposureSince: request.exposureSince,
          secretsListed: LISTED,
        };
      },
    },
  };
  return {
    deps,
    events,
    confirmed,
    failNextApply: (fail: boolean) => void (failApply = fail),
    applied: () => applied,
  };
}

beforeEach(() => {
  role.value = 'hub';
  serving.resetHubServingStateForTests();
});

describe('a raised sign-out counter', () => {
  it('on a waking hub: signs everyone out before it serves or confirms, then confirms the counter', async () => {
    const h = hub(() => assigned('asg_1', NEW_PROOF, 1));
    expect(await sync.syncHubAssignment(h.deps)).toEqual({
      kind: 'serving',
      assignmentId: 'asg_1',
    });
    expect(h.events).toEqual(['apply: starting, old proof false, new proof false', 'confirm']);
    expect(h.confirmed[0]![2]).toEqual({ sessionsEndEpoch: 1, secretSettingsWrittenSince: LISTED });
    expect(admits(NEW_PROOF)).toBe(true);
  });

  it('on a serving hub: stops serving the old proof first, and serves only once it is applied', async () => {
    let next = assigned('asg_1', OLD_PROOF);
    const h = hub(() => next);
    await sync.syncHubAssignment(h.deps);
    expect(admits(OLD_PROOF)).toBe(true);

    next = assigned('asg_2', NEW_PROOF, 1);
    expect(await sync.syncHubAssignment(h.deps)).toEqual({
      kind: 'serving',
      assignmentId: 'asg_2',
    });
    expect(h.events).toEqual([
      'confirm',
      'apply: starting, old proof false, new proof false',
      'confirm',
    ]);
    expect(h.confirmed[0]![2]).toBeUndefined();
    expect(admits(NEW_PROOF)).toBe(true);
  });

  it('a failed sign-out leaves the hub refusing and unconfirmed, and the next read runs it again', async () => {
    let next = assigned('asg_1', OLD_PROOF);
    const h = hub(() => next);
    await sync.syncHubAssignment(h.deps);
    next = assigned('asg_2', NEW_PROOF, 1);
    h.failNextApply(true);

    expect(await sync.syncHubAssignment(h.deps)).toEqual({ kind: 'unchanged', reason: 'failed' });
    expect(serving.hubServingState().state).toBe('starting');
    expect([admits(OLD_PROOF), admits(NEW_PROOF)]).toEqual([false, false]);
    expect(h.applied().epoch).toBe(0);
    expect(h.events.filter((e) => e === 'confirm')).toHaveLength(1);

    h.failNextApply(false);
    expect(await sync.syncHubAssignment(h.deps)).toMatchObject({ kind: 'serving' });
    expect(h.applied().epoch).toBe(1);
    expect(h.confirmed.at(-1)![2]).toMatchObject({ sessionsEndEpoch: 1 });
  });

  it('an applied counter is not applied again, but every later confirmation still carries it', async () => {
    let next = assigned('asg_1', OLD_PROOF, 1);
    const h = hub(() => next);
    await sync.syncHubAssignment(h.deps);
    next = assigned('asg_2', NEW_PROOF, 1);
    await sync.syncHubAssignment(h.deps);
    expect(h.events.filter((e) => e.startsWith('apply'))).toHaveLength(1);
    expect(h.confirmed.map((c) => c[2])).toEqual([
      { sessionsEndEpoch: 1, secretSettingsWrittenSince: LISTED },
      { sessionsEndEpoch: 1, secretSettingsWrittenSince: LISTED },
    ]);
  });

  it('waits for requests already admitted before signing out', async () => {
    const h = hub(() => assigned('asg_1', NEW_PROOF, 1));
    const finished = inFlight.noteHubRequest();
    const syncing = sync.syncHubAssignment(h.deps);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(h.events).toEqual([]);
    finished();
    expect(await syncing).toMatchObject({ kind: 'serving' });
    expect(h.events[0]).toMatch(/^apply/);
  });

  it('refuses, the counter unapplied, when a request in flight does not finish in time', async () => {
    const h = hub(() => assigned('asg_1', NEW_PROOF, 1));
    h.deps.sessionsEnd.drainTimeoutMs = 20;
    const finished = inFlight.noteHubRequest();
    expect(await sync.syncHubAssignment(h.deps)).toEqual({ kind: 'unchanged', reason: 'failed' });
    expect(h.events).toEqual([]);
    expect(h.applied().epoch).toBe(0);
    expect(serving.hubServingState().state).toBe('starting');
    finished();
  });
});

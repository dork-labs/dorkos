/**
 * @vitest-environment node
 *
 * A pause another computer does not acknowledge, over the home's real run
 * record and audit log (spec `space-computer-contract` §5.6, §5.8; W19, G7;
 * Security's conditions 6 and 7): a home that just started counts the
 * computer not ready, sends it the pause, stops only that agent's runs there
 * after 5 seconds, marks the computer at the deadline, and clears it on an
 * answer, with a row for each naming the computer.
 */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { eq, turnRuns, type Db } from '@dorkos/db';
import { createTestDb } from '@dorkos/test-utils/db';
import type { RulesChannel } from '../../../services/core/hub-relay/rules-copy/home-rules.js';
import {
  initAgentPause,
  resetAgentPause,
  type AgentPauseService,
} from '../../../services/mesh/pause/agent-pause.js';
import { setRemotePauseHook } from '../../../services/mesh/pause/wire-agent-pause.js';
import { AccountIds } from '../../../services/record/audit/account-ids.js';
import { AuditLog } from '../../../services/record/audit/audit-log.js';
import { initAuditTrail, resetAuditTrail } from '../../../services/record/audit/audit-trail.js';
import { installRunRecord, uninstallRunRecord } from '../../../services/runs/index.js';
import { remoteRunOwner } from '../../../services/runs/wire-receipts/remote-owner.js';
import {
  composeRemotePauses,
  computerUnhealthy,
  type RemotePausesInput,
} from '../remote-pauses.js';

const COMPUTER = 'computer-pause-1';
const HOST_ID = '01KJXYKJYW4N8QGQ5W4GB6YH01';
const HOST = `dork:host:${HOST_ID}`;
const OTHER_HOST = 'dork:host:01KJXYKJYW4N8QGQ5W4GB6YH02';
const BOOT = '01KJXYKJYW4N8QGQ5W4GB6YB01';
const AGENT = '01HZY8X3K7Q4M2N6P9R5T1V0WB';
const OTHER_AGENT = '01HZY8X3K7Q4M2N6P9R5T1V0WC';

let db: Db;
beforeEach(() => {
  vi.useFakeTimers();
  db = createTestDb();
  initAuditTrail({
    log: new AuditLog(db),
    accounts: new AccountIds({ db, installId: 'inst-1', readOwnerAccount: () => null }),
  });
  initAgentPause({
    isPaused: (id: string) => (id === AGENT ? { agentId: id } : undefined),
  } as unknown as AgentPauseService);
});
afterEach(() => {
  setRemotePauseHook(undefined);
  resetAgentPause();
  uninstallRunRecord();
  resetAuditTrail();
  vi.useRealTimers();
});

const rows = () =>
  db.$client
    .prepare(
      "select action, outcome, target_id, container_id from audit_events where action like 'hub.relay.agent.pause%' or action like 'hub.relay.computer.%'"
    )
    .all();

it('stops, marks and clears, each on the record, from a restarted home (G7)', async () => {
  const store = installRunRecord(db, { epoch: 'home-boot', ownerHolds: () => true });
  const runOf = (agentId: string, host: string) => {
    const run = store.create({
      chatKey: `chat-${agentId}-${host}`,
      status: 'queued',
      openedBy: 'caller',
      origin: null,
    });
    db.update(turnRuns)
      .set({ status: 'running', agentId, runtime: 'codex', ownerEpoch: remoteRunOwner(host, BOOT) })
      .where(eq(turnRuns.id, run.id))
      .run();
    return run.id;
  };
  const paused = runOf(AGENT, HOST);
  runOf(OTHER_AGENT, HOST);
  runOf(AGENT, OTHER_HOST);

  let silent = true;
  const channel: RulesChannel = {
    computerId: COMPUTER,
    sendControl: async (_features, encode, parse) => {
      if (silent) return new Promise(() => {});
      const { request } = JSON.parse(encode('c1')!);
      return {
        ok: true,
        body: parse({ agentId: request.agentId, paused: request.op === 'agent.pause' }),
      };
    },
  };
  let report: (computerId: string) => void = () => {};
  const input: RemotePausesInput = {
    computers: {
      channelOf: () => COMPUTER,
      hostOfChannel: () => HOST_ID,
      placementHostOf: () => HOST,
    },
    placements: {
      placedOn: () => [{ agentId: AGENT }],
    } as unknown as RemotePausesInput['placements'],
    rules: {
      views: { onComputer: () => [{ run: { agentId: AGENT }, endsAt: 60_000 }] },
    } as unknown as RemotePausesInput['rules'],
    channel: () => channel,
    onReport: (listener) => void (report = listener),
    bootOf: () => BOOT,
    steady: () => 0,
  };
  composeRemotePauses(input);
  expect(computerUnhealthy(COMPUTER)).toBe(true);

  report(COMPUTER);
  await vi.advanceTimersByTimeAsync(5_000);
  // Nothing confirmed the stop, so its row does not claim it worked.
  const stop = {
    action: 'hub.relay.agent.pause_unacknowledged',
    outcome: 'failed',
    target_id: paused,
    container_id: HOST,
  };
  expect(rows()).toEqual([stop]);

  await vi.advanceTimersByTimeAsync(55_000);
  const mark = {
    action: 'hub.relay.computer.unhealthy',
    outcome: 'failed',
    target_id: AGENT,
    container_id: HOST,
  };
  expect(rows()).toEqual([stop, mark]);

  silent = false;
  report(COMPUTER);
  await vi.advanceTimersByTimeAsync(0);
  expect(computerUnhealthy(COMPUTER)).toBe(false);
  expect(rows()).toEqual([
    stop,
    mark,
    expect.objectContaining({
      action: 'hub.relay.computer.healthy',
      outcome: 'ok',
      target_id: HOST,
    }),
  ]);
});

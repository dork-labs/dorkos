/**
 * An agent's pause and resume on the computer it is placed on, and the config
 * notice to every computer, composed for a home (spec
 * `space-computer-contract` §5.8, §5.6; step W19).
 *
 * - **Told.** Each pause and resume the space decides reaches the computer as
 *   `agent.pause` or `agent.resume` (`remote-pauses.ts`), and the agent's live
 *   runs there get a new copy: `paused: true` as a stricter change, or without
 *   it on a resume.
 * - **Not acknowledged in 5 seconds:** each live run of the agent on that
 *   computer is stopped as DorkOS's own stop, one audit row per run naming the
 *   computer and why (G7; Security, W19 condition 6).
 * - **Not acknowledged by the copy's end:** the computer is marked unhealthy,
 *   with an audit row, and every run bound for it waits `computer_not_ready`
 *   until it answers a pause or resume again. That answer clears the mark,
 *   with an audit row, and wakes the runs that wait.
 * - **The config notice** (`remote-config.ts`) goes after each computer's
 *   first status and on every change of the home's config that the view shows.
 * - **The mark is in memory.** A home that just started counts every computer
 *   not ready until it has acknowledged the state of every agent placed there
 *   and the newest config view (the lead's ruling; Security, W19 condition 7):
 *   its first status sends both, and its runs wait `computer_not_ready` until
 *   it answers.
 *
 * @module startup/computers/remote-pauses
 */
import { logger } from '../../lib/logger.js';
import { computerConfigViewOf } from '@dorkos/shared/wire/pause-config';
import { configReader } from '../../services/core/config-port.js';
import { computerConnection } from '../../services/core/hub-relay/index.js';
import { RemoteConfig } from '../../services/core/hub-relay/remote-face/remote-config.js';
import { RemotePauses } from '../../services/core/hub-relay/remote-face/remote-pauses.js';
import type {
  HomeRules,
  RulesChannel,
} from '../../services/core/hub-relay/rules-copy/home-rules.js';
import { remoteRunRules } from '../../services/core/hub-relay/rules-copy/remote-run-rules.js';
import { agentPause } from '../../services/mesh/pause/agent-pause.js';
import { setRemotePauseHook } from '../../services/mesh/pause/wire-agent-pause.js';
import { auditTrail, recordAudit } from '../../services/record/audit/audit-trail.js';
import { getRunRecord } from '../../services/runs/index.js';
import { isOwnedByHost } from '../../services/runs/wire-receipts/remote-owner.js';
import { spaceComputerStore, type PlacementSync } from '../../services/space-computers/index.js';
import { hostRefOf } from '@dorkos/shared/space-computers';

/** What the pauses read of the home's computer records. */
interface ComputerRecords {
  /** The channel id of the computer a `dork:host:` reference names, or `null`. */
  channelOf(hostRef: string): string | null;
  /** The record id of the computer on a channel, or `null`. */
  hostOfChannel(computerId: string): string | null;
  /** The computer an agent is placed on, as a host reference, or `undefined`. */
  placementHostOf(agentId: string): string | undefined;
}

/** What composing the pauses needs. */
export interface RemotePausesInput {
  /** The home's computer records. */
  readonly computers: ComputerRecords;
  /** The placements, by computer. */
  readonly placements: Pick<PlacementSync, 'placedOn'>;
  /** The home's rules copies, for the end of an agent's copy on a computer. */
  readonly rules: Pick<HomeRules, 'views'>;
  /** The computer's live connection, or `null` while it is away. */
  channel(computerId: string): RulesChannel | null;
  /** Hear each status the home applied, by the computer's channel id. */
  onReport(listener: (computerId: string) => void): void;
  /** The boot the computer's latest status came from; `undefined` before one. */
  bootOf(computerId: string): string | undefined;
  /** The home's steady clock. */
  steady(): number;
}

/** Computers that left a pause unacknowledged past its copy's end, by channel id. */
const unhealthy = new Set<string>();
/** Computers that acknowledged every placed agent's state and the config since this home started. */
const confirmed = new Set<string>();
/** Whether this server composed the pauses: only a home counts its computers unconfirmed. */
let composed = false;

/**
 * Whether a computer's runs wait `computer_not_ready` for a pause: it has not
 * yet acknowledged its agents' states and the config since this home started,
 * or it left a pause unacknowledged past its copy's end and has not answered
 * one since.
 *
 * @param computerId - The computer's channel id.
 */
export function computerUnhealthy(computerId: string): boolean {
  return unhealthy.has(computerId) || (composed && !confirmed.has(computerId));
}

/** Every computer this home has a live record and a channel for. */
function linkedChannels(): string[] {
  const records = spaceComputerStore()?.all() ?? [];
  return records
    .filter((record) => record.unlinkedAt === null && record.channelComputerId !== null)
    .map((record) => record.channelComputerId as string);
}

/** The home's system actor, as a stop request's `dork:` reference. */
function systemBy(): `dork:${string}` | undefined {
  const system = auditTrail()?.accounts.system();
  return system ? `dork:${system.kind}:${system.accountId}` : undefined;
}

/** One audit row about a computer and a pause. */
function recordPauseRow(
  hostRef: string,
  what: {
    action: string;
    summary: string;
    runId?: string;
    agentId?: string;
    outcome: 'ok' | 'failed';
  }
): void {
  const system = auditTrail()?.accounts.system();
  recordAudit({
    ...(system ? { actor: system } : {}),
    source: { surface: 'relay' },
    action: what.action,
    operation: 'execute',
    outcome: what.outcome,
    target: what.runId
      ? { type: 'run', id: what.runId, containerId: hostRef }
      : what.agentId
        ? { type: 'agent', id: what.agentId, containerId: hostRef }
        : { type: 'computer', id: hostRef },
    summary: what.summary,
  });
}

/**
 * Stop each live run of the agent on that computer, as DorkOS's own stop.
 *
 * @param hostRef - The computer, as a host reference.
 * @param agentId - The agent.
 */
function stopAgentRunsOn(hostRef: string, agentId: string): void {
  const record = getRunRecord();
  if (!record) return;
  const by = systemBy();
  for (const run of record.store.liveRuns()) {
    if (run.agentId !== agentId || !isOwnedByHost(run.ownerEpoch, hostRef)) continue;
    const row = (outcome: 'ok' | 'failed') =>
      recordPauseRow(hostRef, {
        action: 'hub.relay.agent.pause_unacknowledged',
        summary: 'Stopped a run: its computer did not acknowledge a pause',
        runId: run.id,
        outcome,
      });
    void record.port.stop(run.id, by).then(
      // Only a stop the runtime confirmed is `ok`; an unanswered one is not.
      (receipt) =>
        row(receipt?.outcome === 'acked' || receipt?.outcome === 'closed' ? 'ok' : 'failed'),
      (error: unknown) => {
        row('failed');
        logger.warn(
          '[SpaceComputers] could not stop a run its computer left paused unacknowledged',
          {
            error: (error as Error).name,
          }
        );
      }
    );
  }
}

/**
 * Compose the pauses on other computers for this home.
 *
 * @param input - The computer records, placements, rules copies and channels.
 */
export function composeRemotePauses(input: RemotePausesInput): RemotePauses {
  const { computers } = input;
  const hostRefOfChannel = (computerId: string) => {
    const hostId = computers.hostOfChannel(computerId);
    return hostId === null ? null : hostRefOf(hostId);
  };
  const pauses = new RemotePauses({
    channel: input.channel,
    computerOf: (agentId) => {
      const host = computers.placementHostOf(agentId);
      return host === undefined ? null : computers.channelOf(host);
    },
    placedOn: (computerId) => {
      const hostId = computers.hostOfChannel(computerId);
      return hostId === null ? [] : input.placements.placedOn(hostId).map((one) => one.agentId);
    },
    isPaused: (agentId) => {
      const service = agentPause();
      return service ? service.isPaused(agentId) !== undefined : undefined;
    },
    copyEnds: (computerId, agentId) => {
      const ends = input.rules.views
        .onComputer(computerId)
        .filter((view) => view.run.agentId === agentId)
        .map((view) => view.endsAt);
      return ends.length === 0 ? null : Math.max(...ends);
    },
    unacknowledged: (computerId, agentId) => {
      const hostRef = hostRefOfChannel(computerId);
      if (hostRef !== null) stopAgentRunsOn(hostRef, agentId);
    },
    unhealthy: (computerId, agentId) => {
      if (unhealthy.has(computerId)) return;
      unhealthy.add(computerId);
      recordPauseRow(hostRefOfChannel(computerId) ?? computerId, {
        action: 'hub.relay.computer.unhealthy',
        summary: 'A computer did not acknowledge an agent’s pause: its runs wait until it does',
        agentId,
        outcome: 'failed',
      });
    },
    answered: (computerId) => {
      if (!unhealthy.delete(computerId)) return;
      recordPauseRow(hostRefOfChannel(computerId) ?? computerId, {
        action: 'hub.relay.computer.healthy',
        summary: 'A computer acknowledged a pause again: its runs may start',
        outcome: 'ok',
      });
      getRunRecord()?.effects.wakeAllStarts();
    },
    steady: () => input.steady(),
  });
  setRemotePauseHook((agentId, paused) => {
    // The copy and the pause go side by side: neither waits on the other's answer.
    const told = Promise.all([
      remoteRunRules()?.pauseChanged(agentId, paused),
      pauses.changed(agentId, paused),
    ]);
    void told.catch((error: unknown) => {
      logger.warn('[SpaceComputers] could not tell another computer of a pause', {
        error: (error as Error).name,
      });
    });
  });
  const config = new RemoteConfig({
    channel: input.channel,
    agreed: (computerId) => computerConnection(computerId)?.agreedFeatures ?? [],
    computers: linkedChannels,
    view: () => computerConfigViewOf(configReader().getAll()),
  });
  configReader()?.onChange(() => {
    void config.changed().catch((error: unknown) => {
      logger.warn('[SpaceComputers] could not send computers the config notice', {
        error: (error as Error).name,
      });
    });
  });
  input.onReport((computerId) => {
    const bootId = input.bootOf(computerId);
    if (bootId === undefined) return;
    const sent = Promise.all([
      pauses.statusApplied(computerId, bootId),
      config.statusApplied(computerId, bootId),
    ]);
    void sent
      .then(() => {
        if (confirmed.has(computerId) || !pauses.settled(computerId)) return;
        if (!config.settled(computerId)) return;
        confirmed.add(computerId);
        getRunRecord()?.effects.wakeAllStarts();
      })
      .catch((error: unknown) => {
        logger.warn('[SpaceComputers] could not send a computer the pauses it was owed', {
          error: (error as Error).name,
        });
      });
  });
  composed = true;
  return pauses;
}

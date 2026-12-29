/**
 * The relay request server's dependencies, wired to the live server: Mesh,
 * the runtime registry, the session-origin overlays, the launch service, the
 * durable stream and the audit trail.
 *
 * Everything is read when a request arrives, never when this module loads, and
 * nothing is cached between requests. Until the server has handed over its
 * startup pieces ({@link SessionRelayWiring}) there are no agents, so every
 * request is answered as not found.
 *
 * @module services/core/session-relay/live-deps
 */
import type { KitRunner } from '../capability-kit/capability-kit.js';
import type { KitToolIdOf } from './wire-clients/kit-server.js';
import type { MeshCore } from '@dorkos/mesh';
import type { Session } from '@dorkos/shared/types';
import { xdgConfigHome } from '@dorkos/shared/run-later-places';
import type { AuditActor } from '@dorkos/shared/audit-schemas';
import { boundaryRefusal } from '../../../lib/route-utils.js';
import { parseResumeCursor } from '../../../lib/stream-cursor.js';
import { runtimeRegistry } from '../runtime-registry.js';
import type { BroadcastAudience } from '../event-fan-out.js';
import { aggregateSessionList } from '../../session/catalog/aggregate-session-list.js';
import { sessionExists } from '../../session/launch/session-exists.js';
import {
  applySessionOriginOverlays,
  type SessionOriginResolvers,
} from '../../session/origin/session-origin-overlays.js';
import { clearQueuedMessages } from '../../session/queued-message-edits.js';
import { resolveSessionCwdOrNull } from '../../session/resolution/resolve-read-cwd.js';
import { resolveSettingsKey } from '../../session/resolution/session-settings-overlay.js';
import { peekProjector } from '../../session/session-state-projector.js';
import type { TurnAnswer } from '@dorkos/shared/turn-answer';
import type { AnswerRuntime } from '../../../lib/computer/answer-at-runtime.js';
import type { PendingApprovalCard } from './approval-challenges.js';
import { bumpSignCount, readApprovalKeys } from './approval-key-store.js';
import { readRelayPin } from './pin-store.js';
import { relayApprovableCard } from './relay-approvable.js';
import { relayAuditWriter } from './relay-audit.js';
import { relayHomeDir, relayProtectedRoots } from './relay-protected-roots.js';
import type { RelayRequestServerDeps } from './relay-request-server.js';
import type { RelayAgent, RelaySessionFacts } from './relay-serves.js';
import type { ComputerReportSource } from './wire-clients/status-reporter.js';
import type { AgentComputerReadDeps } from './agent-computer-server.js';
import { FORWARDING_RUNTIME_PREFIX } from '@dorkos/shared/wire/reads';

/** What the server hands the relay once its startup pieces exist. */
export interface SessionRelayWiring {
  /** Mesh, when it is running. */
  meshCore: () => MeshCore | undefined;
  /** The session-origin lookups the session routes use (rooms, tasks, beats). */
  origins: SessionOriginResolvers;
  /** The turn port's hand-over (`handOverTurn` in `services/runs`), for a message sent from the web. */
  handOverTurn: RelayRequestServerDeps['handOverTurn'];
  /** The turn port's stop (`stopChatTurn` in `services/runs`), for a Stop from the web. */
  stopTurn: RelayRequestServerDeps['stopTurn'];
  /**
   * The turn port's answer (`answerChatTurn` in `services/runs`), for a linked
   * Mac's approval once its passkey checked out.
   */
  answerTurn: (
    sessionId: string,
    interactionId: string,
    response: TurnAnswer,
    runtime: AnswerRuntime
  ) => Promise<boolean> | boolean;
  /**
   * Whether the Remote Access switch is on (`middleware/remote-access-switch.ts`):
   * while it is off the relay neither dials nor stays open (DOR-3650).
   */
  remoteAccessOn: () => boolean;
  /**
   * Serves a chat's durable stream (the space side's
   * `streams/screen/session-stream-delivery.ts`). Until it is handed over a
   * relayed stream ends at once and carries nothing.
   */
  deliverSessionStream?: RelayRequestServerDeps['deliverSessionStream'];
  /**
   * Who on the global stream may hear the relay's presence: the space side's
   * `operatorAudience`. Until it is handed over only the operator hears it
   * (`ownerOnlyAudience` in `lib/caller-principal.ts`).
   */
  ownerAudience?: BroadcastAudience;
  /**
   * What this computer reports to its home in `computer.status` (spec
   * `space-computer-contract` §5.9): its boot, its runtimes and the agents'
   * facts it holds (W11). Until it is handed over no status is sent.
   */
  report?: ComputerReportSource;
  /**
   * The computer tools kit this computer runs (C15), for the home's
   * `kit.call`s (W13): its runner and the kit tool each MCP name stands for.
   * Until it is handed over a `kit.call` names no tool here.
   */
  kit?: { runner: KitRunner; toolIdOf: KitToolIdOf };
  /**
   * End every chat working under one folder, on each runtime here (W18): what
   * the end of an agent's runner lease does to the agent's runs, at once.
   * `stopped` is told how many each runtime ended. Answers whether none is
   * left. Never rejects.
   */
  endChatsUnder?: (folder: string, stopped: (chats: number) => void) => Promise<boolean>;
}

/** The name the audit log gives the owner when no trail is set up. */
const OWNER_FALLBACK = { accountId: 'owner', kind: 'person', name: 'Owner' } as const;

/**
 * The owner as the audit log names them: every relayed action on a Mac is
 * recorded as theirs. Read from the writer the space installed
 * (`setRelayAuditWriter`); the fallback before it has.
 */
export function relayOwnerActor(): AuditActor {
  return relayAuditWriter()?.owner() ?? { ...OWNER_FALLBACK };
}

/**
 * The request server's dependencies, reading the wiring on every call.
 *
 * @param wiring - The startup pieces, or `null` before the server handed them over.
 */
export function liveRelayDeps(wiring: () => SessionRelayWiring | null): RelayRequestServerDeps {
  const origins = (): SessionOriginResolvers | undefined => wiring()?.origins;

  /** Whether a room, a task or a beat owns any of these ids. */
  const ownedBy = (ids: string[]): RelaySessionFacts['ownedBy'] => {
    const resolvers = origins();
    return {
      room: (resolvers?.resolveRoomOrigins?.(ids).size ?? 0) > 0,
      task: (resolvers?.resolveTaskOrigins?.(ids).size ?? 0) > 0,
      beat: (resolvers?.resolveBeatChats?.(ids).size ?? 0) > 0,
    };
  };

  /** One listed or located row with its origin overlays applied. */
  const overlaid = (row: Session | null): Session | null => {
    const resolvers = origins();
    if (row && resolvers) applySessionOriginOverlays([row], resolvers);
    return row;
  };

  return {
    agents: (): RelayAgent[] => {
      const mesh = wiring()?.meshCore();
      if (!mesh) return [];
      return mesh.listWithPaths().map((agent) => {
        const manifest = mesh.get(agent.id);
        // An agent whose manifest cannot be read is treated as a system one.
        return {
          id: agent.id,
          projectPath: agent.projectPath,
          isSystem: !manifest || manifest.isSystem === true,
        };
      });
    },

    locateSession: async (sessionId) => {
      if (!(await sessionExists(sessionId))) return null;
      const runtime = await runtimeRegistry.resolveForSession(sessionId, { allowUnbound: true });
      const key = resolveSettingsKey(sessionId, runtime);
      const internalId = runtime.getInternalSessionId(sessionId) ?? sessionId;
      const cwd = await inBoundaryOf(await resolveSessionCwdOrNull(runtime, sessionId, undefined));
      const row = cwd === null ? null : await runtime.getSession(cwd, internalId);
      return {
        sessionId,
        cwd,
        agentPath: await runtimeRegistry.getSessionAgentPath(key),
        launchOrigin: runtimeRegistry.getSessionLaunchOrigin(key),
        row: overlaid(row),
        ownedBy: ownedBy([...new Set([sessionId, internalId, key])]),
      };
    },

    listAgentSessions: async (agent) => {
      const projectDir = await inBoundaryOf(agent.projectPath);
      if (projectDir === null) return [];
      const { sessions } = await aggregateSessionList({
        runtimes: runtimeRegistry.listRuntimes(),
        projectDir,
      });
      const resolvers = origins();
      if (resolvers) applySessionOriginOverlays(sessions, resolvers);
      // One batched lookup per table for the whole list, not one per chat.
      const ids = sessions.map((session) => session.id);
      const rooms = resolvers?.resolveRoomOrigins?.(ids);
      const tasks = resolvers?.resolveTaskOrigins?.(ids);
      const beats = resolvers?.resolveBeatChats?.(ids);
      return Promise.all(
        sessions.map(async (row) => ({
          sessionId: row.id,
          cwd: await inBoundaryOf(row.cwd ?? projectDir),
          agentPath: await runtimeRegistry.getSessionAgentPath(row.id),
          launchOrigin: runtimeRegistry.getSessionLaunchOrigin(row.id),
          row,
          ownedBy: {
            room: rooms?.has(row.id) ?? false,
            task: tasks?.has(row.id) ?? false,
            beat: beats?.has(row.id) ?? false,
          },
        }))
      );
    },

    resolveStreamPlan: async (facts, resume) => {
      const runtime = await runtimeRegistry.resolveForSession(facts.sessionId, {
        allowUnbound: true,
      });
      const stored = await runtimeRegistry.getSessionSettings(
        resolveSettingsKey(facts.sessionId, runtime)
      );
      if (facts.cwd === null) throw new Error('A relayed stream needs a placed chat');
      return {
        sessionId: facts.sessionId,
        runtime,
        ctx: { cwd: facts.cwd, permissionMode: stored?.permissionMode ?? 'default' },
        // The whole frame id, bound to this chat, exactly as `?resume=` is.
        resume: parseResumeCursor(resume, undefined, { resourceId: facts.sessionId }),
      };
    },

    deliverSessionStream: async (sink, plan) => {
      const deliver = wiring()?.deliverSessionStream;
      if (deliver) return deliver(sink, plan);
      sink.end();
    },
    handOverTurn: (input) => wiring()?.handOverTurn(input),
    resolveRuntime: (sessionId) => runtimeRegistry.resolveForSession(sessionId),
    clearQueuedMessages,
    // Through the turn port. The relay serves nothing before start-up wires it (nothing
    // dials until then), so with no wiring the stop fails closed: no runtime is asked.
    stopTurn: async (sessionId, runtime) => {
      const wired = wiring();
      if (!wired) throw new Error('The relay was asked to stop a turn before it was wired');
      return wired.stopTurn(sessionId, runtime);
    },

    recordAudit: (input) => {
      relayAuditWriter()?.recordAudit(input);
    },
    owner: relayOwnerActor,

    approvalKeys: () => readApprovalKeys(),
    approvalPin: () => {
      const pin = readRelayPin();
      return pin
        ? { computerId: pin.computerId, computerName: pin.computerName, hubOrigin: pin.hubOrigin }
        : null;
    },
    pendingApproval: (sessionId, toolCallId): PendingApprovalCard | null => {
      const card = peekProjector(sessionId)
        ?.getPendingInteractions()
        .find((pending) => pending.type === 'approval' && pending.id === toolCallId);
      if (card?.type !== 'approval') return null;
      return {
        toolName: card.toolName,
        input: card.input,
        ...(card.displayName !== undefined ? { displayName: card.displayName } : {}),
        ...(card.blockedPath !== undefined ? { blockedPath: card.blockedPath } : {}),
      };
    },
    approvableCard: (card, cwd) =>
      relayApprovableCard(card, {
        cwd,
        protectedRoots: relayProtectedRoots(),
        homeDir: relayHomeDir(),
        xdgConfigHome: xdgConfigHome(),
      }),
    // Only after the passkey checks above it, through the turn port (W9). With no
    // wiring, which the relay never serves under, nothing is answered.
    answerTool: async (sessionId, toolCallId, approved, options) => {
      const wired = wiring();
      if (!wired) return false;
      const runtime = await runtimeRegistry.resolveForSession(sessionId);
      const response = { kind: 'tool', approved, ...options } as const;
      return wired.answerTurn(sessionId, toolCallId, response, runtime);
    },
    bumpSignCount: (credentialId, expected, signCount) =>
      bumpSignCount(credentialId, expected, signCount),
  };
}

/** A folder, or `null` when this computer's boundary refuses it. */
async function inBoundaryOf(cwd: string | null): Promise<string | null> {
  return cwd !== null && !(await boundaryRefusal(cwd, { allowDorkHome: true })) ? cwd : null;
}

/**
 * The read server's readers (step W8), all this computer's own: its runtimes
 * by type (never one that forwards to another computer), a chat's place by its
 * own records, and a folder only inside its boundary.
 */
export function liveReadDeps(): AgentComputerReadDeps {
  return {
    runtime: (type) =>
      !type.startsWith(FORWARDING_RUNTIME_PREFIX) && runtimeRegistry.has(type)
        ? runtimeRegistry.get(type)
        : null,
    locate: async (sessionId) => {
      if (!(await sessionExists(sessionId))) return null;
      const runtime = await runtimeRegistry.resolveForSession(sessionId, { allowUnbound: true });
      const cwd = await inBoundaryOf(await resolveSessionCwdOrNull(runtime, sessionId, undefined));
      if (cwd === null) return null;
      const stored = await runtimeRegistry.getSessionSettings(
        resolveSettingsKey(sessionId, runtime)
      );
      return {
        runtime,
        cwd,
        internalId: runtime.getInternalSessionId(sessionId) ?? sessionId,
        ctx: { cwd, permissionMode: stored?.permissionMode ?? 'default' },
      };
    },
    folder: (cwd) => inBoundaryOf(cwd),
  };
}

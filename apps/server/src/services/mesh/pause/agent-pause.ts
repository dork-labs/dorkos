/**
 * Pause an agent everywhere at once, and lift the pause (spec `audit-trail` PR5).
 *
 * A pause is one row in `agent_pauses` per paused agent, held in memory and
 * written through, so it survives a restart. Its history (who paused it, who
 * lifted it, and every turn it held back) lives in the audit log as
 * `agent.paused`, `agent.resumed` and `agent.turn_held`.
 *
 * ## What a pause does
 *
 * - **Stops what is running.** Every live turn of the agent, on every runtime,
 *   is interrupted, and every session the agent has live is ended from the
 *   runtime's own records (`AgentRuntime.endSessionsWhere`): its warm process,
 *   the background helpers and shells it started, the timers that would wake
 *   it. Its running scheduled runs are stopped. The computer is told through
 *   its face (`ComputerTurnPort.pause`), after this side wrote each live run's
 *   stop request (§4.4); a turn the agent opens on its own after that is
 *   stopped as it opens (`session/turn-port/pause/hold-paused-turns.ts`).
 * - **Holds what comes next.** Nothing starts a new turn for it until somebody
 *   lifts the pause. The backstop is the computer's hold at the runtime
 *   registration seam, which every turn passes, reading the computer's pause
 *   set; this side refuses the agent's tool calls on its own pause whatever the
 *   computer does (Security M1), and stamps each `turn_held` record the
 *   computer hands over from its own run record (Must 2).
 * - **Leaves everything else alone.** The agent stays registered, readable and
 *   messageable. A held trigger is recorded once and dropped: lifting the pause
 *   never replays a pile of stale work at once. The one exception is a message
 *   waiting in the agent's queue, which is somebody's words: it stays queued,
 *   and a resume runs the ones other chats sent (DOR-4327).
 *
 * ## Who may do what
 *
 * Anyone, person or agent, may pause any agent, DorkBot included. Anyone may
 * lift a pause EXCEPT the paused agent itself, and a caller DorkOS cannot name
 * (an agent token that resolved to nobody) is refused too, because it could be
 * that agent. Every refusal is recorded.
 *
 * ## Which agent a turn belongs to
 *
 * The same answer every turn-path identity check gives (`toolActorOf` in the
 * audit's tool record): the agent whose home the turn stands in, so a worktree
 * or managed checkout of the agent counts as the agent, or the agent the turn
 * was dispatched as (`resolveAgentHome(cwd, turnAgentOf(opts))`).
 *
 * @module services/mesh/pause/agent-pause
 */
import path from 'node:path';
import { agentPauses, agents, eq, type Db } from '@dorkos/db';
import type { AuditActor, AuditSurface } from '@dorkos/shared/audit-schemas';
import type { AgentRuntime, LiveSessionRef } from '@dorkos/shared/agent-runtime';
import type { PausedAgentRef, TurnAgentOpts } from '@dorkos/shared/verify-chat-agent';
import {
  AGENT_PAUSE_REASON_MAX,
  AGENT_PAUSED_CODE,
  CANNOT_RESUME_SELF_CODE,
  type AgentPause,
  type AgentPauseResult,
} from '@dorkos/shared/mesh-schemas';
import { homeOf, resolveAgentHome, turnAgentOf } from '../../core/agent-identity/agent-home.js';
import { auditTrail, recordAudit } from '../../record/audit/audit-trail.js';
import { UNIDENTIFIED_ACCOUNT_ID } from '../../record/audit/account-ids.js';
import { logger } from '../../../lib/logger.js';
import { recordPausedQueueActivity } from './paused-queue-activity.js';
import type { getRunRecord, pauseOnComputer, recordStopRequest } from '../../runs/index.js';
import { reportAgentPaused } from '../../../lib/telemetry-events/product-events.js';

/**
 * Who paused an agent, as its pause row keeps them. The row keeps no key id,
 * so a program that paused reads back with an empty `programId`: its owner's
 * account and its name still say who it was (DOR-5313).
 */
function storedPauseActor(accountId: string, kind: string, name: string): AuditActor {
  if (kind === 'program') return { accountId, kind, name, programId: '' };
  return { accountId, kind: kind as Exclude<AuditActor['kind'], 'program'>, name };
}

export type { PausedAgentRef, TurnAgentOpts };

/** What started a turn the pause held back. */
export type HeldVia = 'message' | 'schedule' | 'room' | 'turn';

/** Where each kind of held trigger came in, for the audit row's source. */
const HELD_SURFACE: Record<HeldVia, AuditSurface> = {
  message: 'app',
  schedule: 'task',
  room: 'system',
  turn: 'system',
};

/** How each kind of held trigger reads in the audit row's summary. */
const HELD_LABEL: Record<HeldVia, string> = {
  message: 'a message',
  schedule: 'a scheduled run',
  room: 'a room turn',
  turn: 'a turn',
};

/** The agent of a held turn this side's own records cannot name: shown plainly as unknown. */
const UNKNOWN_HELD_AGENT: PausedAgentRef = { id: 'unknown', name: 'an unknown agent' };

/**
 * A `turn_held` record as the computer hands it over: what and where, never
 * who. Its agent and actor are stamped here from this side's own records.
 */
export interface ComputerTurnHeld {
  /** What started it. */
  readonly via: HeldVia;
  /** The chat it was for. */
  readonly sessionId: string;
  /** The run it was for, when the computer named one. */
  readonly runId?: string;
  /** The runtime it would have run on. */
  readonly runtime?: string;
}

/** A turn, message or run refused because its agent is paused. */
export class AgentPausedError extends Error {
  /** The code the app reads to offer Resume. */
  readonly code = AGENT_PAUSED_CODE;

  /**
   * Refuse on behalf of a paused agent.
   *
   * @param agent - The paused agent.
   */
  constructor(readonly agent: PausedAgentRef) {
    super(`${agent.name} is paused. Resume it before it can work again.`);
    this.name = 'AgentPausedError';
    this.pausedAt = agent.pausedAt;
  }

  /** When the pause began, so a surface can say so once per pause. */
  readonly pausedAt: string | undefined;
}

/** A paused agent (or a caller that could be it) tried to lift its own pause. */
export class CannotResumeSelfError extends Error {
  /** The code every surface answers with. */
  readonly code = CANNOT_RESUME_SELF_CODE;

  /**
   * Refuse a resume that could be the paused agent's own.
   *
   * @param message - The sentence every surface shows.
   */
  constructor(message: string) {
    super(message);
    this.name = 'CannotResumeSelfError';
  }
}

/** The agent named does not exist on this server. */
export class PauseAgentNotFoundError extends Error {
  /** The code every surface answers with. */
  readonly code = 'AGENT_NOT_FOUND';

  /**
   * Refuse an id no agent is registered under.
   *
   * @param agentId - The id nobody is registered under.
   */
  constructor(readonly agentId: string) {
    super(`No agent has the id "${agentId}".`);
    this.name = 'PauseAgentNotFoundError';
  }
}

/** What the pause service needs from the rest of the server. */
export interface AgentPauseServiceDeps {
  /** The consolidated database. */
  db: Db;
  /** Tell connected apps the paused set changed. */
  onChange?: () => void;
  /**
   * Every registered runtime, read when a pause lands so each can end the
   * agent's sessions from its own records. Absent in tests that do not care.
   */
  runtimes?: () => readonly Pick<AgentRuntime, 'type' | 'endSessionsWhere'>[];
  /**
   * The run record's pause writes (`services/runs`), handed in by startup so the
   * turn code that reaches this service never imports the run record. Every
   * stop a pause makes goes through them; the computer interrupts its own turns.
   */
  turnStops: {
    /** Write a stop request on a chat's live run. */
    recordStopRequest: typeof recordStopRequest;
    /** Write a pause's stop requests, then tell this computer (spec C17, §4.4). */
    pauseOnComputer: typeof pauseOnComputer;
    /**
     * Tell this computer a pause ended. `resume` answers nothing (Security
     * condition 4); a computer never told keeps holding, which fails closed.
     */
    resumeOnComputer: (agentId: string) => void;
    /** The run record, which names a held turn's agent (Security Must 2). */
    runRecord: typeof getRunRecord;
  };
}

/** Trim a reason to what the log keeps, or drop an empty one. */
function cleanReason(reason: string | undefined): string | undefined {
  const trimmed = reason?.trim();
  return trimmed ? trimmed.slice(0, AGENT_PAUSE_REASON_MAX) : undefined;
}

/**
 * The one owner of which agents are paused. See the module doc.
 */
export class AgentPauseService {
  private readonly pauses = new Map<string, AgentPause>();
  private stopTaskRuns: ((agentId: string) => Promise<number>) | undefined;
  private readonly resumeListeners = new Set<(agentId: string) => void>();

  constructor(private readonly deps: AgentPauseServiceDeps) {
    for (const row of deps.db.select().from(agentPauses).all()) {
      this.pauses.set(row.agentId, {
        agentId: row.agentId,
        pausedBy: storedPauseActor(row.pausedBy, row.pausedByKind, row.pausedByName),
        pausedAt: row.pausedAt,
        ...(row.reason ? { reason: row.reason } : {}),
      });
    }
  }

  /**
   * Wire the scheduler's stop, once it exists (it is built later in startup).
   *
   * @param stop - Stops every running scheduled run of one agent, answering how many.
   */
  setTaskRunStopper(stop: (agentId: string) => Promise<number>): void {
    this.stopTaskRuns = stop;
  }

  /**
   * Hear each lifted pause, so the messages it held can run (DOR-4327). Only a
   * resume: an agent removed while paused is forgotten, never resumed, so what
   * it held stays held.
   *
   * @param listener - Called with the agent's mesh id after its pause is lifted.
   * @returns Stop listening.
   */
  onResumed(listener: (agentId: string) => void): () => void {
    this.resumeListeners.add(listener);
    return () => {
      this.resumeListeners.delete(listener);
    };
  }

  /** Every pause in force, oldest first. */
  list(): AgentPause[] {
    return [...this.pauses.values()].sort((a, b) => a.pausedAt.localeCompare(b.pausedAt));
  }

  /**
   * The pause on an agent, by mesh id or by its home folder.
   *
   * @param ref - A mesh id, or an absolute folder (a worktree of the home counts).
   */
  isPaused(ref: string): AgentPause | undefined {
    if (this.pauses.size === 0) return undefined;
    const direct = this.pauses.get(ref);
    if (direct || !path.isAbsolute(ref)) return direct;
    const home = homeOf(resolveAgentHome(ref));
    const id = home ? this.agentIdAt(home) : undefined;
    return id ? this.pauses.get(id) : undefined;
  }

  /**
   * A paused agent by mesh id, named for a refusal, or `undefined` when it is
   * not paused.
   *
   * @param agentId - The agent's mesh id.
   */
  pausedAgent(agentId: string): PausedAgentRef | undefined {
    return this.pausedRef(agentId);
  }

  /**
   * The paused agent a turn the turn port is asked to start is for: by its
   * Mesh id, else its folder, else the agent its chat is bound to (a send to
   * a chat by id names neither, as after a restart). `undefined` when that
   * agent is not paused.
   *
   * @param agentId - The agent the start names, if any.
   * @param cwd - The folder the start names, if any.
   * @param sessionId - Its chat.
   * @param storedCwd - Reads the chat's stored folder.
   */
  pausedAgentOfStart(
    agentId: string | null,
    cwd: string | undefined,
    sessionId: string,
    storedCwd: () => string | undefined
  ): PausedAgentRef | undefined {
    if (agentId !== null) return this.pausedAgent(agentId);
    if (cwd !== undefined) return this.pausedAgentOfTurn({ cwd });
    return this.pausedAgentOfSession(sessionId, storedCwd);
  }

  /**
   * The paused agent a turn belongs to, or `undefined` when it is not paused.
   * Free when nothing is paused, which is almost always.
   *
   * @param opts - The turn's options.
   */
  pausedAgentOfTurn(opts: TurnAgentOpts): PausedAgentRef | undefined {
    if (this.pauses.size === 0) return undefined;
    const id = this.agentIdOfTurn(opts);
    return id ? this.pausedRef(id) : undefined;
  }

  /**
   * The paused agent a session belongs to, or `undefined` when it is not
   * paused: the turn's own folder or agent when it names one, else the agent
   * this side's run record holds for the chat, else the folder the runtime
   * stored for it.
   *
   * @param sessionId - The session.
   * @param storedCwd - Reads the session's stored folder from its runtime.
   * @param opts - The turn's options, when it has any.
   */
  pausedAgentOfSession(
    sessionId: string,
    storedCwd: () => string | undefined,
    opts?: TurnAgentOpts
  ): PausedAgentRef | undefined {
    if (this.pauses.size === 0) return undefined;
    const named = opts?.cwd || opts?.forAgent || opts?.roomTurn;
    const id = named
      ? this.agentIdOfTurn(opts)
      : (chatAgentOf(this.deps.turnStops.runRecord, sessionId) ??
        this.agentIdOfCwd(safeRead(storedCwd)));
    return id ? this.pausedRef(id) : undefined;
  }

  /**
   * Pause an agent everywhere: record it, stop its live turns and running
   * scheduled runs, and hold everything that would start one.
   *
   * Pausing an agent that is already paused changes nothing and records
   * nothing, but still stops anything that slipped in.
   *
   * @param agentId - The agent's mesh id.
   * @param actor - Who paused it.
   * @param reason - Why, when they said.
   * @throws {PauseAgentNotFoundError} When no agent has that id.
   */
  async pause(agentId: string, actor: AuditActor, reason?: string): Promise<AgentPauseResult> {
    const agent = this.requireAgent(agentId);
    const why = cleanReason(reason);
    let pause = this.pauses.get(agentId);
    const changed = pause === undefined;
    if (!pause) {
      pause = {
        agentId,
        pausedBy: actor,
        pausedAt: new Date().toISOString(),
        ...(why ? { reason: why } : {}),
      };
      this.deps.db
        .insert(agentPauses)
        .values({
          agentId,
          pausedBy: actor.accountId,
          pausedByKind: actor.kind,
          pausedByName: actor.name,
          pausedAt: pause.pausedAt,
          reason: why ?? null,
        })
        .onConflictDoNothing()
        .run();
      this.pauses.set(agentId, pause);
      // Where it came in (MCP, HTTP, the app) is the caller's scope's to say.
      recordAudit({
        actor,
        action: 'agent.paused',
        operation: 'modify',
        target: { type: 'agent', id: agentId, name: agent.name },
        outcome: 'ok',
        ...(why ? { reason: why } : {}),
        change: [{ field: 'paused', before: false, after: true }],
        summary: `Paused ${agent.name} everywhere`,
      });
      reportAgentPaused();
    }
    // The space's own order (§4.4, Security M1a): a stop request on each live run
    // it knows of, then the computer is told, then its receipts. What the computer
    // answers is information only; the pause above holds whatever it says. Who
    // asked is this side's own pause record's, never the computer's (Must 2).
    const by = pausedByRef(pause.pausedBy);
    const told = { agentId, name: agent.name, pausedAt: pause.pausedAt, by };
    const onComputer = await this.deps.turnStops.pauseOnComputer({
      ...told,
      home: this.homeOf(agentId) ?? '',
    });
    const stoppedSessions = new Set(onComputer.stoppedChats);
    for (const sessionId of await this.endSessionsOf(agentId)) {
      // A chat whose turn already ended: the pause is written on that run, for its
      // background work (C11-3). A live run's was written before the computer was told.
      if (!onComputer.askedChats.has(sessionId))
        this.deps.turnStops.recordStopRequest(sessionId, { via: 'pause', by });
      stoppedSessions.add(sessionId);
    }
    const stoppedTurns = stoppedSessions.size;
    const stoppedRuns = await this.stopRunsOf(agentId);
    if (changed) this.changed();
    logger.info('[agent-pause] paused', { agentId, stoppedTurns, stoppedRuns, changed });
    return { agentId, paused: true, changed, pause, stoppedTurns, stoppedRuns };
  }

  /**
   * Lift an agent's pause. Queued messages it held run through the resume
   * listeners (DOR-4327); nothing else it was held from is replayed.
   *
   * @param agentId - The agent's mesh id.
   * @param actor - Who lifted it. Never the paused agent itself.
   * @param reason - Why, when they said.
   * @throws {CannotResumeSelfError} When the actor is the paused agent, or an
   *   agent DorkOS cannot name. The refusal is recorded.
   * @throws {PauseAgentNotFoundError} When no agent has that id.
   */
  resume(agentId: string, actor: AuditActor, reason?: string): AgentPauseResult {
    const agent = this.requireAgent(agentId);
    const why = cleanReason(reason);
    const refusal =
      actor.kind === 'agent' && actor.accountId === agentId
        ? "An agent can't lift its own pause. Ask a person or another agent."
        : actor.accountId === UNIDENTIFIED_ACCOUNT_ID
          ? "DorkOS can't tell which agent is asking, so it can't lift this pause."
          : null;
    if (refusal) {
      // Where it came in (MCP, HTTP, the app) is the caller's scope's to say.
      recordAudit({
        actor,
        action: 'agent.resumed',
        operation: 'modify',
        target: { type: 'agent', id: agentId, name: agent.name },
        outcome: 'refused',
        error: CANNOT_RESUME_SELF_CODE,
        ...(why ? { reason: why } : {}),
        summary: `Refused to lift ${agent.name}'s pause: ${refusal}`,
      });
      throw new CannotResumeSelfError(refusal);
    }
    if (!this.pauses.has(agentId)) return { agentId, paused: false, changed: false };
    this.deps.db.delete(agentPauses).where(eq(agentPauses.agentId, agentId)).run();
    this.pauses.delete(agentId);
    this.deps.turnStops.resumeOnComputer(agentId);
    recordAudit({
      actor,
      action: 'agent.resumed',
      operation: 'modify',
      target: { type: 'agent', id: agentId, name: agent.name },
      outcome: 'ok',
      ...(why ? { reason: why } : {}),
      change: [{ field: 'paused', before: true, after: false }],
      summary: `Lifted ${agent.name}'s pause`,
    });
    this.changed();
    logger.info('[agent-pause] resumed', { agentId });
    for (const listener of this.resumeListeners) {
      try {
        listener(agentId);
      } catch (err) {
        logger.warn('[agent-pause] a resume listener threw', {
          agentId,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }
    return { agentId, paused: false, changed: true };
  }

  /**
   * Drop an agent's pause because the agent itself is gone (unregistered or
   * deleted), so no row outlives it. Nobody lifted the pause, so nothing is
   * recorded as a resume; the unregister is the record.
   *
   * @param agentId - The agent's mesh id.
   * @returns Whether it was paused.
   */
  forget(agentId: string): boolean {
    if (!this.pauses.has(agentId)) return false;
    this.deps.db.delete(agentPauses).where(eq(agentPauses.agentId, agentId)).run();
    this.pauses.delete(agentId);
    this.deps.turnStops.resumeOnComputer(agentId);
    this.changed();
    logger.info('[agent-pause] dropped the pause of a removed agent', { agentId });
    return true;
  }

  /**
   * Record one trigger the pause held back, so nothing is dropped silently.
   * Recorded by DorkOS itself: nobody acted, a turn simply did not start.
   *
   * @param agent - The paused agent.
   * @param held - What was held, and where it came from.
   */
  recordHeld(
    agent: PausedAgentRef,
    held: { via: HeldVia; sessionId?: string; runtime?: string; taskRunId?: string }
  ): void {
    if (held.via === 'message' && agent !== UNKNOWN_HELD_AGENT) {
      try {
        recordPausedQueueActivity(this.deps.db, agent);
      } catch (err) {
        // Activity is best effort; a feed write must never refuse a kept message.
        logger.warn('[agent-pause] could not record the held queue in Activity', { err });
      }
    }
    const trail = auditTrail();
    if (!trail) return;
    trail.log.record({
      actor: trail.accounts.system(),
      source: {
        surface: HELD_SURFACE[held.via],
        ...(held.runtime ? { runtime: held.runtime } : {}),
        ...(held.sessionId ? { sessionId: held.sessionId } : {}),
        ...(held.taskRunId ? { taskRunId: held.taskRunId } : {}),
      },
      action: 'agent.turn_held',
      operation: 'execute',
      target: { type: 'agent', id: agent.id, name: agent.name },
      outcome: 'refused',
      error: AGENT_PAUSED_CODE,
      summary: `Held ${HELD_LABEL[held.via]} for ${agent.name}: it is paused`,
    });
  }

  /**
   * Write the audit row for a trigger the computer's pause held back. The
   * agent is read from this side's own run record (the chat's run, or the run
   * the record names in that chat); the record's own words never name it
   * (Security Must 2). One this side cannot stamp, or whose agent it holds no
   * pause on, is still written, with the agent marked unknown: never guessed.
   *
   * @param held - What the computer held, and where.
   */
  recordHeldFromComputer(held: ComputerTurnHeld): void {
    const agentId = chatAgentOf(this.deps.turnStops.runRecord, held.sessionId, held.runId);
    const agent = (agentId ? this.pausedRef(agentId) : undefined) ?? UNKNOWN_HELD_AGENT;
    this.recordHeld(agent, {
      via: held.via,
      sessionId: held.sessionId,
      ...(held.runtime ? { runtime: held.runtime } : {}),
    });
  }

  /** The agent a turn belongs to, by mesh id. */
  private agentIdOfTurn(opts: TurnAgentOpts): string | undefined {
    const home = homeOf(resolveAgentHome(opts?.cwd, turnAgentOf(opts)));
    return home ? this.agentIdAt(home) : undefined;
  }

  /** The agent whose home (or a worktree of it) a folder is, by mesh id. */
  private agentIdOfCwd(cwd: string | undefined): string | undefined {
    return cwd ? this.agentIdOfTurn({ cwd }) : undefined;
  }

  /** The mesh id of the agent registered at a home folder. */
  private agentIdAt(home: string): string | undefined {
    return this.deps.db
      .select({ id: agents.id })
      .from(agents)
      .where(eq(agents.projectPath, home))
      .get()?.id;
  }

  /** The home folder an agent is registered at. */
  private homeOf(agentId: string): string | undefined {
    return this.deps.db
      .select({ home: agents.projectPath })
      .from(agents)
      .where(eq(agents.id, agentId))
      .get()?.home;
  }

  /** An agent by mesh id, named as the team names it, or `undefined`. */
  private agentRef(agentId: string): PausedAgentRef | undefined {
    const row = this.deps.db
      .select({ id: agents.id, name: agents.name, displayName: agents.displayName })
      .from(agents)
      .where(eq(agents.id, agentId))
      .get();
    return row ? { id: row.id, name: row.displayName || row.name } : undefined;
  }

  /** A paused agent, named, with when its pause began; `undefined` when not paused. */
  private pausedRef(agentId: string): PausedAgentRef | undefined {
    const pause = this.pauses.get(agentId);
    const agent = pause ? this.agentRef(agentId) : undefined;
    return agent && pause ? { ...agent, pausedAt: pause.pausedAt } : undefined;
  }

  private requireAgent(agentId: string): PausedAgentRef {
    const agent = this.agentRef(agentId);
    if (!agent) throw new PauseAgentNotFoundError(agentId);
    return agent;
  }

  /**
   * Ask every runtime to end the sessions it holds live for one agent, read
   * from its own records: a session in the agent's home or a worktree of it,
   * or one this side's run record holds for the agent. Answers the sessions that ended.
   */
  private async endSessionsOf(agentId: string): Promise<Set<string>> {
    const ended = new Set<string>();
    const byCwd = new Map<string, string | undefined>();
    const belongs = (session: LiveSessionRef): boolean => {
      // A session this side's run record holds for some agent is that agent's,
      // whatever folder it stands in: another agent's session in this home is not ours.
      const owner = chatAgentOf(this.deps.turnStops.runRecord, session.sessionId);
      if (owner !== undefined) return owner === agentId;
      if (!session.cwd) return false;
      if (!byCwd.has(session.cwd)) byCwd.set(session.cwd, this.agentIdOfCwd(session.cwd));
      return byCwd.get(session.cwd) === agentId;
    };
    for (const runtime of this.deps.runtimes?.() ?? []) {
      try {
        // `pause`: a chat whose background work this ends says why (DOR-3844).
        for (const sessionId of await runtime.endSessionsWhere(belongs, 'pause')) {
          ended.add(sessionId);
        }
      } catch (err) {
        logger.warn('[agent-pause] a runtime could not end the agent’s sessions', {
          agentId,
          runtime: runtime.type,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }
    return ended;
  }

  private async stopRunsOf(agentId: string): Promise<number> {
    if (!this.stopTaskRuns) return 0;
    try {
      return await this.stopTaskRuns(agentId);
    } catch (err) {
      logger.warn('[agent-pause] could not stop scheduled runs', {
        agentId,
        error: err instanceof Error ? err.message : String(err),
      });
      return 0;
    }
  }

  private changed(): void {
    try {
      this.deps.onChange?.();
    } catch {
      // Telling the apps is never worth the pause.
    }
  }
}

/**
 * The agent this side's run record holds for a chat: the named run's, when it
 * is that chat's, else the newest open run's, else the last ended one's.
 *
 * @param runRecord - The run record, as startup hands it in.
 * @param sessionId - The chat.
 * @param runId - The run the record names, if any.
 */
function chatAgentOf(
  runRecord: typeof getRunRecord,
  sessionId: string,
  runId?: string
): string | undefined {
  try {
    const store = runRecord()?.store;
    if (!store) return undefined;
    if (runId !== undefined) return store.getForChat(runId, sessionId)?.agentId ?? undefined;
    const { open, lastEnded } = store.shownRunsOf(sessionId);
    const run = [...open].reverse().find((r) => r.agentId !== null) ?? lastEnded;
    return run?.agentId ?? undefined;
  } catch {
    return undefined;
  }
}

/** Who paused, as a stop request's `dork:` reference. */
function pausedByRef(actor: AuditActor): `dork:${string}` {
  return `dork:${actor.kind}:${actor.accountId}`;
}

/** Read a value that must never fail the caller. */
function safeRead(read: () => string | undefined): string | undefined {
  try {
    return read();
  } catch {
    return undefined;
  }
}

let active: AgentPauseService | undefined;

/**
 * Make the pause service reachable server-wide. Called once at startup.
 *
 * @param service - The service.
 */
export function initAgentPause(service: AgentPauseService): void {
  active = service;
}

/** Forget the pause service. For tests. */
export function resetAgentPause(): void {
  active = undefined;
}

/** The pause service, or `undefined` before {@link initAgentPause} (nothing is paused). */
export function agentPause(): AgentPauseService | undefined {
  return active;
}

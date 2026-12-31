/**
 * The rule behind the `connector.write.agent-allowance` prompt kind (DOR-5645): a Linear write by an
 * agent a person let change issues there without asking. `should-ask.ts` calls it, at both gates
 * that would show a card: DorkOS's own (`permission-enforcement.ts`) and Claude Code's
 * (`runtimes/claude-code/tool-gate/allowance-skips-card.ts`). One function decides both, so they
 * cannot disagree.
 *
 * A write skips the card, and an archive skips both the card and the cancel window (A2c), only when
 * every one of these holds, and asks otherwise:
 *
 * 1. the action is `connectors.execute_write` with stored class `write`, or
 *    `connectors.execute_destructive` with stored class `destructive`;
 * 2. the app is Linear, checked here as well as where the yes was set;
 * 3. the operation is one of {@link ALLOWANCE_WRITE_SLUGS} for a write, or
 *    {@link ALLOWANCE_ARCHIVE_SLUG} for a destructive call, by exact name. A delete always asks;
 * 4. the person's yes is live for this agent on this connection (`agent-allowances.ts` `liveFor`);
 * 5. every team the call touches is one the yes names, compared exactly. The preflight reads the
 *    issue's team through the agent's own read access (`connectors/access/allowance-preflight.ts`);
 *    a team it could not read asks;
 * 6. the agent made fewer than {@link ALLOWANCE_WRITES_PER_HOUR} writes (or
 *    {@link ALLOWANCE_ARCHIVES_PER_HOUR} archives) on this connection in the last hour, counted from
 *    the usage record. A call is counted only once it starts, so calls the agent has in flight at
 *    once can each pass: the cap can go over by that many, for archives as for writes;
 * 7. somebody on the team started the chain the turn belongs to ({@link setAllowanceChainOrigin}).
 *    Boot wires the reader (`liveChainOriginOf`); until then every turn reads as `unknown`, so every
 *    call asks;
 * 8. the turn is unmarked, or every outsider mark on it comes from a read of the same Linear
 *    connection the call writes to (`turn-power/marks-from.ts`, Security's condition 3). A web page, another
 *    app, a room or chat, an unknown source, or a mark the turn started with asks.
 *
 * Each call it lets through writes one Activity line, and so does one it keeps asking because of
 * the cap, so the person sees why. A let-through line names the chain's origin and the sources of
 * the turn's marks (Security's condition 2).
 *
 * @module services/core/prompts/agent-allowance
 */
import type { ActivityService } from '../../record/activity/activity-service.js';
import { sessionPath } from '@dorkos/shared/session-link';
import { markSourceKeysOf, unmarkedOrMarkedOnlyFrom } from '../turn-power/marks-from.js';
import {
  AGENT_ALLOWANCE_ARCHIVE_OPERATION,
  AGENT_ALLOWANCE_ARCHIVES_PER_HOUR,
  AGENT_ALLOWANCE_TOOLKIT,
  AGENT_ALLOWANCE_WRITE_OPERATIONS,
  AGENT_ALLOWANCE_WRITES_PER_HOUR,
} from '@dorkos/shared/connector-agent-allowance-schemas';

/** The one action an allowed write can be. */
export const ALLOWANCE_WRITE_ACTION = 'connectors.execute_write';

/** The one app an allowance covers today (`@dorkos/shared/connector-agent-allowance-schemas`). */
const ALLOWANCE_TOOLKIT = AGENT_ALLOWANCE_TOOLKIT;

/** The writes an allowance covers, by exact operation name; everything else asks. */
const ALLOWANCE_WRITE_SLUGS: ReadonlySet<string> = new Set(AGENT_ALLOWANCE_WRITE_OPERATIONS);

/** The most allowed writes one agent makes on one connection in a rolling hour. */
const ALLOWANCE_WRITES_PER_HOUR = AGENT_ALLOWANCE_WRITES_PER_HOUR;

/** The one action an allowed archive can be. */
export const ALLOWANCE_ARCHIVE_ACTION = 'connectors.execute_destructive';

/** The one destructive operation an allowance covers: archiving an issue. */
const ALLOWANCE_ARCHIVE_SLUG = AGENT_ALLOWANCE_ARCHIVE_OPERATION;

/** The most allowed archives one agent makes on one connection in a rolling hour. */
const ALLOWANCE_ARCHIVES_PER_HOUR = AGENT_ALLOWANCE_ARCHIVES_PER_HOUR;

/** Who started the chain a turn belongs to (DOR-5645, Security's ruling B2). */
export type AllowanceChainOrigin = 'stranger' | 'team' | 'unknown';

/** What the connector preflight read about one write, for the allowance. */
export interface AgentAllowanceWrite {
  /** The app the stored revision belongs to, e.g. `linear`. */
  readonly toolkit: string;
  /** The stored revision's operation name. */
  readonly slug: string;
  /** The stored class of the revision. */
  readonly classification: 'read' | 'write' | 'destructive';
  /** The teams the person's live yes names, or `undefined` when there is none. */
  readonly allowedTeams: readonly string[] | undefined;
  /** Every team the write touches, or `undefined` when the preflight could not tell. */
  readonly touchedTeams: readonly string[] | undefined;
  /**
   * This agent's calls of the same kind on this connection in the last hour, before this one:
   * writes for a write, archives for an archive.
   */
  readonly writesLastHour: number;
}

/** The allowance facts the gate decides on: the preflight's, plus what its binding proves. */
export interface AgentAllowanceGateFacts extends AgentAllowanceWrite {
  /** The connection the preflight authorized. */
  readonly connectionId: string;
  /** The agent the authorization resolved, from the binding. */
  readonly agentId: string | undefined;
  /** The chat the authorization resolved, from the binding. */
  readonly sessionId: string | undefined;
  /** The binding's digest: the same call at both gates writes one Activity line. */
  readonly digest: string;
}

/** Why the allowance answered as it did; never shown to a person. */
export type AllowanceWhy =
  | 'not-this-kind'
  | 'no-allowance-facts'
  | 'wrong-class'
  | 'unsupported-app'
  | 'not-covered'
  | 'no-allowance'
  | 'team-unknown'
  | 'team-not-allowed'
  | 'over-cap'
  | 'not-team-origin'
  | 'marked-elsewhere'
  | 'allowed';

/** The facts the allowance kind is decided on, as the permission gate holds them. */
export interface AgentAllowanceFacts {
  /** The action, by id. */
  action: { id: string };
  /** The calling agent's verified identity, if any, for the Activity line. */
  identity?: { agentPath: string; displayName?: string };
  /** The allowance facts the preflight read. */
  allowance?: AgentAllowanceGateFacts;
  /**
   * The turn a turn-bound runtime principal names, when the surface verified one: its agent path
   * reads the turn's marks when the call carries no identity (the connector loopback).
   */
  principalTurn?: { sessionId: string; agentPath: string };
  /**
   * `runtime` when a runtime's own gate asks before the tool runs: the DorkOS gate then decides the
   * same call again, and writes no second Activity line for it. `probe` writes no line at all, for
   * a runtime's gate on an archive, which the archive's own cancel-window step always decides.
   */
  gate?: 'runtime' | 'probe';
}

let chainOrigin: (sessionId: string) => AllowanceChainOrigin = () => 'unknown';

/**
 * Wire the reader of who started a turn's chain. Until it is wired, every turn reads as `unknown`,
 * so every write asks.
 *
 * @param reader - Answers for a chat, by its canonical id.
 */
export function setAllowanceChainOrigin(reader: (sessionId: string) => AllowanceChainOrigin): void {
  chainOrigin = reader;
}

/**
 * Who started the chain a chat's turn belongs to, by the wired reader; `unknown` for no chat. The
 * preflight asks it too, so it reads no team for a write that will ask anyway.
 *
 * @param sessionId - The chat, by its canonical id.
 */
export function allowanceChainOriginOf(sessionId: string | undefined): AllowanceChainOrigin {
  return sessionId ? chainOrigin(sessionId) : 'unknown';
}

/**
 * Why the allowance lets this write through, or what keeps it asking.
 *
 * @param facts - What the call is decided on.
 */
export function allowanceWhy(facts: AgentAllowanceFacts): AllowanceWhy {
  const allowance = facts.allowance;
  const archive = facts.action.id === ALLOWANCE_ARCHIVE_ACTION;
  if (!archive && facts.action.id !== ALLOWANCE_WRITE_ACTION) return 'not-this-kind';
  if (!allowance) return 'no-allowance-facts';
  if (allowance.classification !== (archive ? 'destructive' : 'write')) return 'wrong-class';
  if (allowance.toolkit.toLowerCase() !== ALLOWANCE_TOOLKIT) return 'unsupported-app';
  const covered = archive
    ? allowance.slug === ALLOWANCE_ARCHIVE_SLUG
    : ALLOWANCE_WRITE_SLUGS.has(allowance.slug);
  if (!covered) return 'not-covered';
  if (!allowance.agentId || !allowance.allowedTeams || allowance.allowedTeams.length === 0) {
    return 'no-allowance';
  }
  // Before the teams: over the cap the preflight reads none, and the person sees why it asks.
  const cap = archive ? ALLOWANCE_ARCHIVES_PER_HOUR : ALLOWANCE_WRITES_PER_HOUR;
  if (allowance.writesLastHour >= cap) return 'over-cap';
  const touched = allowance.touchedTeams;
  if (!touched || touched.length === 0) return 'team-unknown';
  const allowed = new Set(allowance.allowedTeams);
  if (!touched.every((team) => allowed.has(team))) return 'team-not-allowed';
  if (allowanceChainOriginOf(allowance.sessionId) !== 'team') return 'not-team-origin';
  const agentPath = facts.identity?.agentPath ?? facts.principalTurn?.agentPath;
  return allowance.sessionId &&
    unmarkedOrMarkedOnlyFrom(allowance.sessionId, agentPath, allowance.connectionId)
    ? 'allowed'
    : 'marked-elsewhere';
}

/** Where the Activity lines go; wired at boot. */
let activity: Pick<ActivityService, 'emit'> | undefined;

/**
 * Wire the Activity trail. Called once at boot; `undefined` in tests.
 *
 * @param next - The Activity service, or `undefined` to drop it.
 */
export function setAllowanceActivity(next: Pick<ActivityService, 'emit'> | undefined): void {
  activity = next;
}

/** How long a runtime gate's line stands for the DorkOS gate's answer on the same call. */
const LINE_WINDOW_MS = 2 * 60_000;
/** Calls a runtime gate wrote the line for, by digest, with how many and when. Bounded. */
const runtimeLines = new Map<string, { count: number; at: number }>();

/**
 * Whether this gate writes the line. A runtime gate always does, and leaves a note for the DorkOS
 * gate, which answers the same call next: it takes one note instead of a second line. Two separate
 * identical calls each leave their own note, so each still gets one line.
 */
function writesLine(key: string, gate: 'runtime' | 'probe' | undefined, now: number): boolean {
  for (const [stale, note] of runtimeLines) {
    if (now - note.at <= LINE_WINDOW_MS && runtimeLines.size < 1_000) break;
    runtimeLines.delete(stale);
  }
  const note = runtimeLines.get(key);
  if (gate === 'runtime') {
    runtimeLines.delete(key);
    runtimeLines.set(key, { count: (note?.count ?? 0) + 1, at: now });
    return true;
  }
  if (!note) return true;
  if (note.count > 1) runtimeLines.set(key, { ...note, count: note.count - 1 });
  else runtimeLines.delete(key);
  return false;
}

/**
 * The one Activity line for a write the allowance let through, or kept asking because of the cap.
 * Never names arguments. The same call at both gates writes it once ({@link writesLine}).
 *
 * @param facts - What the call was decided on.
 * @param why - `allowed` or `over-cap`; anything else writes nothing.
 * @param auditKind - The kind's Activity event type.
 * @param now - The clock, for tests.
 */
export function recordAllowance(
  facts: AgentAllowanceFacts,
  why: AllowanceWhy,
  auditKind: string,
  now: number = Date.now()
): void {
  const allowance = facts.allowance;
  if (!activity || !allowance || facts.gate === 'probe') return;
  if (why !== 'allowed' && why !== 'over-cap') return;
  if (!writesLine(`${why}:${allowance.digest}`, facts.gate, now)) return;
  const who = facts.identity?.displayName ?? 'An agent';
  const agentPath = facts.identity?.agentPath;
  const archive = facts.action.id === ALLOWANCE_ARCHIVE_ACTION;
  const allowed = archive
    ? `${who} is archiving a Linear issue without asking, as you allowed`
    : `${who} changed something in Linear without asking, as you allowed`;
  const capped = archive
    ? `${who} reached its limit of ${ALLOWANCE_ARCHIVES_PER_HOUR} Linear archives an hour, so it asks`
    : `${who} reached its limit of ${ALLOWANCE_WRITES_PER_HOUR} Linear changes an hour, so it asks`;
  void activity.emit({
    actorType: 'agent',
    ...(agentPath ? { actorId: agentPath } : {}),
    actorLabel: who,
    category: 'agent',
    eventType: auditKind,
    resourceType: 'connection',
    resourceId: allowance.connectionId,
    resourceLabel: archive
      ? 'Archive an issue in a connected app'
      : 'Change something in a connected app',
    summary: why === 'allowed' ? allowed : capped,
    ...(allowance.sessionId ? { linkPath: sessionPath({ session: allowance.sessionId }) } : {}),
    metadata: {
      promptKind: 'connector.write.agent-allowance',
      actionId: facts.action.id,
      connectionId: allowance.connectionId,
      operation: allowance.slug,
      teams: [...(allowance.touchedTeams ?? [])],
      writesLastHour: allowance.writesLastHour,
      chainOrigin: allowanceChainOriginOf(allowance.sessionId),
      markSources: allowance.sessionId ? markSourceKeysOf(allowance.sessionId) : [],
      ...(why === 'over-cap' ? { reason: 'over-cap' } : {}),
      ...(allowance.agentId ? { agentId: allowance.agentId } : {}),
      ...(agentPath ? { agentPath } : {}),
      ...(allowance.sessionId ? { sessionId: allowance.sessionId } : {}),
    },
  });
}

/**
 * Forget which lines were written. For tests.
 *
 * @internal Exported for testing.
 */
export function resetAllowanceLines(): void {
  runtimeLines.clear();
}

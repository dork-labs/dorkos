/**
 * The rule behind the `connector.write.agent-allowance` prompt kind (DOR-5645): a Linear write by an
 * agent a person let change issues there without asking. `should-ask.ts` calls it, at both gates
 * that would show a card: DorkOS's own (`permission-enforcement.ts`) and Claude Code's
 * (`runtimes/claude-code/tool-gate/allowance-skips-card.ts`). One function decides both, so they
 * cannot disagree.
 *
 * A write skips the card only when every one of these holds, and asks otherwise:
 *
 * 1. the action is `connectors.execute_write` and the stored class is `write`;
 * 2. the app is Linear, checked here as well as where the yes was set;
 * 3. the operation is one of {@link ALLOWANCE_WRITE_SLUGS}, by exact name;
 * 4. the person's yes is live for this agent on this connection (`agent-allowances.ts` `liveFor`);
 * 5. every team the write touches is one the yes names, compared exactly. The preflight reads the
 *    issue's team through the agent's own read access (`connectors/access/allowance-preflight.ts`);
 *    a team it could not read asks;
 * 6. the agent made fewer than {@link ALLOWANCE_WRITES_PER_HOUR} writes on this connection in the
 *    last hour, counted from the usage record. A write is counted only once it starts, so writes
 *    the agent has in flight at once can each pass: the cap can go over by that many;
 * 7. somebody on the team started the chain the turn belongs to ({@link setAllowanceChainOrigin}).
 *    Until a reader is wired every turn reads as `unknown`, so every write still asks.
 *
 * Each call it lets through writes one Activity line, and so does one it keeps asking because of
 * the cap, so the person sees why.
 *
 * @module services/core/prompts/agent-allowance
 */
import type { ActivityService } from '../../record/activity/activity-service.js';
import { sessionPath } from '@dorkos/shared/session-link';
import {
  AGENT_ALLOWANCE_TOOLKIT,
  AGENT_ALLOWANCE_WRITE_OPERATIONS,
  AGENT_ALLOWANCE_WRITES_PER_HOUR,
} from '@dorkos/shared/connector-agent-allowance-schemas';

/** The one action an allowed write can be. */
export const ALLOWANCE_WRITE_ACTION = 'connectors.execute_write';

/** The one app an allowance covers today (`@dorkos/shared/connector-agent-allowance-schemas`). */
export const ALLOWANCE_TOOLKIT = AGENT_ALLOWANCE_TOOLKIT;

/** The writes an allowance covers, by exact operation name; everything else asks. */
export const ALLOWANCE_WRITE_SLUGS: ReadonlySet<string> = new Set(AGENT_ALLOWANCE_WRITE_OPERATIONS);

/** The most allowed writes one agent makes on one connection in a rolling hour. */
export const ALLOWANCE_WRITES_PER_HOUR = AGENT_ALLOWANCE_WRITES_PER_HOUR;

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
  /** This agent's writes on this connection in the last hour, before this one. */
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
  | 'not-write-class'
  | 'unsupported-app'
  | 'not-covered'
  | 'no-allowance'
  | 'team-unknown'
  | 'team-not-allowed'
  | 'over-cap'
  | 'not-team-origin'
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
   * `runtime` when a runtime's own gate asks before the tool runs. The DorkOS gate then decides the
   * same call again, and writes no second Activity line for it.
   */
  gate?: 'runtime';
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
  if (facts.action.id !== ALLOWANCE_WRITE_ACTION) return 'not-this-kind';
  if (!allowance) return 'no-allowance-facts';
  if (allowance.classification !== 'write') return 'not-write-class';
  if (allowance.toolkit.toLowerCase() !== ALLOWANCE_TOOLKIT) return 'unsupported-app';
  if (!ALLOWANCE_WRITE_SLUGS.has(allowance.slug)) return 'not-covered';
  if (!allowance.agentId || !allowance.allowedTeams || allowance.allowedTeams.length === 0) {
    return 'no-allowance';
  }
  // Before the teams: over the cap the preflight reads none, and the person sees why it asks.
  if (allowance.writesLastHour >= ALLOWANCE_WRITES_PER_HOUR) return 'over-cap';
  const touched = allowance.touchedTeams;
  if (!touched || touched.length === 0) return 'team-unknown';
  const allowed = new Set(allowance.allowedTeams);
  if (!touched.every((team) => allowed.has(team))) return 'team-not-allowed';
  return allowanceChainOriginOf(allowance.sessionId) === 'team' ? 'allowed' : 'not-team-origin';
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
function writesLine(key: string, gate: 'runtime' | undefined, now: number): boolean {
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
  if (!activity || !allowance || (why !== 'allowed' && why !== 'over-cap')) return;
  if (!writesLine(`${why}:${allowance.digest}`, facts.gate, now)) return;
  const who = facts.identity?.displayName ?? 'An agent';
  const agentPath = facts.identity?.agentPath;
  void activity.emit({
    actorType: 'agent',
    ...(agentPath ? { actorId: agentPath } : {}),
    actorLabel: who,
    category: 'agent',
    eventType: auditKind,
    resourceType: 'connection',
    resourceId: allowance.connectionId,
    resourceLabel: 'Change something in a connected app',
    summary:
      why === 'allowed'
        ? `${who} changed something in Linear without asking, as you allowed`
        : `${who} reached its limit of ${ALLOWANCE_WRITES_PER_HOUR} Linear changes an hour, so it asks`,
    ...(allowance.sessionId ? { linkPath: sessionPath({ session: allowance.sessionId }) } : {}),
    metadata: {
      promptKind: 'connector.write.agent-allowance',
      actionId: facts.action.id,
      connectionId: allowance.connectionId,
      operation: allowance.slug,
      teams: [...(allowance.touchedTeams ?? [])],
      writesLastHour: allowance.writesLastHour,
      ...(why === 'over-cap' ? { reason: 'over-cap' } : {}),
      ...(allowance.agentId ? { agentId: allowance.agentId } : {}),
      ...(agentPath ? { agentPath } : {}),
      ...(allowance.sessionId ? { sessionId: allowance.sessionId } : {}),
    },
  });
}

/** Forget which lines were written. For tests. */
export function resetAllowanceLines(): void {
  runtimeLines.clear();
}

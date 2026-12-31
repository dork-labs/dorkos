/**
 * The record of each issue or comment write that showed no card (`team-write-decision.ts`): saved
 * as DorkOS's gate lets the write through, before it is sent, and completed once the call ended.
 * Completing it also writes the one Activity line.
 *
 * A record names the agent, the chat, the operation, the issue or comment, the argument names, who
 * started the chain and every source the chat ever read; never a value or any text. One that can't
 * be saved stops the write from skipping its card. One nobody completed says the outcome is
 * unknown.
 *
 * Rows live in the connector database, behind {@link UnaskedWriteStore}
 * (`connectors/access/team-writes/unasked-writes-store.ts`), wired at boot.
 *
 * @module services/core/prompts/team-write-records
 */
import { sessionPath } from '@dorkos/shared/session-link';
import type { ChainOrigin } from '@dorkos/shared/turn-start-carries';
import { logger } from '../../../lib/logger.js';
import type { ActivityService } from '../../record/activity/activity-service.js';
import { PROMPT_KINDS } from './prompt-kinds.js';
import { teamIssueWriteLine } from './team-issue-writes.js';

/** How a recorded write ended. */
export type UnaskedWriteOutcome = 'success' | 'failed' | 'cancelled' | 'unknown';

/** One write, as it is saved before it is sent. */
export interface UnaskedWrite {
  /** The app, lower-case, from the stored revision. */
  readonly app: string;
  /** The connection it goes through. */
  readonly connectionId: string;
  /** The agent the authorization resolved. */
  readonly agentId: string;
  /** The agent's home, when known. */
  readonly agentPath?: string;
  /** The chat it is written from. */
  readonly sessionId: string;
  /** The operation's name, from the stored revision. */
  readonly operation: string;
  /** What it changes. */
  readonly targetKind: 'issue' | 'comment';
  /** The issue or comment, when the call names one that looks like one. */
  readonly target?: string;
  /** The names of the call's arguments. */
  readonly argumentNames: readonly string[];
  /** Who started the chain. */
  readonly chainOrigin: ChainOrigin;
  /** Whether that was worked out from a room's records. */
  readonly originInferred: boolean;
  /** One key per source the chat ever read; `unknown` for one no record names. */
  readonly sources: readonly string[];
}

/** Where the records are kept. */
export interface UnaskedWriteStore {
  /** Save one write before it is sent. Throws when it can't be saved. */
  open(write: UnaskedWrite): string;
  /** Say how a write ended, and what it changed when the app's answer named it. */
  complete(id: string, outcome: UnaskedWriteOutcome, target?: string): void;
  /** Throws when the records can't be read, so none could be saved either. */
  check(): void;
}

/** A write this process let through and has not run yet. */
interface Waiting {
  readonly id: string;
  readonly write: UnaskedWrite;
  readonly agentName: string;
}

/** How many calls may wait to run at once, oldest dropped first: a dropped one stays open. */
const MEMORY = 10_000;

let store: UnaskedWriteStore | undefined;
let activity: Pick<ActivityService, 'emit'> | undefined;

/** `<digest>|<chat>` → the writes let through under it, oldest first. */
const waiting = new Map<string, Waiting[]>();

/**
 * Wire where the records are kept, once at boot. Unset, no write can be recorded, so every one asks.
 *
 * @param next - The store, or `undefined` to drop it.
 */
export function setUnaskedWriteStore(next: UnaskedWriteStore | undefined): void {
  store = next;
  waiting.clear();
}

/**
 * Wire the Activity trail each write's line goes to.
 *
 * @param next - The Activity service, or `undefined` to drop it.
 */
export function setUnaskedWriteActivity(next: Pick<ActivityService, 'emit'> | undefined): void {
  activity = next;
}

/**
 * Whether a write could be recorded now, for a runtime's own gate: it saves nothing, since DorkOS's
 * gate decides the call again and saves it there.
 */
export function canRecordWrite(): boolean {
  try {
    store?.check();
    return store !== undefined;
  } catch {
    return false;
  }
}

/**
 * Save a write before it is sent.
 *
 * @param write - The write.
 * @param digest - The call's binding digest, which finds it again as it runs.
 * @param agentName - The agent's name, for the Activity line.
 * @returns Whether it was saved. A write that wasn't asks.
 */
export function openUnaskedWrite(
  write: UnaskedWrite,
  digest: string,
  agentName: string | undefined
): boolean {
  try {
    if (!store) return false;
    const id = store.open(write);
    const key = `${digest}|${write.sessionId}`;
    const same = waiting.get(key) ?? [];
    waiting.set(key, [...same, { id, write, agentName: agentName ?? 'An agent' }]);
    if (waiting.size > MEMORY) waiting.delete(waiting.keys().next().value!);
    return true;
  } catch (err) {
    logger.warn('[connectors] could not record a write before sending it; asking as usual', {
      operation: write.operation,
      err: err instanceof Error ? err.message : String(err),
    });
    return false;
  }
}

/**
 * Take the record of a call as it runs, or `undefined` for a call that has none.
 *
 * @param digest - The call's binding digest.
 * @param sessionId - The chat it runs in.
 * @returns Completes the record: how the call ended, and what the app said it changed. Never throws.
 */
export function takeUnaskedWrite(
  digest: string,
  sessionId: string | undefined
): ((outcome: UnaskedWriteOutcome, target?: string) => void) | undefined {
  const key = `${digest}|${sessionId ?? ''}`;
  const [next, ...rest] = waiting.get(key) ?? [];
  if (!next) return undefined;
  if (rest.length > 0) waiting.set(key, rest);
  else waiting.delete(key);
  return (outcome, target) => {
    try {
      store?.complete(next.id, outcome, target);
    } catch (err) {
      logger.warn('[connectors] could not complete the record of a write; it stays open', {
        id: next.id,
        err: err instanceof Error ? err.message : String(err),
      });
    }
    writeLine(next, outcome, target);
  };
}

/** The one Activity line for a write, once it ended. Names only. */
function writeLine(record: Waiting, outcome: UnaskedWriteOutcome, target: string | undefined) {
  const { write, agentName } = record;
  const line = teamIssueWriteLine({
    agentName,
    toolkit: write.app,
    slug: write.operation,
    issue: write.targetKind === 'issue' ? (target ?? write.target) : undefined,
    argumentNames: write.argumentNames,
    sources: write.sources,
    outcome,
  });
  if (!line || !activity) return;
  void activity.emit({
    actorType: 'agent',
    ...(write.agentPath ? { actorId: write.agentPath } : {}),
    actorLabel: agentName,
    category: 'agent',
    eventType: PROMPT_KINDS['connector.write.team-issue'].auditKind,
    resourceType: 'connection',
    resourceId: write.connectionId,
    resourceLabel: 'Change something in a connected app',
    summary: line.summary,
    linkPath: sessionPath({ session: write.sessionId }),
    metadata: {
      promptKind: 'connector.write.team-issue',
      ...line.metadata,
      recordId: record.id,
      connectionId: write.connectionId,
      chainOrigin: write.chainOrigin,
      agentId: write.agentId,
      ...(write.agentPath ? { agentPath: write.agentPath } : {}),
      sessionId: write.sessionId,
    },
  });
}

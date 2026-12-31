/**
 * What the connector preflight reads for the owner's team-writes rule
 * (`core/prompts/team-write-decision.ts`): the write itself, from the stored revision, whether the
 * owner's confirmation counts for the connection, and whether the issue or comment it changes, or
 * the team a new or moved issue goes to, is synced outside the app. This file only reads.
 *
 * The sync state comes through {@link TeamWriteSyncCheck}. With no check wired, or one that throws,
 * the answer is "can't tell", and the write asks.
 *
 * @module services/connectors/access/team-write-preflight
 */
import type { Db } from '@dorkos/db';
import { logger } from '../../../lib/logger.js';
import type { ServerPrincipalProof } from '../../core/connections-lease/index.js';
import type { TeamWriteRead } from '../../core/prompts/team-write-decision.js';
import type { AuthorizedConnectorExecution } from '../execution/authorization-service.js';
import { principalTurnOf } from '../principal/server-principal.js';
import { teamWritesConfirmedFor } from './team-writes-store.js';
import type { SyncQuestion } from './team-writes/sync-answers.js';
import {
  teamIssueWriteChecks,
  teamIssueWriteTarget,
  teamWriteWhyNow,
  trackerNameOf,
} from './team-writes/write-rules.js';

/** What one write is checked against, for the sync check. */
interface TeamWriteTarget {
  /** The connection the preflight authorized. */
  readonly connectionId: string;
  /** The app, from the stored revision, lower-case. */
  readonly toolkit: string;
  /** Everything to ask about, at least one, with each id as the agent wrote it. Untrusted. */
  readonly asked: readonly SyncQuestion[];
  /** The turn's verified principal: the check reads as the same agent. */
  readonly principal: ServerPrincipalProof;
}

/**
 * Whether anything a write is checked against is synced outside the app: `true`, `false` only when
 * none of it is, or `undefined` when it can't be told.
 */
export type TeamWriteSyncCheck = (target: TeamWriteTarget) => Promise<boolean | undefined>;

let syncCheck: TeamWriteSyncCheck | undefined;

/**
 * Wire the sync check, once at boot. Unset, no sync state can be told.
 *
 * @param next - The check, or `undefined` to drop it.
 */
export function setTeamWriteSyncCheck(next: TeamWriteSyncCheck | undefined): void {
  syncCheck = next;
}

/** What to ask about one write; `undefined` when a thing it must be checked against has no usable id. */
function questionsOf(authorized: AuthorizedConnectorExecution): SyncQuestion[] | undefined {
  const { toolkit, operationSlug } = authorized.operation;
  const names = Object.keys(authorized.arguments);
  const asked: SyncQuestion[] = [];
  for (const { kind, argument } of teamIssueWriteChecks(toolkit, operationSlug, names)) {
    const id = authorized.arguments[argument];
    if (typeof id !== 'string' || id.trim() === '') return undefined;
    asked.push({ kind, id });
  }
  return asked.length > 0 ? asked : undefined;
}

/** The sync state of what a write is checked against, or `undefined` when it can't be told. */
async function syncedOf(
  authorized: AuthorizedConnectorExecution,
  connectionId: string,
  principal: ServerPrincipalProof
): Promise<boolean | undefined> {
  const asked = questionsOf(authorized);
  if (!syncCheck || !asked) return undefined;
  try {
    const answer: unknown = await syncCheck({
      connectionId,
      toolkit: authorized.operation.toolkit.toLowerCase(),
      asked,
      principal,
    });
    return typeof answer === 'boolean' ? answer : undefined;
  } catch {
    // The error's own text is left out: it could quote the app's answer.
    logger.warn('[connectors] the sync check failed; asking as usual', { connectionId });
    return undefined;
  }
}

/**
 * The team-writes facts of one prepared write. The sync state is read only when everything else
 * already lets the write through, so a write that asks anyway spends no read.
 *
 * @param db - The connector database.
 * @param tool - The tool the call runs.
 * @param authorized - The call, prepared as the agent.
 * @param principal - The turn's verified principal.
 */
export async function teamWriteFactOf(
  db: Db,
  tool: string,
  authorized: AuthorizedConnectorExecution,
  principal: ServerPrincipalProof
): Promise<TeamWriteRead> {
  const { toolkit, operationSlug: slug, capabilityClassification } = authorized.operation;
  const { connectionId, agentId, sessionId, digest } = authorized.authorityBinding.approvalScope;
  const named = teamIssueWriteTarget(toolkit, slug);
  const target = named && trackerNameOf(authorized.arguments[named]);
  const fact: TeamWriteRead = {
    toolkit,
    slug,
    classification: capabilityClassification,
    argumentNames: Object.keys(authorized.arguments),
    confirmed: teamWritesConfirmedFor(db, connectionId),
    synced: undefined,
    ...(target ? { target } : {}),
  };
  if (!fact.confirmed) return fact;
  const ifUnsynced = teamWriteWhyNow({
    action: { id: tool },
    ...principalTurnOf(principal),
    teamWrite: { ...fact, synced: false, connectionId, agentId, sessionId, digest },
  });
  if (ifUnsynced !== 'allowed') return fact;
  return { ...fact, synced: await syncedOf(authorized, connectionId, principal) };
}

/**
 * What the work graph's read tools share (W4, DOR-4970; DOR-4972): the ports
 * the composition root hands them, the audit deps they read their reader
 * from, the MCP surface they all take, and the store they fail on until
 * startup installs it. Their page fields are the API's own
 * (`@dorkos/shared/paging`).
 *
 * @module services/work-graph/reads/read-tool-parts
 */
import {
  CapabilityToolError,
  type CapabilityDeps,
} from '../../core/capabilities/capability-definition.js';
import type { CapabilityInvocationContext } from '../../core/capabilities/index.js';
import type { AuditReader } from '../../record/audit/visibility.js';
import type { Db } from '@dorkos/db';
import type { EntityRef } from '@dorkos/shared/entity-ref';
import type { WorkKind } from '@dorkos/shared/work-graph-reads';
import type { ProgramFacts } from './work-item-chats.js';
import { getWorkGraphDb, getWorkLinkStore, type WorkLinkStore } from '../index.js';

/** The audit deps a read takes its reader and roster from. */
export type AuditDeps = NonNullable<CapabilityDeps['auditDeps']>;

/**
 * What these reads take from other domains, passed in by the composition root
 * (`core/self-description/dorkos-registry.ts`), so the work graph imports none
 * of them (the services import rule, DOR-4924).
 */
export interface WorkGraphReadPorts {
  /** Who is reading, from the call's context: the audit read side's `readerFor`. */
  readerOf: (
    audit: Pick<AuditDeps, 'accounts'>,
    context?: CapabilityInvocationContext
  ) => AuditReader;
  /** The chats among these the reader may read: the audit read side's one rule. */
  readable: (reader: AuditReader, chatIds: readonly string[]) => ReadonlySet<string>;
  /** A chat's title, or null. */
  titleOf: (chatId: string) => Promise<string | null>;
  /**
   * Pass on to the calling turn where the words of these chats came from, since a title shown may
   * quote them (DOR-3969, spec `fewer-asks` §8.2.1): nothing for chats of the team's words alone.
   */
  markTitleSources: (context: CapabilityInvocationContext, chatIds: readonly string[]) => void;
  /**
   * Whether the call is the owner's own: only `request.personOnRestPath` (a
   * person's read on the capability's REST path, with no program credential)
   * or a trusted caller. A user id alone is not proof. A read that must not
   * read as the owner for a caller nobody named asks this (DOR-4972).
   */
  namesPerson: (context?: CapabilityInvocationContext) => boolean;
  /**
   * What the owner reads of the programs that held spans on one item (DOR-5463):
   * each program's name, from the key table, and its note while it holds the
   * claim. A key that is gone is absent from the answer.
   */
  programFacts: (
    db: Db,
    ref: EntityRef<WorkKind>,
    keyIds: readonly string[]
  ) => ReadonlyMap<string, ProgramFacts>;
}

/**
 * The audit deps these reads take their reader and roster from, throwing if
 * the registry was composed without them (a wiring bug, caught at boot).
 *
 * @param deps - The capability bag.
 */
export function requireAuditDeps(deps: CapabilityDeps): AuditDeps {
  if (!deps.auditDeps) {
    throw new Error('Work graph read invoked without auditDeps in the registry bag.');
  }
  return deps.auditDeps;
}

/** Both MCP servers, read-only, safe to repeat. */
export const READ_TOOL = {
  servers: ['in-session', 'external'] as ('in-session' | 'external')[],
  annotations: { idempotentHint: true },
};

/** The installed database and edge store, or "still starting" until startup installs them. */
export function workGraphDb(): { db: Db; links: WorkLinkStore } {
  const db = getWorkGraphDb();
  const links = getWorkLinkStore();
  if (!db || !links) {
    throw new CapabilityToolError({ code: 'NOT_READY', error: 'DorkOS is still starting.' });
  }
  return { db, links };
}

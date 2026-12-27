/**
 * Who may use the saved chat folders, and what each of their capabilities needs (DOR-4978): only a
 * person, by the first-Send bar (`routes/session-person-birth.ts`), asked before anything the call
 * sent is looked at.
 *
 * @module services/core/runtime-doors/session-locations/session-location-person
 */
import { z } from 'zod';

import {
  CapabilityToolError,
  type CapabilityDeps,
} from '../../capabilities/capability-definition.js';
import type { HttpCallerFacts } from '../../capabilities/context/caller-facts.js';
import type { RebuiltRefusal } from '../../capabilities/declarations/refusal-sentences.js';
import type { SessionLocationStore } from '../../runtime-seam/session-location-store.js';

/** What the saved chat folders need. */
interface SessionLocationDeps {
  /** The saved folders, on the installation database. */
  readonly store: Pick<
    SessionLocationStore,
    'findByCwd' | 'countFor' | 'save' | 'owned' | 'allocateLocationChat' | 'allocateAgentChat'
  >;
  /** Where a registered agent's folder is, or `undefined` for an agent not registered here. */
  readonly agentPath?: (agentId: string) => string | undefined;
  /** Mints a new chat's id; the server's own random id, unless a test names one. */
  readonly mintChatId?: () => string;
}

declare module '../../capabilities/capability-definition.js' {
  interface CapabilityDeps {
    /** The saved chat folders and the chats started in them, on `/api/session-locations` (DOR-4978). */
    sessionLocationDeps?: SessionLocationDeps;
  }
}

/** What a caller that carries no answer of the bar is told. */
const ONLY_A_PERSON = 'Only a person can choose a chat folder.';

/** The first-Send bar's refusal, whose sentence says what the caller is missing. */
export const NOT_A_PERSON = 'CHAT_FOLDER_NOT_A_PERSON';
const NotAPersonSchema = z.object({ said: z.string().min(1).max(500) });

/**
 * Read the bar's refusal back for the mount (`httpErrors.rebuilds`).
 *
 * @param payload - The tool error's payload.
 */
export function notAPerson(payload: unknown): RebuiltRefusal | undefined {
  const read = NotAPersonSchema.safeParse(payload);
  return read.success ? { status: 403, code: 'person_only', detail: read.data.said } : undefined;
}

/**
 * The caller's own bar and owner key, once a person passed it.
 *
 * @param facts - The caller facts the mount worked out, or `undefined` off the HTTP doors.
 * @throws The bar's own refusal, or the refusal of a call that carries no answer.
 */
export function askPerson(
  facts: HttpCallerFacts | undefined
): NonNullable<HttpCallerFacts['personChat']> {
  const person = facts?.personChat;
  const said = person ? person.refusal()?.body.detail : ONLY_A_PERSON;
  if (!person || said !== undefined) {
    const error = said ?? ONLY_A_PERSON;
    throw new CapabilityToolError({ code: NOT_A_PERSON, error, said: error });
  }
  return person;
}

/**
 * The deps, or a fault: the domain is composed only with them.
 *
 * @param deps - The registry's deps.
 */
export function sessionLocationDepsOf(deps: CapabilityDeps): SessionLocationDeps {
  if (!deps.sessionLocationDeps) throw new Error('Saved chat folders are unavailable.');
  return deps.sessionLocationDeps;
}

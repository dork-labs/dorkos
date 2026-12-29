/**
 * What every session-relay door shares (`session-relay-capabilities.ts`, `link-hub-capability.ts`,
 * DOR-4978): the deps composed at boot, a door's path, its refusals, its audit row and the
 * status it answers with.
 *
 * @module services/core/session-relay-doors/session-relay-door-parts
 */
import type {
  SessionRelayDevice,
  SessionRelayPresence,
  SessionRelayStatus,
} from '@dorkos/shared/session-relay-link';
import type { HttpSurface } from '@dorkos/shared/capabilities';
import { CapabilityToolError, type CapabilityDeps } from '../capabilities/capability-definition.js';
import type { RecordAuditInput } from '../../record/audit/audit-trail.js';
import type { RelayPin } from '../session-relay/pin-store.js';
import type { LinkToHubResult } from '../session-relay/relay-link.js';
import type { ApprovalKeys } from '../session-relay/approval-key-store.js';

/** What the session-relay doors read and change, composed at boot (`routes/session-relay.ts`). */
export interface SessionRelayDoorDeps {
  /** Whether this server is a hub. */
  isHub: () => boolean;
  /** Whether the experiment is on. */
  enabled: () => boolean;
  /** Whether an owner account exists. */
  ownerExists: () => boolean;
  /** The stored pin, paused or not. */
  readPin: () => RelayPin | null;
  /** Change the level or the pause. */
  updatePin: (patch: Partial<Pick<RelayPin, 'level' | 'paused'>>) => Promise<RelayPin | null>;
  /** Link to a hub. */
  link: (input: { linkCode: string; computerName: string }) => Promise<LinkToHubResult>;
  /** Forget the pin and close the live connection. */
  clearPin: () => void;
  /** Close the live connection, keeping the pin. */
  closeRelay: () => void;
  /** The dialer: whether its connection is open now, and why its last dial failed. */
  dial: {
    connected: () => boolean;
    homeProblem: () => SessionRelayStatus['homeProblem'] | null;
  };
  /** The name to offer when linking. */
  suggestedName: () => string;
  /** Whether someone is using this computer from the web now. */
  presence: () => SessionRelayPresence;
  /** Every browser seen here, most recent first. */
  devices: () => SessionRelayDevice[];
  /** The approvals passkeys. */
  passkeys: {
    /** The pinned keys, or `null` when none. */
    readKeys: () => ApprovalKeys | null;
    /** Whether the keys file is there but damaged. */
    keysUnreadable: () => boolean;
  };
  /** Run one change to the pin at a time (`withRelayPinLock`). */
  withPinLock: <T>(change: () => T | Promise<T>) => Promise<T>;
  /** Record one change in the audit log, as the request's own caller. */
  recordAudit: (input: RecordAuditInput) => unknown;
}

declare module '../capabilities/capability-definition.js' {
  interface CapabilityDeps {
    /** The session-relay doors on `/api/session-relay` (DOR-4978). */
    sessionRelayDeps?: SessionRelayDoorDeps;
  }
}

/** The deps, or a fault: the domain is composed only with them. */
export function depsOf(deps: CapabilityDeps): SessionRelayDoorDeps {
  if (!deps.sessionRelayDeps) throw new Error('Chat from the web is unavailable.');
  return deps.sessionRelayDeps;
}

/**
 * Where the link stands now. Never the relay secret. The hand routes answer
 * with it too (`routes/session-relay.ts`).
 *
 * @param relay - The pin, the live connection and the name to offer.
 */
export function statusOf(
  relay: Pick<SessionRelayDoorDeps, 'readPin' | 'dial' | 'suggestedName'>
): SessionRelayStatus {
  const pin = relay.readPin();
  const homeProblem = pin === null ? null : relay.dial.homeProblem();
  return {
    linked: pin !== null,
    hubOrigin: pin?.hubOrigin ?? null,
    computerName: pin?.computerName ?? null,
    level: pin?.level ?? 'chat',
    paused: pin?.paused ?? false,
    connected: pin !== null && !pin.paused && relay.dial.connected(),
    ...(homeProblem ? { homeProblem } : {}),
    pinnedAt: pin?.pinnedAt ?? null,
    suggestedName: relay.suggestedName(),
  };
}

/** Refuse with one of this group's fixed sentences. */
export function refuse(code: string, error: string): never {
  throw new CapabilityToolError({ code, error });
}

/** Record one change, actor taken from the request's own scope. */
export function audit(
  relay: SessionRelayDoorDeps,
  action: string,
  operation: 'create' | 'modify' | 'remove',
  summary: string,
  refusedFor?: string
): void {
  relay.recordAudit({
    action: `session-relay.${action}`,
    operation,
    outcome: refusedFor === undefined ? 'ok' : 'refused',
    ...(refusedFor === undefined ? {} : { error: refusedFor }),
    target: { type: 'session-relay', id: 'this-computer' },
    summary,
    source: { surface: 'app' },
  });
}

/** One door's path under `/api/session-relay`, with no cache. */
export function door(method: HttpSurface['method'], path: string, person = true): HttpSurface {
  return {
    method,
    path: `/api/session-relay${path}`,
    noStore: true,
    ...(person ? { audience: 'person' as const } : {}),
  };
}

/** Why a person's door has no permission area: no agent can call it. */
export const PERSON_NOTE = 'a person’s own chat-from-the-web setting; agents are refused';

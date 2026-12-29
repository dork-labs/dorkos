/**
 * What a mini app's forward and room calls run through (DOR-4978): the forward service, which keeps
 * the comments waiting for the person's Allow, and the room threads. One of each per server, handed
 * in at the composition root, so the send and its Allow reach the same kept comments.
 *
 * @module services/extensions/http-capabilities/extension-call-deps
 */
import type { CapabilityDeps } from '../../core/capabilities/capability-definition.js';
import type { MiniAppCaller } from '../../core/capabilities/context/mini-app-pass.js';
import type { RoomViewer } from '../../core/member-checks/member-gate.js';
import type { PersonForwards } from '../forward/person-forward.js';
import type { ExtensionRoomThreads } from '../rooms/extension-room-threads.js';

/** The mini app a call came through, as its audit row names it. */
export interface AuditedApp {
  readonly id: string;
  readonly name: string;
}

/** How an audited call ended. */
type AuditOutcome = 'ok' | 'refused' | 'failed';

/** The audit rows the calls write (`routes/mini-app-call-audit.ts`). */
interface ExtensionCallAudit {
  /** One forward: how it ended, which rule refused it, and what was posted, by id. */
  readonly forward: (
    app: AuditedApp,
    outcome: AuditOutcome,
    why?: string,
    sent?: { readonly forwardId: string; readonly agentId: string; readonly itemId: string }
  ) => void;
  /** One room reply: the room, the entry, how it ended, and which rule refused it. */
  readonly reply: (
    app: AuditedApp,
    roomId: string,
    entryId: string,
    outcome: AuditOutcome,
    why?: string
  ) => void;
}

/** What the forward and room doors run through. */
export interface ExtensionCallDeps {
  /** Forwards, their answers, and the comments waiting for an Allow. */
  readonly forwards: PersonForwards;
  /** Room threads, read and answered as the person. */
  readonly threads: ExtensionRoomThreads;
  /** Whether the person is in a room. */
  readonly isIn: (roomId: string, viewer: RoomViewer) => boolean;
  /** Where each forward and reply is recorded. */
  readonly audit: ExtensionCallAudit;
}

declare module '../../core/capabilities/capability-definition.js' {
  interface CapabilityDeps {
    /** A mini app's forward and room calls on `/api/extensions` (DOR-4978). */
    extensionCallDeps?: ExtensionCallDeps;
  }
}

/** The person behind a call, and their window. */
export type PersonCaller = MiniAppCaller & Required<Pick<MiniAppCaller, 'author' | 'viewer'>>;

/**
 * The deps, or a fault: the domain is composed only with them.
 *
 * @param deps - The registry's deps.
 */
export function extensionCallDepsOf(deps: CapabilityDeps): ExtensionCallDeps {
  if (!deps.extensionCallDeps) throw new Error('Mini app calls are unavailable.');
  return deps.extensionCallDeps;
}

/**
 * The person a door's pass names, or a fault: the bar hands one on at every door that asks here.
 *
 * @param caller - The pass's caller.
 */
export function personCallerOf(caller: MiniAppCaller | undefined): PersonCaller {
  if (!caller?.author || !caller.viewer) throw new Error('The mini-app bar named no person.');
  return { ...caller, author: caller.author, viewer: caller.viewer };
}

/**
 * The ids in a comma-separated query value, or a repeated one.
 *
 * @param raw - The query value as sent.
 */
export function listedIds(raw: string | readonly string[] | undefined): string[] {
  return (typeof raw === 'string' ? raw : (raw ?? []).join(','))
    .split(',')
    .map((id) => id.trim())
    .filter((id) => id.length > 0);
}

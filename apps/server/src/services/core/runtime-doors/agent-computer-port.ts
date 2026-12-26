/**
 * What the agent computer's capability doors share (DOR-4978): the port they reach the computer
 * through, the surface every door declares, the refusals they document, and how one call runs.
 *
 * The computer itself is computer-side code (`services/computers`), so the doors take it through
 * {@link ComputerPort}, which `routes/computers.ts` hands over while this server holds one, and
 * which records the audit rows the control doors leave.
 *
 * @module services/core/runtime-doors/agent-computer-port
 */
import { CLIENT_ID_REQUIRED, type AccountOwnerCopy } from '@dorkos/shared/capabilities';
import type { ComputerErrorCode, ComputerInput } from '@dorkos/shared/computer-schemas';
import type { z } from 'zod';

import { logError, logger } from '../../../lib/logger.js';
import { CapabilityToolError } from '../capabilities/capability-definition.js';
import type { CapabilityHttpError } from '../capabilities/declarations/refusal-sentences.js';
import { COMPUTER_PROBLEMS, computerSays, computerToolCode } from './agent-computer-refusals.js';

/** What the doors reach: the computer this server holds. */
export interface ComputerPort {
  /** The computer's state. */
  readonly status: () => Promise<unknown>;
  /** Its screen, renewing the named window's control while it holds it. */
  readonly frame: (owner: string) => Promise<unknown>;
  /** Create the computer. */
  readonly create: () => Promise<unknown>;
  /** Start the retained computer. */
  readonly start: () => Promise<unknown>;
  /** Stop it. */
  readonly stop: () => Promise<unknown>;
  /** Open the vendor sign-in inside it. */
  readonly signIn: () => Promise<unknown>;
  /** Create a chat bound to it. */
  readonly session: () => Promise<unknown>;
  /** Take control for the named window; the port records that control started. */
  readonly acquire: (owner: string) => Promise<unknown>;
  /** Return the named window's control; the port records that control ended. */
  readonly release: (owner: string, leaseId: string) => Promise<void>;
  /** Send one desktop action under the window's lease; the port records a lease's first only. */
  readonly input: (owner: string, action: ComputerInput) => Promise<void>;
  /** The computer refusal a thrown error is, or `undefined` when it is none. */
  readonly refusalOf: (error: unknown) => ComputerErrorCode | undefined;
}

/** The computer this server holds (`routes/computers.ts`), or none: the doors' precheck reads it. */
let mounted: ComputerPort | undefined;

/**
 * Install the computer this server holds, or clear it.
 *
 * @param port - The computer, or `undefined` where this server holds none.
 */
export function setComputerPort(port: ComputerPort | undefined): void {
  mounted = port;
}

/** The computer this server holds, if any. */
export function computerPort(): ComputerPort | undefined {
  return mounted;
}

/** What both of the bar's refusals say, as the hand guard said them. */
const OWNER_ONLY_COMPUTER: AccountOwnerCopy = {
  personOnly: 'Only the owner can use this computer.',
  ownerOnly: 'Only the owner can use this computer.',
};

/**
 * What every door's surface declares but its method and path: the person-only audience, the
 * account-owner bar in the hand guard's words, the `computers` precheck, and the window.
 */
export const COMPUTER_SURFACE = {
  audience: 'person',
  callerBar: 'account-owner',
  accountOwnerCopy: OWNER_ONLY_COMPUTER,
  precheck: 'computers',
  requestFacts: ['clientId'],
} as const;

/** The tool code a call without its window is refused with (only below the mount). */
const WINDOW_MISSING = 'COMPUTER_WINDOW_MISSING';

/** The refusals every door documents, each with the hand routes' code and sentence. */
export const COMPUTER_HTTP_ERRORS: Readonly<Record<400 | 409 | 503, CapabilityHttpError>> = {
  400: {
    description:
      'No app window (`invalid_request`), the experiment off (`computer_disabled`), an ' +
      'unsupported host (`computer_unsupported`), or a sign-in needed inside it ' +
      '(`computer_sign_in_required`).',
    says: {
      ...computerSays(400),
      [WINDOW_MISSING]: { code: 'invalid_request', detail: CLIENT_ID_REQUIRED },
    },
  },
  409: {
    description:
      'Control lost (`computer_control_lost`) or cleanup unconfirmed (`computer_cleanup_uncertain`).',
    says: computerSays(409),
  },
  503: {
    description:
      'Computer unavailable or not ready (`temporarily_unavailable`), or setup failed ' +
      '(`computer_setup_failed`).',
    says: computerSays(503),
  },
};

/** A computer refusal, answered over HTTP with its declared sentence. */
function refuse(code: ComputerErrorCode): never {
  throw new CapabilityToolError({
    code: computerToolCode(code),
    error: COMPUTER_PROBLEMS[code].detail,
  });
}

/**
 * Run one computer call and answer as the hand route did: the answer checked against its schema,
 * a computer refusal in its own words, and anything else as unavailable.
 *
 * @param schema - The answer's schema.
 * @param action - The call, on the mounted computer.
 */
export async function onComputer<T>(
  schema: z.ZodType<T>,
  action: (port: ComputerPort) => Promise<unknown>
): Promise<T> {
  const port = mounted;
  if (!port) refuse('unavailable');
  try {
    return schema.parse(await action(port));
  } catch (error) {
    const refused = port.refusalOf(error);
    if (refused) refuse(refused);
    logger.warn('[Computers] A computer action failed', logError(error));
    refuse('unavailable');
  }
}

/**
 * The window's control-lease owner: the signed-in account and the window (`X-Client-Id`, read by
 * the mount), as the hand routes named it. Refused below the mount, where no window is known.
 *
 * @param context - The handler's context.
 */
export function windowOwner(context: {
  readonly request?: { readonly clientId?: string };
  readonly userId?: string;
}): string {
  const clientId = context.request?.clientId;
  if (clientId === undefined) {
    throw new CapabilityToolError({ code: WINDOW_MISSING, error: CLIENT_ID_REQUIRED });
  }
  return JSON.stringify([context.userId ?? 'local-owner', clientId]);
}

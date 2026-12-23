/**
 * The agent computer's two reads on the capability mount (DOR-4978): its status on
 * `GET /api/computers` and its screen on `GET /api/computers/frame`, with the answers and
 * refusals their hand routes had.
 *
 * **Where the hand routes were mounted** (`http.precheck: 'computers'`): while this server holds
 * no agent computer, both doors answer the bare `/api` 404 first, as the unmounted routes did.
 *
 * **The install's owner only** (`http.callerBar: 'account-owner'`): the one decision the hand
 * group's guard ran (`refuseUnlessAccountOwner`), `403 person_only` or `403 owner_only` with
 * "Only the owner can use this computer.", on the REST path and on `/invoke` alike. Below the
 * mount a call has no pass and is refused `person_only`; there is no MCP tool.
 *
 * **From the DorkOS app** (`http.requestFacts: ['clientId']`): then, as the guard did, the
 * window's `X-Client-Id`, read by the mount from the real request on both doors, or
 * `400 invalid_request`, "Open this from the DorkOS app.". The screen names its window's control
 * lease by the signed-in account and that window, as the hand route did.
 *
 * The computer itself is computer-side code (`services/computers`), so the doors take it through a
 * port ({@link ComputerReadPort}) that `routes/computers.ts` hands over where it mounts the routes.
 *
 * The writes beside them stay hand routes for now: no signed network-reach row lets an `act`
 * capability keep their reach from the network (`http/hand-routes/network-reach.baseline.json`).
 *
 * @module services/core/runtime-doors/agent-computer-capabilities
 */
import { CLIENT_ID_REQUIRED, type AccountOwnerCopy } from '@dorkos/shared/capabilities';
import {
  ComputerFrameSchema,
  ComputerStatusSchema,
  type ComputerErrorCode,
} from '@dorkos/shared/computer-schemas';
import { z } from 'zod';

import { logError, logger } from '../../../lib/logger.js';
import {
  CapabilityToolError,
  defineCapability,
  type CapabilityDomain,
} from '../capabilities/capability-definition.js';
import type { CapabilityHttpError } from '../capabilities/declarations/refusal-sentences.js';
import { COMPUTER_PROBLEMS, computerSays, computerToolCode } from './agent-computer-refusals.js';

/** What the doors read: the computer the hand routes hold, as they read it. */
export interface ComputerReadPort {
  /** The computer's state. */
  readonly status: () => Promise<unknown>;
  /** Its screen, renewing the named window's control while it holds it. */
  readonly frame: (owner: string) => Promise<unknown>;
  /** The computer refusal a thrown error is, or `undefined` when it is none. */
  readonly refusalOf: (error: unknown) => ComputerErrorCode | undefined;
}

/** The computer the routes mounted (`routes/computers.ts`), or none: the doors' precheck reads it. */
let mounted: ComputerReadPort | undefined;

/**
 * Install the computer the routes mounted on this server, or clear it.
 *
 * @param port - The computer the hand routes hold, or `undefined` where they are not mounted.
 */
export function setComputerReadPort(port: ComputerReadPort | undefined): void {
  mounted = port;
}

/** The computer the routes mounted on this server, if any. */
export function computerReadPort(): ComputerReadPort | undefined {
  return mounted;
}

/** What both of the bar's refusals say, as the hand guard said them. */
const OWNER_ONLY_COMPUTER: AccountOwnerCopy = {
  personOnly: 'Only the owner can use this computer.',
  ownerOnly: 'Only the owner can use this computer.',
};

/** The tool code a call without its window is refused with (only below the mount). */
const WINDOW_MISSING = 'COMPUTER_WINDOW_MISSING';

/** The refusals both doors document, each with the hand routes' code and sentence. */
const COMPUTER_HTTP_ERRORS: Readonly<Record<400 | 409 | 503, CapabilityHttpError>> = {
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

/** The surface both doors share but for method and path. */
const READ_SURFACE = {
  audience: 'person',
  callerBar: 'account-owner',
  accountOwnerCopy: OWNER_ONLY_COMPUTER,
  precheck: 'computers',
  requestFacts: ['clientId'],
} as const;

/**
 * Run one computer read and answer as the hand route did: the answer checked against its schema,
 * a computer refusal in its own words, and anything else as unavailable.
 */
async function read<T>(
  schema: z.ZodType<T>,
  action: (port: ComputerReadPort) => Promise<unknown>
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

/** A computer refusal, answered over HTTP with its declared sentence. */
function refuse(code: ComputerErrorCode): never {
  throw new CapabilityToolError({
    code: computerToolCode(code),
    error: COMPUTER_PROBLEMS[code].detail,
  });
}

/**
 * The window's control-lease owner: the signed-in account and the window, as the hand route
 * named it.
 */
function leaseOwner(userId: string | undefined, clientId: string): string {
  return JSON.stringify([userId ?? 'local-owner', clientId]);
}

const getStatus = defineCapability({
  id: 'computers.get_status',
  title: 'Read the agent computer’s state',
  description:
    'Reads the local agent computer’s state: whether this computer can run one, its phase, ' +
    'generation, whether it is ready, and its last error. Only the owner of this DorkOS, from ' +
    'the DorkOS app (`X-Client-Id`).',
  tier: 'observe',
  area: null,
  areaNote: 'the owner’s own agent computer; agents never read it here',
  input: z.object({}),
  output: ComputerStatusSchema,
  surfaces: { http: { method: 'get', path: '/api/computers', ...READ_SURFACE } },
  httpErrors: COMPUTER_HTTP_ERRORS,
  invoke: () => read(ComputerStatusSchema, (port) => port.status()),
});

const getFrame = defineCapability({
  id: 'computers.get_frame',
  title: 'Read the agent computer’s screen',
  description:
    'Reads the agent computer’s desktop as a PNG frame, with whether this app window holds ' +
    'control, and renews that window’s control while it does. Only the owner of this DorkOS, ' +
    'from the DorkOS app (`X-Client-Id`).',
  tier: 'observe',
  area: null,
  areaNote: 'the owner’s own agent computer; agents never read it here',
  input: z.object({}),
  output: ComputerFrameSchema,
  surfaces: { http: { method: 'get', path: '/api/computers/frame', ...READ_SURFACE } },
  httpErrors: COMPUTER_HTTP_ERRORS,
  invoke: (_deps, _input, context) => {
    const clientId = context.request?.clientId;
    if (clientId === undefined) {
      throw new CapabilityToolError({ code: WINDOW_MISSING, error: CLIENT_ID_REQUIRED });
    }
    const owner = leaseOwner(context.userId, clientId);
    return read(ComputerFrameSchema, (port) => port.frame(owner));
  },
});

/** The agent computer's reads, on every server; the `computers` precheck hides them where none is mounted. */
export const computerDoorDomain: CapabilityDomain = {
  name: 'computers',
  capabilities: [getStatus, getFrame],
};

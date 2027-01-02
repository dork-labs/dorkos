/**
 * What the remote access and own tunnel capabilities refuse with (DOR-4978): each tool code with
 * the problem code and the sentence its hand route answered. The managed remote coordinator's
 * refusals are fixed server sentences (`../managed-remote-refusals.ts`, the coordinator), so each
 * one keeps its own tool code here and every caller reads the sentence it read before.
 *
 * @module services/core/remote/doors/front-door-refusals
 */
import { z } from 'zod';
import type { ProblemCode } from '@dorkos/shared/problem';

import { CapabilityToolError } from '../../capabilities/capability-definition.js';
import {
  MANAGED_REMOTE_ALREADY_SET_UP,
  MANAGED_REMOTE_NOT_SET_UP,
  MANAGED_REMOTE_SETUP_FAILED,
  MANAGED_REMOTE_UNAVAILABLE,
  type CoordinatorRefusal,
  type ManagedRemoteRefusalCode,
} from '../managed-remote-refusals.js';

/** What a tunnel already on answers beside its sentence, and nothing else. */
const RunningTunnelSchema = z.object({ url: z.string().nullable() });

/** One refusal: its problem code, its sentence and, for one, the member sent beside it. */
interface FrontDoorRefusal {
  readonly code: ProblemCode;
  readonly detail: string;
  readonly carries?: readonly string[];
  readonly extensions?: (payload: unknown) => Readonly<Record<string, unknown>> | undefined;
}

/** Every refusal here: a tool code, its problem code and its one sentence. */
export const FRONT_DOOR_TOOL_REFUSALS = {
  TUNNEL_CLOSE_FAILED: {
    code: 'internal_error',
    detail: 'Couldn’t close your link. DorkOS can’t tell if it’s still on.',
  },
  // Turning your own tunnel on (`tunnel-open-capability.ts`), its address sent with the first so
  // the app converges on a tunnel that is up. `carries` keeps the address out of the log.
  TUNNEL_RUNNING: {
    code: 'tunnel_running',
    detail: 'Remote access is already on.',
    carries: ['url'],
    extensions: (payload: unknown) => RunningTunnelSchema.safeParse(payload).data,
  },
  TUNNEL_TOKEN_MISSING: { code: 'tunnel_token_missing', detail: 'Add an ngrok auth token first.' },
  TUNNEL_SETTINGS_CHANGED: {
    code: 'precondition_failed',
    detail: 'Tunnel settings changed. Try again.',
  },
  TUNNEL_PORT_UNREACHABLE: {
    code: 'tunnel_port_mismatch',
    detail: 'Remote access can’t reach that port. Unset TUNNEL_PORT, or fix it.',
  },
  TUNNEL_START_FAILED: {
    code: 'internal_error',
    detail: 'Couldn’t open your link. Try again.',
  },
  // The sign-in checks read, when the owner went away since the bar (`owner-factors.list`).
  SIGN_IN_CHECKS_OWNER_ONLY: {
    code: 'owner_only',
    detail: 'Open DorkOS to change sign-in checks.',
  },
  // A managed change with no real login: the code the client routes into owner setup, in the
  // exposure guard's own sentence (`EXPOSURE_REQUIRES_LOGIN_MESSAGE`; a test pins the two equal).
  REMOTE_ACCESS_NEEDS_LOGIN: {
    code: 'auth_required_for_exposure',
    detail: 'Set a computer password before other devices can reach this computer.',
  },
  REMOTE_ACCESS_UNAVAILABLE: {
    code: 'remote_access_unavailable',
    detail: 'DorkOS remote access is not available on this computer right now.',
  },
  REMOTE_ACCESS_SETUP_CANCELLED: {
    code: 'remote_access_unavailable',
    detail: 'Setup was cancelled before Cloud answered.',
  },
  REMOTE_ACCESS_NOT_ENTITLED: {
    code: 'remote_access_unavailable',
    detail: 'This account cannot use DorkOS remote access.',
  },
  REMOTE_ACCESS_ALREADY_SET_UP: {
    code: 'remote_access_already_set_up',
    detail: 'Remote access is already set up. Turn it off first to set it up again.',
  },
  REMOTE_ACCESS_ALREADY_IN_CLOUD: {
    code: 'remote_access_already_set_up',
    detail: 'DorkOS Cloud already has this computer. Withdraw it, then set it up again.',
  },
  REMOTE_ACCESS_NOT_SET_UP: {
    code: 'remote_access_not_set_up',
    detail: 'Set up remote access first.',
  },
  REMOTE_ACCESS_SETUP_FAILED: {
    code: 'upstream_unavailable',
    detail: 'DorkOS Cloud could not start setup. Try again.',
  },
} as const satisfies Record<string, FrontDoorRefusal>;

/** One of the tool codes in {@link FRONT_DOOR_TOOL_REFUSALS}. */
export type FrontDoorRefusalCode = keyof typeof FRONT_DOOR_TOOL_REFUSALS;

/**
 * Refuse with one of the fixed refusals above.
 *
 * @param code - The tool code.
 * @param members - What its entry sends beside the sentence, for one that sends any.
 * @throws Always: the `CapabilityToolError` the mount answers with its problem.
 */
export function refuseFrontDoor(
  code: FrontDoorRefusalCode,
  members?: Readonly<Record<string, unknown>>
): never {
  throw new CapabilityToolError({
    ...members,
    code,
    error: FRONT_DOOR_TOOL_REFUSALS[code].detail,
  });
}

/** The problem code for each way the coordinator refuses, as the hand routes mapped it. */
const COORDINATOR_PROBLEM: Record<ManagedRemoteRefusalCode, ProblemCode> = {
  [MANAGED_REMOTE_UNAVAILABLE]: 'remote_access_unavailable',
  [MANAGED_REMOTE_ALREADY_SET_UP]: 'remote_access_already_set_up',
  [MANAGED_REMOTE_NOT_SET_UP]: 'remote_access_not_set_up',
  [MANAGED_REMOTE_SETUP_FAILED]: 'upstream_unavailable',
};

/**
 * Refuse as the coordinator refused: the entry with its problem code and its very sentence, or,
 * for a sentence this table does not know yet, the first entry with its problem code.
 *
 * @param refused - The coordinator's refusal.
 * @throws Always.
 */
export function refuseAsCoordinator(refused: Pick<CoordinatorRefusal, 'code' | 'error'>): never {
  const problemCode = COORDINATOR_PROBLEM[refused.code];
  const entries = Object.entries(FRONT_DOOR_TOOL_REFUSALS) as [
    FrontDoorRefusalCode,
    { code: ProblemCode; detail: string },
  ][];
  const same = entries.filter(([, entry]) => entry.code === problemCode);
  const match = same.find(([, entry]) => entry.detail === refused.error) ?? same[0]!;
  refuseFrontDoor(match[0]);
}

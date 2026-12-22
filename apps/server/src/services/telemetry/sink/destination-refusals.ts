/**
 * How the `telemetry.*` destination doors refuse (DOR-5000): each a tool code,
 * and the problem code and fixed sentence the HTTP doors answer with
 * (`routes/capability-refusals.ts`). No sentence carries an address, a key or
 * anything from the request.
 *
 * @module services/telemetry/sink/destination-refusals
 */
import type { ProblemCode } from '@dorkos/shared/problem';
import { TELEMETRY_DESTINATIONS_MAX } from '@dorkos/shared/telemetry-destinations';

import { CapabilityToolError } from '../../core/capabilities/capability-definition.js';
import { DestinationStoreError, type DestinationStoreErrorCode } from './destination-store.js';

/** The sentences, each a fixed string. */
export const DESTINATION_SENTENCES = {
  notFound: 'No destination has that id.',
  notTheOwner: 'Only the owner can change where usage data goes, in the app.',
  elsewhere: 'Change where usage data goes on the computer DorkOS runs on.',
  personOnly: 'Only a person can see or change where usage data goes, in the app.',
  full: `You can add up to ${TELEMETRY_DESTINATIONS_MAX} destinations. Remove one first.`,
  badAddress:
    'Use an http or https address with no login, query or fragment. Cloud metadata addresses aren’t allowed.',
  wrongFormat: 'That setting belongs to another kind of destination.',
  envLocked: 'DORKOS_TELEMETRY_SINK on this computer decides this.',
  off: 'Telemetry is turned off on this computer, so nothing is sent.',
  otlpOff: 'OTEL_SDK_DISABLED turns off OTLP destinations on this computer.',
  rateLimited: 'Wait a few seconds before testing again.',
  changed: 'This destination changed while you were confirming. Look again, then retry.',
  settingChanged: 'This setting changed while you were confirming. Look again, then retry.',
} as const;

/** One refusal: its problem code, an HTTP status when not the code's own, and its sentences. */
export interface DestinationToolRefusal {
  readonly code: ProblemCode;
  readonly status?: number;
  readonly detail: string;
  readonly alsoSays?: readonly string[];
}

/** The destination doors' entries in the refusal table, keyed by tool code. */
export const TELEMETRY_DESTINATION_TOOL_REFUSALS: Readonly<Record<string, DestinationToolRefusal>> =
  {
    TELEMETRY_DESTINATION_NOT_FOUND: { code: 'not_found', detail: DESTINATION_SENTENCES.notFound },
    TELEMETRY_DESTINATION_FRONT_DOOR: {
      code: 'operator_only',
      detail: DESTINATION_SENTENCES.notTheOwner,
      alsoSays: [DESTINATION_SENTENCES.elsewhere],
    },
    TELEMETRY_DESTINATION_PERSON_ONLY: {
      code: 'person_only',
      detail: DESTINATION_SENTENCES.personOnly,
    },
    TELEMETRY_DESTINATION_REFUSED: {
      code: 'invalid_request',
      status: 422,
      detail: DESTINATION_SENTENCES.badAddress,
      alsoSays: [DESTINATION_SENTENCES.full, DESTINATION_SENTENCES.wrongFormat],
    },
    TELEMETRY_DESTINATION_ENV_LOCKED: { code: 'conflict', detail: DESTINATION_SENTENCES.envLocked },
    TELEMETRY_DESTINATION_OFF: {
      code: 'conflict',
      detail: DESTINATION_SENTENCES.off,
      alsoSays: [DESTINATION_SENTENCES.otlpOff],
    },
    TELEMETRY_DESTINATION_RATE_LIMITED: {
      code: 'rate_limited',
      detail: DESTINATION_SENTENCES.rateLimited,
    },
    TELEMETRY_DESTINATION_CHANGED: {
      code: 'precondition_failed',
      detail: DESTINATION_SENTENCES.changed,
      alsoSays: [DESTINATION_SENTENCES.settingChanged],
    },
  };

/** A refusal with its tool code and sentence. */
export function destinationRefusal(
  code: keyof typeof TELEMETRY_DESTINATION_TOOL_REFUSALS,
  sentence: string
): CapabilityToolError {
  return new CapabilityToolError({ code, error: sentence });
}

/** Each store refusal's tool code and sentence. */
const STORE_REFUSAL: Record<DestinationStoreErrorCode, readonly [string, string]> = {
  not_found: ['TELEMETRY_DESTINATION_NOT_FOUND', DESTINATION_SENTENCES.notFound],
  full: ['TELEMETRY_DESTINATION_REFUSED', DESTINATION_SENTENCES.full],
  bad_address: ['TELEMETRY_DESTINATION_REFUSED', DESTINATION_SENTENCES.badAddress],
  wrong_format: ['TELEMETRY_DESTINATION_REFUSED', DESTINATION_SENTENCES.wrongFormat],
  env_locked: ['TELEMETRY_DESTINATION_ENV_LOCKED', DESTINATION_SENTENCES.envLocked],
};

/**
 * A store refusal as a tool refusal; anything else is thrown again.
 *
 * @param err - What the store threw.
 */
export function storeRefusal(err: unknown): never {
  if (!(err instanceof DestinationStoreError)) throw err;
  const [toolCode, sentence] = STORE_REFUSAL[err.code];
  throw new CapabilityToolError({ code: toolCode, error: sentence });
}

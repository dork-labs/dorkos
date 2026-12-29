/**
 * How a mini app's `api.forward` and `api.rooms` refusals go out on the wire (DOR-4979).
 *
 * The SDK throws its own small vocabulary (`ForwardErrorCode`, `RoomAccessErrorCode` in
 * `@dorkos/extension-api`). Each word maps to one code on the problem code list, so the app's host
 * code can throw the SDK word back (`features/extensions/model/sdk-refusal-code.ts` in the client).
 *
 * A refusal the forward or room service throws is answered with a fixed sentence for its word. Its
 * own message never reaches a body, even one written for people: it is logged instead.
 *
 * @module services/extensions/http-capabilities/extension-sdk-refusals
 */
import type { ProblemCode } from '@dorkos/shared/problem';

import type { CapabilityToolError } from '../../core/capabilities/capability-definition.js';
import { logger } from '../../../lib/logger.js';

/** Every word `api.forward` and `api.rooms` refuse with. */
export type SdkRefusalCode =
  | 'no_agent'
  | 'room_not_allowed'
  | 'not_found'
  | 'person_required'
  | 'extension_off'
  | 'invalid_input'
  | 'unavailable';

/** The problem code each SDK word goes out as: one code per word, read back one to one. */
export const SDK_PROBLEM_CODE: Readonly<Record<SdkRefusalCode, ProblemCode>> = {
  no_agent: 'no_agent',
  extension_off: 'not_running',
  room_not_allowed: 'room_not_allowed',
  not_found: 'not_found',
  person_required: 'person_only',
  invalid_input: 'invalid_request',
  unavailable: 'temporarily_unavailable',
};

/** What a service refusal is answered with, to spread into a capability's `ownRefusals`. */
export const SDK_REFUSALS = {
  SDK_NO_AGENT: {
    status: 409,
    code: 'no_agent',
    detail: 'Pick an agent for this mini app first.',
    when: 'the person has not allowed that agent, or any',
  },
  SDK_ROOM_NOT_ALLOWED: {
    status: 403,
    code: 'room_not_allowed',
    detail: 'This mini app may not use that room. Pick it in Settings.',
    when: 'the room is not picked for the mini app, or it may not post there',
  },
  SDK_NOT_FOUND: {
    status: 404,
    code: 'not_found',
    detail: 'That isn’t here any more.',
    when: 'what was asked for is not here, or the person cannot read it',
  },
  SDK_PERSON_REQUIRED: {
    status: 403,
    code: 'person_only',
    detail: 'Only the person can do this, in their own DorkOS window.',
    when: 'not the person in their own window',
  },
  SDK_EXTENSION_OFF: {
    status: 409,
    code: 'not_running',
    detail: 'Turn on this mini app in Settings first.',
    when: 'the mini app is turned off',
  },
  SDK_INVALID_INPUT: {
    status: 400,
    code: 'invalid_request',
    detail: 'Check what was sent, then try again.',
    when: 'what was sent broke a rule',
  },
  SDK_UNAVAILABLE: {
    status: 503,
    code: 'temporarily_unavailable',
    detail: 'DorkOS couldn’t do that. Try again.',
    when: 'rooms or agents are not running yet; try again',
  },
} as const;

/** The key of the fixed refusal for each SDK word. */
const KEY: Readonly<Record<SdkRefusalCode, keyof typeof SDK_REFUSALS>> = {
  no_agent: 'SDK_NO_AGENT',
  room_not_allowed: 'SDK_ROOM_NOT_ALLOWED',
  not_found: 'SDK_NOT_FOUND',
  person_required: 'SDK_PERSON_REQUIRED',
  extension_off: 'SDK_EXTENSION_OFF',
  invalid_input: 'SDK_INVALID_INPUT',
  unavailable: 'SDK_UNAVAILABLE',
};

/**
 * The fixed sentence for one SDK word.
 *
 * @param code - The word.
 */
export function sdkDetail(code: SdkRefusalCode): string {
  return SDK_REFUSALS[KEY[code]].detail;
}

/** Put a service refusal's own message in the server log, the only place it goes. */
export function logSdkRefusal(error: { readonly code: string; readonly message: string }): void {
  logger.info('[Extensions] A mini app call was refused', { code: error.code, why: error.message });
}

/**
 * The capability refusal for one the forward or room service threw: logged, then its fixed
 * sentence.
 *
 * @param error - The thrown refusal: its SDK word and its message.
 * @param refuse - The capability's own refusals, which spread {@link SDK_REFUSALS}.
 */
export function sdkRefused(
  error: { readonly code: SdkRefusalCode; readonly message: string },
  refuse: (key: keyof typeof SDK_REFUSALS) => CapabilityToolError
): CapabilityToolError {
  logSdkRefusal(error);
  return refuse(KEY[error.code]);
}

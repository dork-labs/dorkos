/**
 * How the live room stream answers a refusal the room service threw, in the words the mounted
 * `api.rooms` calls use (`services/extensions/http-capabilities/extension-sdk-refusals.ts`).
 *
 * @module routes/extensions-sdk-refusal
 */
import { problem } from '@dorkos/http-kit';
import type { Context } from 'hono';

import {
  logSdkRefusal,
  SDK_PROBLEM_CODE,
  sdkDetail,
  type SdkRefusalCode,
} from '../services/extensions/http-capabilities/extension-sdk-refusals.js';

/**
 * Answer a refusal the room service threw: its code, a fixed sentence for that code, and its own
 * message in the server log only.
 *
 * @param c - The Hono context.
 * @param err - The thrown refusal: its SDK word and its message.
 * @returns The response.
 */
export function sdkErrorRefusal(
  c: Context,
  err: { readonly code: SdkRefusalCode; readonly message: string }
): Response {
  logSdkRefusal(err);
  return problem(c, SDK_PROBLEM_CODE[err.code], { detail: sdkDetail(err.code) });
}

/**
 * The room routes' own caller on the capability mount (`http.roomCaller`,
 * DOR-4978): the HTTP dispatcher runs the resolver the hand room routes run
 * ({@link resolveCallerViewer}) on the real request, at the declared method's
 * read or write, and hands the answer to the handler as `context.roomCaller`.
 *
 * Its own module, beside `room-caller.ts`, so the dispatcher reaches the
 * resolver only for a capability that declares it. A refusal, and anything
 * the handler throws that the mount does not answer itself, is answered by
 * `roomErrorResponse` (`room-route.ts`), the hand routes' own answer.
 *
 * @module routes/room-caller-pass
 */
import type { z } from 'zod';
import type { HttpSurface } from '@dorkos/shared/capabilities';
import type { RequestFacts } from '../http/request-facts.js';
import type { RoomViewer } from '../services/core/member-checks/member-gate.js';
import {
  mintRoomCallerPass,
  type RoomCallerPass,
} from '../services/core/capabilities/context/room-caller.js';
import { callerAccessOf } from './caller-access.js';
import { resolveCallerViewer } from './room-caller.js';

/**
 * The resolver's answer for one call: the pass and its viewer, or what it threw, or, for
 * `roomCaller: 'after-input'`, the input's own failure, found before the caller was asked.
 */
export type RoomCallerAnswer =
  | { readonly pass: RoomCallerPass; readonly viewer: () => RoomViewer }
  | { readonly refusal: unknown }
  | { readonly invalid: z.ZodError };

/**
 * Resolve the room routes' caller for a capability that declares
 * `http.roomCaller`, or `undefined` for one that does not.
 *
 * Run once per call, before the handler, as a hand room route resolves its
 * caller before it touches the room. The access is the declared method's, so
 * `/invoke` (always a POST) reads where the REST path reads. With
 * `'after-input'` the input is checked first, as a hand room route that parsed
 * its query before it asked who was calling did. A surface that names its hand route's own door
 * (`roomCallerDoor`) is resolved under that name, so the directory's closed lists answer it as
 * they answered that route.
 *
 * @param http - The capability's HTTP surface, if any.
 * @param facts - The request's facts: the confirming request's when a held call commits.
 * @param input - The call's input and the capability's schema, for `'after-input'`.
 */
export function roomCallerFor(
  http: HttpSurface | undefined,
  facts: RequestFacts,
  input?: { readonly value: unknown; readonly schema: z.ZodType }
): RoomCallerAnswer | undefined {
  if (http?.roomCaller === undefined) return undefined;
  if (http.roomCaller === 'after-input' && input) {
    const checked = input.schema.safeParse(input.value);
    if (!checked.success) return { invalid: checked.error };
  }
  try {
    const { author, viewer } = resolveCallerViewer(
      facts,
      callerAccessOf(http.method),
      http.roomCallerDoor ?? 'room-route'
    );
    return { pass: mintRoomCallerPass(author, viewer), viewer };
  } catch (refusal) {
    return { refusal };
  }
}

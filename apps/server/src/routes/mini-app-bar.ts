/**
 * The `mini-app` caller bar (`http.callerBar: 'mini-app'`, DOR-4978): who may write through a mini
 * app's own doors. Each door is the check its hand routes ran, on the real inbound request and the
 * mini app its path names, in the same order and words, before the body is read.
 *
 * At the first two doors an id no mini app could have is refused first, as those routes refused
 * it. The doors a page calls for the person keep their own order (`mini-app-caller-doors.ts`).
 *
 * @module routes/mini-app-bar
 */
import { problemBody } from '@dorkos/http-kit';
import type { HttpSurface, MiniAppCallerDoor, MiniAppDoor } from '@dorkos/shared/capabilities';
import type { Problem } from '@dorkos/shared/problem';

import { corsAllowsOrigin } from '../http/cors-policy.js';
import type { RequestFacts } from '../http/request-facts.js';
import { clearsTheAgentBar } from '../lib/caller-authority.js';
import { miniAppPassed } from '../services/core/capabilities/context/mini-app-pass.js';
import { SAFE_EXT_ID } from '../services/extensions/http-capabilities/extension-door-words.js';
import type { CallerBarCheck } from './capability-person-bars.js';
import { isNotAWindow } from './extension-caller-token.js';
import { assessExtensionWrite, EXTENSION_ID_HEADER } from './extension-write-binding.js';
import { miniAppCallerCheck, type FindMiniApp } from './mini-app-caller-doors.js';

/** The doors that ask only about the request and the id. */
type WriteDoor = Exclude<MiniAppDoor, MiniAppCallerDoor>;

/** What each door says about an id no mini app could have. */
const BAD_ID: Readonly<Record<WriteDoor, string>> = {
  'own-write': 'Use an extension id in lowercase, like my-extension.',
  window: 'Use a valid extension ID.',
};

/** A person's own DorkOS window, asking for the mini app it shows. */
function assessWindow(facts: RequestFacts, id: string): Problem | undefined {
  // A window's own fetch always names its page; a page elsewhere, or an opaque (`null`) one, never
  // passes on the person's cookie.
  const { origin } = facts.headers;
  if (origin === undefined || origin === 'null' || !corsAllowsOrigin(facts)) {
    return problemBody('origin_not_allowed', { detail: 'Only a DorkOS window can ask for this.' });
  }
  if (isNotAWindow(facts) || !clearsTheAgentBar(facts)) {
    return problemBody('person_only', {
      detail: 'Only a person’s DorkOS window can ask for this.',
    });
  }
  const stamp = facts.headers[EXTENSION_ID_HEADER];
  if (stamp !== undefined && stamp !== id) {
    return problemBody('forbidden', { detail: 'An app can only ask for its own videos.' });
  }
  return undefined;
}

/** Each door's check. */
const DOORS: Readonly<Record<WriteDoor, (facts: RequestFacts, id: string) => Problem | undefined>> =
  {
    'own-write': (facts, id) => assessExtensionWrite(facts, id),
    window: assessWindow,
  };

/** Whether a door is one of the first two. */
function isWriteDoor(door: MiniAppDoor): door is WriteDoor {
  return Object.hasOwn(DOORS, door);
}

/** One field of a call's raw input, when it is text. */
function textOf(input: unknown, field: string): string {
  const value =
    typeof input === 'object' && input !== null
      ? (input as Record<string, unknown>)[field]
      : undefined;
  return typeof value === 'string' ? value : '';
}

/** A door a page calls for the person: its check, and the caller it found on the pass. */
function callerDoorCheck(
  door: MiniAppCallerDoor,
  http: HttpSurface,
  input: unknown,
  find: FindMiniApp
): CallerBarCheck {
  const id = textOf(input, 'id');
  const body =
    http.bodyField !== undefined && typeof input === 'object' && input !== null
      ? (input as Record<string, unknown>)[http.bodyField]
      : undefined;
  const call = { id, roomId: textOf(input, 'roomId'), entryId: textOf(input, 'entryId'), body };
  const check = miniAppCallerCheck(door, call, find);
  return (facts) => {
    const outcome = check(facts);
    if (!outcome.ok) return outcome;
    return {
      ok: true,
      tag: `mini-app-bar:${door}`,
      passes: { miniAppPass: miniAppPassed(door, id, outcome.caller) },
    };
  };
}

/**
 * The bar for one call: its door's check, for the mini app the call names.
 *
 * @param http - The capability's HTTP surface; compose requires the door.
 * @param input - The call's raw input, whose `id` the path filled.
 * @param find - Finds an installed mini app. Absent, none is installed.
 */
export function miniAppCheck(
  http: HttpSurface,
  input: unknown,
  find: FindMiniApp = () => undefined
): CallerBarCheck {
  const door = http.miniAppDoor!;
  if (!isWriteDoor(door)) return callerDoorCheck(door, http, input, find);
  const id = typeof input === 'object' && input !== null ? (input as { id?: unknown }).id : null;
  return (facts) => {
    if (typeof id !== 'string' || !SAFE_EXT_ID.test(id)) {
      return { ok: false, problem: problemBody('invalid_request', { detail: BAD_ID[door] }) };
    }
    const refused = DOORS[door](facts, id);
    if (refused) return { ok: false, problem: refused };
    // An agent and a person both pass a write, so the tag keeps them apart for a held call.
    const caller = facts.agentIdentity === undefined ? 'no-agent' : 'agent';
    return {
      ok: true,
      tag: `mini-app-bar:${door}:${caller}`,
      passes: { miniAppPass: miniAppPassed(door, id) },
    };
  };
}

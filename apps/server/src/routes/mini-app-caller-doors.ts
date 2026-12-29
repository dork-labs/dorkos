/**
 * The `mini-app` bar's doors for `api.forward` and `api.rooms` (DOR-4978): each runs the checks its
 * hand route ran, on the real inbound request, in the same order and words, and records the same
 * refused tries. What it worked out (the mini app's name, the person, their window) goes on with
 * the pass, so a handler never works it out again.
 *
 * | Door                  | Order                                                                  |
 * | --------------------- | ---------------------------------------------------------------------- |
 * | `forward-send`        | forward bar, mini app, owner, body; every refusal recorded             |
 * | `forward-allow`       | forward bar, mini app, owner (each recorded), then an empty body       |
 * | `forward-drop`        | forward bar, mini app, owner; every refusal recorded                   |
 * | `forward-read`        | read bar, mini app, owner                                              |
 * | `forward-agents-read` | id, read bar, installed                                                |
 * | `forward-agents`      | id, person bar, forward bar, installed, asks to forward, body          |
 * | `room-read`           | id, no agent, mini app, person                                         |
 * | `room-reply`          | room write bar, then as `room-read`, then body; every refusal recorded |
 * | `room-cursor`         | as `room-read`, then the room write bar                                |
 *
 * **On a confirm** ("Confirm it's you", for the two doors that can hold) the request comes from the
 * app's own password sheet, which names no window. As the hand routes' commits did, it runs the
 * person bar, and answers for the window that asked.
 *
 * @module routes/mini-app-caller-doors
 */
import { problemBody } from '@dorkos/http-kit';
import type { ExtensionStatus } from '@dorkos/extension-api';
import type { MiniAppCallerDoor } from '@dorkos/shared/capabilities';
import { declaresBridgeCapability } from '@dorkos/shared/extension-approval-schemas';
import type { Problem } from '@dorkos/shared/problem';
import type { z } from 'zod';

import type { RequestFacts } from '../http/request-facts.js';
import { presentsAgentIdentity } from '../lib/http/agent-identity-header.js';
import { assessPerson, type PersonBarCopy } from '../lib/http/person-bar.js';
import type { MiniAppCaller } from '../services/core/capabilities/context/mini-app-pass.js';
import {
  BAD_BODY,
  EmptyBodySchema,
  ForwardAgentsBodySchema,
  ForwardBodySchema,
  ReplyBodySchema,
} from '../services/extensions/http-capabilities/extension-call-bodies.js';
import { SAFE_EXT_ID } from '../services/extensions/http-capabilities/extension-door-words.js';
import {
  SDK_PROBLEM_CODE,
  type SdkRefusalCode,
} from '../services/extensions/http-capabilities/extension-sdk-refusals.js';
import { auditForward, auditReply } from './mini-app-call-audit.js';
import {
  FORWARD_REFUSAL_MESSAGE,
  refuseForward,
  refuseForwardRead,
} from './extensions-forward-bar.js';
import { ROOM_WRITE_REFUSAL_MESSAGE, refuseRoomWrite } from './extensions-rooms-bar.js';
import { resolveCallerViewer } from './room-caller.js';
import { isOwnerCaller } from './room-error-response.js';
import { personTurnBound } from './room-post-bound.js';

/** One installed mini app, as these doors read it. */
interface InstalledMiniApp {
  readonly status: ExtensionStatus;
  readonly manifest: {
    readonly name: string;
    readonly capabilities?: { rooms?: boolean; forward?: boolean };
  };
}

/** Finds an installed mini app by id, read on each call. */
export type FindMiniApp = (id: string) => InstalledMiniApp | undefined;

/** What a door decided: who is calling, or the refusal. */
export type MiniAppCallerOutcome =
  | { readonly ok: true; readonly caller: MiniAppCaller }
  | { readonly ok: false; readonly problem: Problem };

/** One call as a door sees it: the path's ids and the raw body, before any schema. */
export interface MiniAppCall {
  readonly id: string;
  readonly roomId: string;
  readonly entryId: string;
  readonly body: unknown;
}

/** The statuses of a mini app that is turned on. */
const TURNED_ON: ReadonlySet<ExtensionStatus> = new Set(['enabled', 'compiled', 'active']);

const INVALID_ID = 'Use a valid mini app ID.';
const ONLY_THE_PERSON = 'Only the person can use a mini app’s rooms.';

/** What the person bar says when it refuses a change of agent. */
const FORWARD_AGENTS_BAR: PersonBarCopy = {
  code: 'person_only',
  subject: 'which agents a mini app forwards to',
  agent: 'Nothing changed. Only a person can choose the agents a mini app forwards to.',
};

/** What a mini app that never asked for a bridge is told, by the bridge. */
const NOT_ASKED = {
  forward: {
    code: 'invalid_input',
    detail: 'This mini app doesn’t ask to forward. Add "capabilities": { "forward": true }.',
  },
  rooms: {
    code: 'room_not_allowed',
    detail: 'This mini app doesn’t ask for rooms. Add "capabilities": { "rooms": true }.',
  },
} as const;

/** A refusal in the SDK's words, with the door's own sentence. */
function refused(code: SdkRefusalCode, detail: string): { ok: false; problem: Problem } {
  return { ok: false, problem: problemBody(SDK_PROBLEM_CODE[code], { detail }) };
}

/** A mini app by its path id: a real id, then installed. */
function installed(find: FindMiniApp, id: string) {
  if (!SAFE_EXT_ID.test(id)) return refused('invalid_input', INVALID_ID);
  const app = find(id);
  return app ? { ok: true as const, app } : refused('not_found', `No mini app named ${id}.`);
}

/** {@link installed}, turned on, and asking for the bridge. */
function turnedOnFor(find: FindMiniApp, id: string, bridge: keyof typeof NOT_ASKED) {
  const found = installed(find, id);
  if (!found.ok) return found;
  const { status, manifest } = found.app;
  if (!TURNED_ON.has(status)) {
    return refused('extension_off', `Turn on ${manifest.name} in Settings → Extensions first.`);
  }
  // The same rule as the bridge gate and the approval card (`BRIDGE_WRITES`).
  if (!declaresBridgeCapability(manifest, bridge)) {
    return refused(NOT_ASKED[bridge].code, NOT_ASKED[bridge].detail);
  }
  return found;
}

/**
 * Whether a mini app is still installed, turned on and asking for a bridge.
 *
 * @param app - The mini app as it is now.
 * @param bridge - The bridge.
 */
export function usesBridge(
  app: InstalledMiniApp | undefined,
  bridge: keyof typeof NOT_ASKED
): boolean {
  return (
    app !== undefined && TURNED_ON.has(app.status) && declaresBridgeCapability(app.manifest, bridge)
  );
}

/** The window the request came from, or empty. */
function windowOf(facts: RequestFacts): string {
  const id = facts.headers['x-client-id'];
  return typeof id === 'string' ? id : '';
}

/** The install's owner behind a request, or `undefined`. */
function ownerOf(facts: RequestFacts) {
  try {
    const resolved = resolveCallerViewer(facts, 'write', 'extension-forward');
    const { author } = resolved;
    return author.kind === 'human' && isOwnerCaller(author) ? resolved : undefined;
  } catch {
    return undefined;
  }
}

/** Whether a raw body passes; a call with none reads as `{}`, as the hand routes read it. */
function bodyPasses(schema: z.ZodType, body: unknown): boolean {
  return schema.safeParse(body === undefined ? {} : body).success;
}

/** The mini app and the owner behind a forward call, once its bar passed. */
function forwardCaller(
  facts: RequestFacts,
  id: string,
  find: FindMiniApp,
  clientId: string,
  onRefused?: (why: string) => void
): MiniAppCallerOutcome {
  const found = turnedOnFor(find, id, 'forward');
  if (!found.ok) {
    onRefused?.('app');
    return found;
  }
  const owner = ownerOf(facts);
  if (!owner) {
    onRefused?.('not-the-owner');
    return refused('person_required', FORWARD_REFUSAL_MESSAGE['not-the-owner']);
  }
  const { author, viewer } = owner;
  return { ok: true, caller: { appName: found.app.manifest.name, author, viewer, clientId } };
}

/** `forward-send`, `forward-allow` and `forward-drop`. */
function forwardWrite(
  door: 'forward-send' | 'forward-allow' | 'forward-drop',
  facts: RequestFacts,
  { id, body }: MiniAppCall,
  find: FindMiniApp
): MiniAppCallerOutcome {
  const record = (why: string) => {
    const app = SAFE_EXT_ID.test(id) ? find(id) : undefined;
    if (app) auditForward({ id, name: app.manifest.name }, 'refused', why);
  };
  // The bar runs first, so a refused try is recorded whoever made it.
  const why = refuseForward(facts, facts.headers['content-type']);
  if (why) {
    record(why);
    return refused('person_required', FORWARD_REFUSAL_MESSAGE[why]);
  }
  const caller = forwardCaller(facts, id, find, windowOf(facts), record);
  if (!caller.ok) return caller;
  if (door === 'forward-send' && !bodyPasses(ForwardBodySchema, body)) {
    record('invalid_input');
    return refused('invalid_input', BAD_BODY.forward);
  }
  if (door === 'forward-allow' && !bodyPasses(EmptyBodySchema, body)) {
    return refused('invalid_input', BAD_BODY.allow);
  }
  // Not only the network's hold: a comment that doesn't prove the owner is held too.
  const turnHeld = personTurnBound(facts, true) !== undefined;
  return { ok: true, caller: { ...caller.caller, turnHeld } };
}

/** `forward-read`: an agent's answers to the person, and who wrote each forward. */
function forwardRead(
  facts: RequestFacts,
  { id }: MiniAppCall,
  find: FindMiniApp
): MiniAppCallerOutcome {
  const why = refuseForwardRead(facts);
  if (why) return refused('person_required', FORWARD_REFUSAL_MESSAGE[why]);
  return forwardCaller(facts, id, find, windowOf(facts));
}

/** `forward-agents-read`: kept from agents, and held to the same session as a forward. */
function forwardAgentsRead(
  facts: RequestFacts,
  { id }: MiniAppCall,
  find: FindMiniApp
): MiniAppCallerOutcome {
  if (!SAFE_EXT_ID.test(id)) return refused('invalid_input', INVALID_ID);
  const why = refuseForwardRead(facts);
  if (why) return refused('person_required', FORWARD_REFUSAL_MESSAGE[why]);
  const found = installed(find, id);
  if (!found.ok) return found;
  return { ok: true, caller: { appName: found.app.manifest.name, clientId: windowOf(facts) } };
}

/** `forward-agents`: both bars, as this list decides who receives the person's words. */
function forwardAgents(
  facts: RequestFacts,
  { id, body }: MiniAppCall,
  find: FindMiniApp
): MiniAppCallerOutcome {
  if (!SAFE_EXT_ID.test(id)) return refused('invalid_input', INVALID_ID);
  const notAPerson = assessPerson(facts, FORWARD_AGENTS_BAR);
  if (notAPerson) return { ok: false, problem: notAPerson.body };
  const why = refuseForward(facts, facts.headers['content-type']);
  if (why) return refused('person_required', FORWARD_REFUSAL_MESSAGE[why]);
  const found = installed(find, id);
  if (!found.ok) return found;
  if (!declaresBridgeCapability(found.app.manifest, 'forward')) {
    return refused(NOT_ASKED.forward.code, NOT_ASKED.forward.detail);
  }
  if (!bodyPasses(ForwardAgentsBodySchema, body)) {
    return refused('invalid_input', BAD_BODY.forwardAgents);
  }
  return { ok: true, caller: { appName: found.app.manifest.name, clientId: windowOf(facts) } };
}

/** The person and the mini app behind a room call. An agent uses the room routes, as itself. */
function roomCaller(
  facts: RequestFacts,
  { id }: MiniAppCall,
  find: FindMiniApp,
  access: 'read' | 'write'
): MiniAppCallerOutcome {
  if (!SAFE_EXT_ID.test(id)) return refused('invalid_input', INVALID_ID);
  if (presentsAgentIdentity(facts)) return refused('person_required', ONLY_THE_PERSON);
  const found = turnedOnFor(find, id, 'rooms');
  if (!found.ok) return found;
  try {
    const { author, viewer } = resolveCallerViewer(facts, access, 'extension-rooms');
    if (author.kind !== 'human') return refused('person_required', ONLY_THE_PERSON);
    const appName = found.app.manifest.name;
    return { ok: true, caller: { appName, author, viewer, clientId: windowOf(facts) } };
  } catch {
    return refused('person_required', ONLY_THE_PERSON);
  }
}

/** `room-reply`: the room write bar first, so a refused try is recorded whoever made it. */
function roomReply(
  facts: RequestFacts,
  call: MiniAppCall,
  find: FindMiniApp
): MiniAppCallerOutcome {
  const { id, roomId, entryId, body } = call;
  const record = (why: string) => {
    const app = SAFE_EXT_ID.test(id) ? find(id) : undefined;
    if (app) auditReply({ id, name: app.manifest.name }, roomId, entryId, 'refused', why);
  };
  const why = refuseRoomWrite(facts);
  if (why) {
    record(why);
    return refused('person_required', ROOM_WRITE_REFUSAL_MESSAGE[why]);
  }
  const caller = roomCaller(facts, call, find, 'write');
  if (!caller.ok) {
    record('caller');
    return caller;
  }
  if (!bodyPasses(ReplyBodySchema, body)) {
    record('invalid_input');
    return refused('invalid_input', BAD_BODY.reply);
  }
  return caller;
}

/** `room-cursor`: who and which mini app first, then the room write bar. */
function roomCursor(
  facts: RequestFacts,
  call: MiniAppCall,
  find: FindMiniApp
): MiniAppCallerOutcome {
  const caller = roomCaller(facts, call, find, 'write');
  if (!caller.ok) return caller;
  const why = refuseRoomWrite(facts);
  if (!why) return caller;
  const detail = ROOM_WRITE_REFUSAL_MESSAGE[why].replace('Nothing was posted.', 'Nothing changed.');
  return refused('person_required', detail);
}

/** Each door's checks. */
const DOORS: Readonly<
  Record<
    MiniAppCallerDoor,
    (facts: RequestFacts, call: MiniAppCall, find: FindMiniApp) => MiniAppCallerOutcome
  >
> = {
  'forward-send': (facts, call, find) => forwardWrite('forward-send', facts, call, find),
  'forward-allow': (facts, call, find) => forwardWrite('forward-allow', facts, call, find),
  'forward-drop': (facts, call, find) => forwardWrite('forward-drop', facts, call, find),
  'forward-read': forwardRead,
  'forward-agents-read': forwardAgentsRead,
  'forward-agents': forwardAgents,
  'room-read': (facts, call, find) => roomCaller(facts, call, find, 'read'),
  'room-reply': roomReply,
  'room-cursor': roomCursor,
};

/**
 * The confirming request of a held call: the person bar, then the mini app (and the owner, for the
 * Allow) read again, for the window that asked. The hold itself refuses the network.
 */
function confirming(
  door: MiniAppCallerDoor,
  facts: RequestFacts,
  { id }: MiniAppCall,
  find: FindMiniApp,
  clientId: string
): MiniAppCallerOutcome {
  const notAPerson = assessPerson(facts, FORWARD_AGENTS_BAR);
  if (notAPerson) return { ok: false, problem: notAPerson.body };
  if (door === 'forward-allow') return forwardCaller(facts, id, find, clientId);
  const found = installed(find, id);
  if (!found.ok) return found;
  return { ok: true, caller: { appName: found.app.manifest.name, clientId } };
}

/** The doors whose call can be held. */
const HOLDS: ReadonlySet<MiniAppCallerDoor> = new Set(['forward-allow', 'forward-agents']);

/**
 * One call's check. The first run is the asking request's, in full; once that passed at a door that
 * can hold, a later run is the confirming request's.
 *
 * @param door - The door the capability names.
 * @param call - The call's ids and raw body.
 * @param find - Finds an installed mini app.
 */
export function miniAppCallerCheck(
  door: MiniAppCallerDoor,
  call: MiniAppCall,
  find: FindMiniApp
): (facts: RequestFacts) => MiniAppCallerOutcome {
  let askingWindow: string | undefined;
  return (facts) => {
    if (askingWindow !== undefined && HOLDS.has(door)) {
      return confirming(door, facts, call, find, askingWindow);
    }
    const outcome = DOORS[door](facts, call, find);
    if (outcome.ok) askingWindow = outcome.caller.clientId;
    return outcome;
  };
}

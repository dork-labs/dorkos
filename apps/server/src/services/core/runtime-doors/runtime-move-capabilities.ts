/**
 * A person continues a started chat on another runtime (ADR `261130-135004`,
 * DOR-5552), as three person-only capabilities the mount serves (ADR
 * `261123-170830`): which runtimes the chat can continue on, the move itself,
 * and the links it leaves for the "Continued on" and "Continued from" lines.
 *
 * Person-only (`audience: 'person'`), with no MCP surface: the person's pick
 * is the approval, so no agent makes it. An automatic move is a separate
 * decision (spec `chat-continues-on-another-runtime` part A).
 *
 * @module services/core/runtime-doors/runtime-move-capabilities
 */
import { z } from 'zod';
import {
  ChatLinksResponseSchema,
  ContinueOnRuntimeRequestSchema,
  ContinueOnRuntimeResponseSchema,
  RuntimeMoveTargetsResponseSchema,
  type ChatLinksResponse,
  type ContinueOnRuntimeResponse,
  type RuntimeMoveTarget,
} from '@dorkos/shared/chat-links';
import {
  CapabilityToolError,
  defineCapability,
  type CapabilityDomain,
} from '../capabilities/capability-definition.js';
import type { CapabilityHandlerContext } from '../capabilities/index.js';

/**
 * What the move asks this computer (`services/session/fleet/continue-on-runtime.ts`),
 * wired at startup. A refusal throws an error carrying a string `code`.
 */
export interface RuntimeMove {
  /** Whether this caller may read the chat: the session read guard's rule, folded in. */
  mayReadChat(context: CapabilityHandlerContext, chatId: string): boolean;
  /** Every other runtime, and whether the started chat can continue there. */
  targets(chatId: string): Promise<RuntimeMoveTarget[]>;
  /** Make the new chat and its link; starts no turn. */
  move(chatId: string, runtime: string, by: string | null): Promise<ContinueOnRuntimeResponse>;
  /** The chat's "Continued from" and "Continued on" links. */
  links(chatId: string): Promise<ChatLinksResponse>;
}

let wired: RuntimeMove | undefined;

/**
 * Wire the move (startup), or clear it (tests).
 *
 * @param next - The move, or `undefined` to clear it.
 */
export function setRuntimeMove(next: RuntimeMove | undefined): void {
  wired = next;
}

const ChatId = z.string().uuid().describe('The chat, by its session id.');

/** Why the door is a person's alone. */
const AREA_NOTE = 'a person’s own pick; an agent never moves a chat to another runtime';

/**
 * Run against the wired move for one chat, answering its refusals with their
 * own code and sentence. The session read guard never runs for a path the
 * mount serves, so it is folded in here: a chat this caller may not read
 * answers as one that does not exist.
 */
async function onMove<T>(
  chatId: string,
  context: CapabilityHandlerContext | undefined,
  run: (move: RuntimeMove) => Promise<T>
): Promise<T> {
  if (!wired) {
    throw new CapabilityToolError({ code: 'NOT_READY', error: 'DorkOS is still starting.' });
  }
  if (!context || !wired.mayReadChat(context, chatId)) {
    throw new CapabilityToolError({ code: 'SESSION_NOT_FOUND', error: 'No chat with that id.' });
  }
  try {
    return await run(wired);
  } catch (err) {
    const code = (err as { code?: unknown }).code;
    if (err instanceof Error && typeof code === 'string') {
      throw new CapabilityToolError({ code, error: err.message });
    }
    throw err;
  }
}

/** Continuing a chat on another runtime, and the links it leaves. */
export const runtimeMoveDomain: CapabilityDomain = {
  name: 'sessions',
  capabilities: [
    defineCapability({
      id: 'sessions.runtime_move_targets',
      title: 'List the runtimes a chat could continue on',
      description:
        'Every other runtime on this computer, and whether this started chat can continue ' +
        'there. Unavailable when DorkOS cannot yet build a summary from this chat’s runtime ' +
        '(`history_unreadable`), or when that runtime has no permission level at or below ' +
        'this chat’s (`no_mode`).',
      tier: 'observe',
      area: null,
      areaNote: AREA_NOTE,
      input: z.object({ id: ChatId }),
      output: RuntimeMoveTargetsResponseSchema,
      surfaces: {
        http: {
          method: 'get',
          path: '/api/sessions/{sessionId}/continue-on-runtime',
          params: { sessionId: 'id' },
          audience: 'person',
        },
      },
      invoke: async (_deps, input, context) =>
        onMove(input.id, context, async (m) => ({ targets: await m.targets(input.id) })),
    }),
    defineCapability({
      id: 'sessions.continue_on_runtime',
      title: 'Continue a chat on another runtime',
      description:
        'A chat never changes runtime. This makes a new chat on the runtime named, in the same ' +
        'folder, with a summary of this chat saved for its first message (built from its ' +
        'history and the folder’s git, with no model call) and a link back. It starts no ' +
        'turn. The new chat starts at this chat’s permission level in the new runtime’s ' +
        'words, or the nearest one below, never higher. This chat still takes messages.',
      tier: 'act',
      area: null,
      areaNote: AREA_NOTE,
      input: ContinueOnRuntimeRequestSchema.extend({ id: ChatId }),
      output: ContinueOnRuntimeResponseSchema,
      surfaces: {
        http: {
          method: 'post',
          path: '/api/sessions/{sessionId}/continue-on-runtime',
          params: { sessionId: 'id' },
          success: 201,
          audience: 'person',
        },
      },
      invoke: async (_deps, input, context) =>
        onMove(input.id, context, (m) => m.move(input.id, input.runtime, context?.userId ?? null)),
    }),
    defineCapability({
      id: 'sessions.links',
      title: 'Read where a chat came from and where it went',
      description:
        'The chat this one continues (`continuedFrom`, with `gone` when that chat is no ' +
        'longer here), and the newest chat that continues this one (`continuedOn`, with ' +
        '`more` counting the others). Either is absent when there is none. Each says `why`: ' +
        '`person` for a person’s move to another runtime, `account_out` when its account was ' +
        'out. An `account_out` move keeps the runtime, so it adds `accounts`: the account ' +
        'left and the one taken, by registry id, and the reason.',
      tier: 'observe',
      area: null,
      areaNote: AREA_NOTE,
      input: z.object({ id: ChatId }),
      output: ChatLinksResponseSchema,
      surfaces: {
        http: {
          method: 'get',
          path: '/api/sessions/{sessionId}/links',
          params: { sessionId: 'id' },
          audience: 'person',
        },
      },
      invoke: async (_deps, input, context) => onMove(input.id, context, (m) => m.links(input.id)),
    }),
  ],
};

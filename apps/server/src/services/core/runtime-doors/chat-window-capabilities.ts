/**
 * What an app window asks about chats it shows, as capabilities the mount
 * serves on the paths the app always used (DOR-4978):
 *
 * | Capability                          | Path                                              |
 * | ----------------------------------- | ------------------------------------------------- |
 * | `sessions.list_daily_counts`        | `GET /api/sessions/daily-counts`                  |
 * | `sessions.list_pending_interactions`| `GET /api/sessions/pending-interactions`          |
 * | `sessions.report_stream_health`     | `POST /api/sessions/{sessionId}/stream-health`    |
 *
 * The domain also carries a chat's own reads (`chat-detail-capabilities.ts`), the
 * chat itself and the recent list (`chat-read-capabilities.ts`), the change to its
 * settings and that the window opened it (`chat-writes/`), the chat's canvas
 * (`chat-canvas/chat-canvas-capabilities.ts`), and forking a chat, reloading its
 * plugins, Switch now, what its preview page reported, and going on or waiting when
 * its account ran out (`chat-doors/`), which the same window asks for.
 *
 * ## Who may call them: exactly the hand routes' callers
 *
 * The hand routes asked nothing of the caller beyond the session gate, so
 * neither do these: the app, a person's own key and an agent all reach them.
 * The two reads answer an agent as the hand route did: the day counts whole,
 * and the prompts waiting on a person empty, never a refusal, so the answer
 * never tells an agent that prompts exist (`askEntitlement`). Over HTTP an
 * agent is anything that presented an agent identity, resolved or not, as
 * `readCallerPrincipal` reads a request.
 *
 * The stream report is under a chat id, so it folds in the session read
 * guard (`routes/session-read-guard.ts`), which runs in front of every hand
 * route under `/api/sessions/:id` and never in front of a path the mount
 * serves: an agent gets `session_not_found` for a chat it may not read. A chat
 * id that does not parse is refused first, as the hand route did, and the body
 * is read after both, as the hand route read it.
 *
 * A sign-in on your network made the report on the hand route, so it declares
 * `handler-rules` with no rule of its own
 * (`http/hand-routes/network-reach.baseline.json`); the reads observe. No MCP
 * surface.
 *
 * The work runs on the computer side and is wired in by the session routes
 * ({@link setChatWindowControl}), so this front-door module imports no runtime
 * or session code. They refuse with the hand routes' codes and sentences, kept
 * in `runtime-read-refusals.ts` beside the turn controls'.
 *
 * @module services/core/runtime-doors/chat-window-capabilities
 */
import { z } from 'zod';
import {
  SessionDailyCountsQuerySchema,
  SessionDailyCountsResponseSchema,
  StreamHealthReportSchema,
  type SessionDailyCountsResponse,
  type StreamHealthReport,
} from '@dorkos/shared/schemas';
import {
  PendingInteractionsResponseSchema,
  type PendingInteractionsResponse,
} from '@dorkos/shared/interaction-events';

import {
  CapabilityToolError,
  defineCapability,
  type CapabilityDomain,
} from '../capabilities/capability-definition.js';
import type { CapabilityHandlerContext } from '../capabilities/index.js';
import type { CallerPrincipal } from '../../../lib/caller-principal.js';
import { RUNTIME_READ_SENTENCES as SAYS } from './runtime-read-refusals.js';
import { chatCanvasCapabilities } from './chat-canvas/chat-canvas-capabilities.js';
import { chatDetailCapabilities } from './chat-detail-capabilities.js';
import { chatAppResourceCapabilities } from './chat-doors/chat-app-resource-capability.js';
import { chatContinueCapabilities } from './chat-doors/chat-continue-capabilities.js';
import { chatDevtoolsCapabilities } from './chat-doors/chat-devtools-capabilities.js';
import { chatProcessCapabilities } from './chat-doors/chat-process-capabilities.js';
import { chatReadCapabilities, principalOf } from './chat-read-capabilities.js';
import { updateChatCapability } from './chat-writes/chat-settings-capability.js';
import { markChatOpenedCapability } from './chat-writes/chat-opened-capability.js';

/** What the window doors ask this computer: the hand routes' bodies. */
export interface ChatWindowControl {
  /**
   * Whether this caller may read the chat: the session read guard's rule.
   *
   * @param context - Who calls.
   * @param chatId - A chat id that parsed.
   */
  mayReadChat(context: CapabilityHandlerContext, chatId: string): boolean;
  /**
   * The chats started each day across every registered agent, oldest day first.
   *
   * @param days - How many days, today included.
   */
  dailyCounts(days: number): Promise<SessionDailyCountsResponse>;
  /**
   * Every prompt on this computer waiting on a person that this caller may see.
   *
   * @param principal - Who asks, as `readCallerPrincipal` reads a request.
   */
  pendingInteractions(principal: CallerPrincipal): Promise<PendingInteractionsResponse>;
  /**
   * Log a turn a window missed, beside what the server knew at that moment.
   *
   * @param chatId - A chat id that parsed.
   * @param report - The window's report.
   */
  reportStreamHealth(chatId: string, report: StreamHealthReport): void;
}

/** Set by the session routes; absent, every call says chats are not ready yet. */
let control: ChatWindowControl | undefined;

/**
 * Teach the window doors where to act.
 *
 * @param next - The doors' work; `undefined` leaves the calls answering that chats are not ready.
 */
export function setChatWindowControl(next: ChatWindowControl | undefined): void {
  control = next;
}

/** The work, or the refusal for a server that has not wired it. */
function controlOf(): ChatWindowControl {
  if (!control) {
    throw new CapabilityToolError({ code: 'TURNS_UNAVAILABLE', error: SAYS.turnsNotReady });
  }
  return control;
}

/** UUIDs, as `parseSessionId` (`lib/route-utils.ts`) accepts them for the hand routes. */
const UUID = z.string().uuid();

/** Why these doors need no permission area. */
const AREA_NOTE = 'what the app shows about chats, which changes nothing';

/** The window doors on the capability mount. */
export const chatWindowDomain: CapabilityDomain = {
  name: 'sessions',
  capabilities: [
    defineCapability({
      id: 'sessions.list_daily_counts',
      title: 'Count chats started per day',
      description:
        'How many chats were started each local day across every registered agent, oldest ' +
        'day first, over `days` days (1 to 31, 7 when left out). A program that failed or ' +
        'timed out is named in `warnings`, which makes the counts a floor rather than a total.',
      tier: 'observe',
      area: null,
      areaNote: AREA_NOTE,
      // As the query arrives: read through `SessionDailyCountsQuerySchema` in the handler.
      input: z.object({
        days: z.string().optional().describe('How many days, 1 to 31. Defaults to 7.'),
      }),
      output: SessionDailyCountsResponseSchema,
      surfaces: { http: { method: 'get', path: '/api/sessions/daily-counts' } },
      invoke: async (_deps, input) => {
        const { days } = SessionDailyCountsQuerySchema.parse({ days: input.days });
        return controlOf().dailyCounts(days);
      },
    }),
    defineCapability({
      id: 'sessions.list_pending_interactions',
      title: 'List prompts waiting on a person',
      description:
        'One entry per prompt a live chat is waiting on: a tool approval, a question or an MCP ' +
        'elicitation, with the time left and the room it belongs to when it has one. Only ' +
        'prompts the caller could act on are listed, so an agent reads an empty list, never a ' +
        'refusal. After this read, `interaction_pending` and `interaction_resolved` events keep ' +
        'it current.',
      tier: 'observe',
      area: null,
      areaNote: 'reading what waits on a person, which an agent reads as empty',
      input: z.object({}),
      output: PendingInteractionsResponseSchema,
      surfaces: {
        http: { method: 'get', path: '/api/sessions/pending-interactions', stability: 'stable' },
      },
      invoke: async (_deps, _input, context) =>
        controlOf().pendingInteractions(principalOf(context)),
    }),
    defineCapability({
      id: 'sessions.report_stream_health',
      title: 'Report a turn a window missed',
      description:
        'The app says a chat ran a turn its window never heard. The window reconnects on its ' +
        'own; the server only logs the report beside its own count of open windows, so the ' +
        'miss can be found later. Changes nothing. An agent reports only on a chat it may read.',
      tier: 'act',
      area: null,
      areaNote: AREA_NOTE,
      // The body as it arrives: read through `StreamHealthReportSchema` after the chat checks.
      input: z
        .object({
          id: z.string().describe('The chat, by its session id.'),
          kind: z.unknown().optional().describe('`silent-turn` or `unrendered-turn`.'),
          silentMs: z.unknown().optional().describe('How long the window waited, in ms.'),
          lastSeq: z.unknown().optional().describe('The last event sequence the window applied.'),
          connectionState: z
            .unknown()
            .optional()
            .describe('The window’s stream state: `connecting`, `connected`, and so on.'),
        })
        .catchall(z.unknown()),
      output: z.null(),
      surfaces: {
        http: {
          method: 'post',
          path: '/api/sessions/{sessionId}/stream-health',
          params: { sessionId: 'id' },
          success: 204,
        },
      },
      network: 'handler-rules',
      invoke: async (_deps, input, context) => {
        const parsed = UUID.safeParse(input.id);
        if (!parsed.success) {
          throw new CapabilityToolError({ code: 'CHAT_ID_INVALID', error: SAYS.invalidChatId });
        }
        const work = controlOf();
        if (!work.mayReadChat(context, parsed.data)) {
          throw new CapabilityToolError({
            code: 'SESSION_NOT_FOUND',
            error: 'No chat with that id.',
          });
        }
        const { id: _chat, ...body } = input;
        work.reportStreamHealth(parsed.data, StreamHealthReportSchema.parse(body));
        return null;
      },
    }),
    ...chatDetailCapabilities,
    ...chatReadCapabilities,
    updateChatCapability,
    markChatOpenedCapability,
    ...chatAppResourceCapabilities,
    ...chatProcessCapabilities,
    ...chatContinueCapabilities,
    ...chatDevtoolsCapabilities,
    ...chatCanvasCapabilities,
  ],
};

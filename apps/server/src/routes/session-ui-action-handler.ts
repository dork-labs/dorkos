/**
 * What a widget click does on this computer: the generative-UI widget
 * interactivity return channel (spec gen-ui-tier1 §3, PR E), behind
 * `sessions.send_widget_action`
 * (`runtime-doors/chat-turns/widget-action-capability.ts`), which checks the
 * caller, the chat id and the click first.
 *
 * A click on an `agent`-kind widget action lands here. Unlike an `answer` on
 * `/answers` (which resolves a runtime interaction the agent is already blocked on), a
 * widget action starts a FRESH turn — so this mirrors `/messages` exactly: it
 * formats a runtime-neutral `<ui_action>` block as the user message,
 * and hands it to the message dispatcher (trigger-only, 202; the turn streams over
 * `/events`, ADR-0264). Like `/messages`, a session absent from the live map
 * but present in runtime storage cold-starts (the map empties on restart and
 * eviction — DOR-302); unlike `/messages`, this route never CREATES sessions,
 * so an id that exists nowhere 404s.
 *
 * **A click is a wake, and never a late one** (spec `turns-survive-restarts`
 * §6.3, T7). The click is saved as one `wake_chat`, keyed by its chat and the
 * `eventId` the app minted for it (else one minted here per request), so a retried request
 * starts one turn and a restart before the turn starts loses nothing. A click
 * that lands while a turn is running waits for it to end, for a short while
 * (`WAKE_NOT_LATE_MS`, the bound it used to wait before it refused a busy
 * chat): a widget action run long after, against whatever a later turn left
 * behind, is not the action the person clicked, so past that it is dropped.
 *
 * @module routes/session-ui-action-handler
 */
import { randomUUID } from 'node:crypto';
import type { MeshCore } from '@dorkos/mesh';
import type { Problem } from '@dorkos/shared/problem';
import type { SessionTriggerResponse, UiActionRequest } from '@dorkos/shared/schemas';
import { formatUiActionMessage } from '@dorkos/shared/ui-widget';
import { WAKE_NOT_LATE_MS } from '@dorkos/shared/turn-port';
import { problemBody } from '@dorkos/http-kit';
import { runtimeRegistry } from '../services/core/runtime-registry.js';
import type { HttpCallerFacts } from '../services/core/capabilities/context/caller-facts.js';
import type { WidgetActionControl } from '../services/core/runtime-doors/chat-turns/widget-action-capability.js';
import { httpTurnOrigin } from '../services/session/origin/turn-origin.js';
import { DEFAULT_CWD } from '../lib/resolve-root.js';
import { logger } from '../lib/logger.js';
import { peekProjector } from '../services/session/index.js';
import { wakeChat } from '../services/runs/index.js';
import { SESSION_LAUNCH_ACTION } from '../services/session/launch/launch-audit.js';
import { chainAnswered } from './chat-work-answer.js';
import { placeProblem } from './session-launcher.js';

/**
 * Build the work behind `sessions.send_widget_action`.
 *
 * @param meshCore - Mesh, which lists the registered homes.
 * @param mayReadChat - The session read guard's rule.
 */
export function widgetActionControl(
  meshCore: MeshCore | undefined,
  mayReadChat: WidgetActionControl['mayReadChat']
): WidgetActionControl {
  return {
    mayReadChat,
    send: (chatId, action, turnLaunch) =>
      chainAnswered('POST', '/api/sessions/:id/ui-action', () =>
        saveClick(meshCore, chatId, action, turnLaunch)
      ),
  };
}

/**
 * Save one click as a wake of its chat, or say why not.
 *
 * @param meshCore - Mesh, which lists the registered homes.
 * @param sessionId - The chat, by the id the caller named.
 * @param action - The click.
 * @param turnLaunch - Who clicked, and what holds their turn.
 */
async function saveClick(
  meshCore: MeshCore | undefined,
  sessionId: string,
  action: UiActionRequest,
  turnLaunch: NonNullable<HttpCallerFacts['turnLaunch']>
): Promise<SessionTriggerResponse | { readonly refused: Problem }> {
  const { cwd } = action;
  // A key without files names only a registered agent's folder, before anything looks there.
  const folderRefused = await turnLaunch.folderRefusal(meshCore, [cwd], sessionId);
  if (folderRefused) return { refused: folderRefused };
  const runtime = await runtimeRegistry.resolveForSession(sessionId);
  // The live session map is process-local: it empties on a server restart and
  // on session eviction, while the widget the user is clicking outlives both
  // (DOR-302). Mirror /messages: the dispatcher → `sendMessage` cold-starts a
  // map-less session from runtime storage, so a stored session proceeds. Only
  // a session that exists NOWHERE — no live entry AND no stored session — is a
  // client bug worth a 404 (a widget can only exist because a session rendered
  // it; this never creates sessions). Probe storage with the request
  // cwd, else the projector's (minted by the /events connect with the
  // session's real cwd), else the default root.
  if (!runtime.hasSession(sessionId)) {
    const probeCwd = cwd ?? peekProjector(sessionId)?.cwd ?? DEFAULT_CWD;
    const stored = await runtime.getSession(probeCwd, sessionId);
    if (!stored) return { refused: problemBody('session_not_found') };
  }

  // The chat, and the folder the click names, meet the place rule a typed message meets. The turn
  // stands in that folder when the chat has none recorded (`resolveChatPlace`).
  const place = await turnLaunch.placeRefusal(meshCore, sessionId, SESSION_LAUNCH_ACTION, cwd);
  if (place) return { refused: placeProblem(place) };

  // One click, one turn: the app's id for the click, else one per request. Scoped to
  // this chat, so a click id reused in another chat never answers for this one.
  const eventId = `${sessionId}:${action.eventId ?? randomUUID()}`;
  logger.info('[POST /ui-action] trigger', { sessionId, actionId: action.actionId, eventId });
  // Held exactly as the same caller's typed message is (`session-chat-box.ts`): the ceiling and
  // the marks their turn carries are saved with the click.
  const launch = turnLaunch.launchOf(sessionId);
  wakeChat({
    sourceKind: 'ui-action',
    eventId,
    start: {
      sessionId,
      ...(cwd !== undefined ? { cwd } : {}),
      content: formatUiActionMessage(action),
      origin: httpTurnOrigin(launch.launcher.kind !== 'person'),
      tier: 'owner',
      // Not late: a widget action answers the turn it was rendered in (see the module doc).
      notAfter: Date.now() + WAKE_NOT_LATE_MS,
      ...(launch.permissionCeiling !== undefined
        ? { permissionCeiling: launch.permissionCeiling }
        : {}),
      ...(launch.carriedMarks ? { carriedMarks: launch.carriedMarks } : {}),
    },
  });
  // The id the runtime knows the chat by, as every trigger answers (DOR-1262).
  return { sessionId: runtime.getInternalSessionId(sessionId) ?? sessionId };
}

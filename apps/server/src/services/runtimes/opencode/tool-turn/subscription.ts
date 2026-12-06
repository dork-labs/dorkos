/** One directory/session tap, shared by prompts, installed commands and compaction. */
import {
  createOpenCodeEventContext,
  matchesOpenCodeSession,
  matchesOpenCodeSubagentSession,
  type OpenCodeWireEvent,
} from '../events/event-mapper.js';
import { OpenCodeGlobalEventHub, TurnEventQueue } from '../events/global-event-hub.js';
import type { StreamEvent } from '@dorkos/shared/types';
import type { RegisteredCommand } from '../messaging/installed-command-dispatch.js';
import { OpenCodeCommandRequest } from './command-request.js';
import { firstOpenCodeResponse } from './first-response.js';
import { hostTurnEvent, type OpenCodeTurnEvent } from './host-events.js';

/**
 * Subscribe before native handoff. Only idle from the parent session closes its turn.
 *
 * @param hub - The sidecar's shared event hub.
 * @param sessionId - The DorkOS chat the turn belongs to.
 * @param cwd - The folder the hub is asked about.
 * @param directory - The sidecar's canonical directory for the turn.
 * @param ocSessionId - The OpenCode session the turn runs in.
 * @param onClose - Runs when the turn's queue closes.
 * @param atEvent - Asked for every event the turn admits; `true` drops it, as
 *   the project-plugin check does once the sidecar is restarting (DOR-4412).
 * @param current - Whether this active turn still owns the original native session and plan.
 * @param command - The installed command this turn runs, when it runs one.
 */
export function subscribeOpenCodeTurn(
  hub: OpenCodeGlobalEventHub,
  sessionId: string,
  cwd: string,
  directory: string,
  ocSessionId: string,
  onClose: () => void,
  atEvent: () => boolean,
  current: () => boolean,
  command?: RegisteredCommand
) {
  const ctx = createOpenCodeEventContext(sessionId);
  const queue = new TurnEventQueue<OpenCodeTurnEvent>(onClose);
  const emit = (event: StreamEvent) => queue.push(hostTurnEvent(event));
  const request = command && new OpenCodeCommandRequest(command, emit);
  const response = firstOpenCodeResponse(ocSessionId, current);
  const subscription = hub.subscribe({
    cwd,
    onEvent(event) {
      const parent = matchesOpenCodeSession(event, directory, ocSessionId);
      if (!parent && !matchesOpenCodeSubagentSession(event, directory, ctx)) return;
      if (atEvent()) return;
      const payload = event.payload as OpenCodeWireEvent;
      if (parent) {
        request?.observe(payload);
        response.observe(payload);
      }
      queue.push(payload);
      if (parent && payload.type === 'session.idle') queue.end();
    },
    onStreamDrop: (error) => queue.fail(error),
  });
  return { queue, ctx, request, subscription, response };
}

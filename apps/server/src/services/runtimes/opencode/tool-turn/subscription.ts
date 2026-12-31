/** One directory/session tap, shared by prompts, installed commands and compaction. */
import type { GlobalEvent } from '@opencode-ai/sdk';
import {
  createOpenCodeEventContext,
  matchesOpenCodeSession,
  matchesOpenCodeSubagentSession,
  type OpenCodeEventContext,
  type OpenCodeWireEvent,
} from '../events/event-mapper.js';
import {
  isSubagentRunning,
  readSubagentChildSessionId,
  TASK_TOOL_NAME,
} from '../events/subagent-mapper.js';
import { OpenCodeGlobalEventHub, TurnEventQueue } from '../events/global-event-hub.js';
import type { StreamEvent } from '@dorkos/shared/types';
import type { RegisteredCommand } from '../messaging/installed-command-dispatch.js';
import { OpenCodeCommandRequest } from './command-request.js';
import { firstOpenCodeResponse } from './first-response.js';
import { hostTurnEvent, type OpenCodeTurnEvent } from './host-events.js';

/** A running parent task can announce a child before the turn drains the queue. */
function announcedChild(event: OpenCodeWireEvent): string | undefined {
  if (event.type !== 'message.part.updated') return;
  const { part } = event.properties;
  if (part.type !== 'tool' || part.tool !== TASK_TOOL_NAME || part.state.status !== 'running')
    return;
  return readSubagentChildSessionId(part);
}

interface TurnOwner {
  readonly signal: AbortSignal;
  /** Only first-response attribution depends on the next turn's billing preference. */
  readonly planCurrent: () => boolean;
  readonly activeTurns: ReadonlyMap<string, { readonly ocSessionId: string }>;
}

/** Check native ownership both when the hub receives a tool and when the mapper handles it. */
function helperAdmission(
  ctx: OpenCodeEventContext,
  owner: TurnOwner & { directory: string; ocSessionId: string; ownsSession: () => boolean }
) {
  const { directory, ocSessionId, ownsSession } = owner;
  // The hub may queue a task's metadata and all its child's tools before
  // the mapper even sees the task (DOR-3609). Only the mapper knows which
  // task actually owns the child at each point in wire order.
  const announced = new Set<string>();
  const isRoot = (id: string) => {
    for (const turn of owner.activeTurns.values()) {
      if (turn.ocSessionId === id) return true;
    }
    return false;
  };
  ctx.isRoot = isRoot;
  ctx.acceptsPart = (id) => {
    if (id === ocSessionId) return true;
    const taskId = ctx.subagentTaskIdBySession.get(id);
    return !!taskId && isSubagentRunning(ctx, taskId) && !isRoot(id) && ownsSession();
  };
  // Only tools get provisional admission. Prompts still need a known
  // child at dispatch, as before.
  const acceptsChild = (event: GlobalEvent): boolean => {
    const payload = event.payload as OpenCodeWireEvent;
    if (payload.type !== 'message.part.updated') {
      return matchesOpenCodeSubagentSession(event, directory, ctx);
    }
    const { part } = payload.properties;
    if (part.type !== 'tool' || !part.callID || !announced.has(part.sessionID)) return false;
    return !isRoot(part.sessionID) && ownsSession();
  };
  function announce(payload: OpenCodeWireEvent) {
    const child = announcedChild(payload);
    if (child && !isRoot(child)) announced.add(child);
  }
  return { acceptsChild, announce };
}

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
 * @param owner - The local Stop signal and this sidecar's live root sessions.
 * @param ownsSession - Whether this turn still owns the original native session and client.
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
  owner: TurnOwner,
  ownsSession: () => boolean,
  command?: RegisteredCommand
) {
  const ctx = createOpenCodeEventContext(sessionId);
  const queue = new TurnEventQueue<OpenCodeTurnEvent>(onClose);
  const { acceptsChild, announce } = helperAdmission(ctx, {
    ...owner,
    directory,
    ocSessionId,
    ownsSession,
  });
  const emit = (event: StreamEvent) => queue.push(hostTurnEvent(event));
  const request = command && new OpenCodeCommandRequest(command, emit);
  // Stop cancels handoff immediately. An unconfirmed stop leaves the native
  // turn running, so its observed helper results still belong in the audit.
  const response = firstOpenCodeResponse(
    ocSessionId,
    () => !owner.signal.aborted && ownsSession() && owner.planCurrent()
  );
  const subscription = hub.subscribe({
    cwd,
    onEvent(event) {
      if (event.directory !== directory) return;
      const parent = matchesOpenCodeSession(event, directory, ocSessionId);
      if (!parent && !acceptsChild(event)) return;
      if (atEvent()) return;
      const payload = event.payload as OpenCodeWireEvent;
      if (parent) {
        announce(payload);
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

import type { ServerPrincipalProof } from '../../core/connections-lease/index.js';
/**
 * Driving the DorkOS window, and reading back what is in it — the handlers
 * behind `control_ui` and `get_ui_state` (spec `canvas-agent-seat` §5).
 *
 * `control_ui` validates a UiCommand against `UiCommandSchema` and then splits
 * four ways:
 *
 * - **A canvas verb carrying `target`** goes to the room it names, whichever
 *   surface the turn is on (spec `canvas-agent-seat` §9). Membership is checked
 *   at that seam, and a room the agent is not in answers exactly as one that
 *   does not exist.
 * - **In a room**, the command goes to the room's canvas writer and the tool
 *   answers the model with what really happened (spec `room-canvas` §5.2). A
 *   verb a room does not accept is refused by that writer's own allow-list,
 *   which is why there is no second room rule here.
 *
 * Both room writes are the rooms' own: inner calls through the tools port's
 * sub-call door (`rooms.read_canvas_folders`, then `rooms.apply_canvas_command`;
 * spec `computer-side-starts-alone` §5.11, `./room-canvas-write`) that act as
 * the caller, only in rooms it is in.
 * - **In a session, a canvas verb** goes through the same writer under a
 *   `session:` scope (spec `canvas-agent-seat` §1.2) and answers with the
 *   document id. The canvas is the server's, so the effect is a row and a
 *   `canvas` event, not a hope about one browser.
 * - **Everything else** is an imperative pushed to the window as a `ui_command`
 *   event: panels, the sidebar, a toast, the palette.
 *
 * `get_ui_state` lives in `./ui-state-report`, which reads the canvas through
 * the tools port's sub-call door (spec `computer-side-starts-alone` §5.11).
 *
 * ## One implementation, three runtimes
 *
 * These used to be hand-registered on claude-code's in-process MCP server and
 * bound to its live `AgentSession` object, which is why Codex had a stub that
 * produced no effect and OpenCode had nothing at all. They are capability
 * handlers now, and everything they need arrives as a session id: the room
 * marker and the window snapshot from {@link uiTurnFacts}, the canvas from the
 * service, the window itself from {@link emitToSession}.
 *
 * @module services/session/browser-seat/ui-control
 */
import path from 'node:path';
import { UiCommandSchema } from '@dorkos/shared/schemas';
import type { UiCommand } from '@dorkos/shared/types';
import {
  CANVAS_VERBS,
  SESSION_AGENT_AUTHOR,
  canvasPlacementRefusal,
  canvasSourceRefusal,
  noteCanvasWrite,
  peekCanvasService,
  roomScope,
  sessionScope,
  type CanvasApplyResult,
} from '../../canvas/index.js';
import { resolveDorkHome } from '../../../lib/dork-home.js';
import type { RawSessionEvent } from '../session-state-projector.js';
// The leaf module rather than the `core/capabilities` barrel, for the reason
// `./devtools-reads` states in full: the barrel closes an import cycle back to
// this domain, and the domain reads schemas from these files at module scope.
import { CapabilityToolError } from '../../core/capabilities/mcp-envelope.js';
import { logger } from '../../../lib/logger.js';
import { emitToSession } from './session-reach.js';
import { uiTurnFacts, type UiRoomTurn } from './ui-turn-facts.js';
import { reachesPastTheScreen, uiActionRefusalMessage } from './ui-surface-consent.js';
import { SESSIONLESS_UI_ERROR, uiStateReport, type UiSubCall } from './ui-state-report.js';
import { applyUiCommandToState, cloneDefaultUiState } from './ui-state-fold.js';
import { writeToRoomCanvas } from './room-canvas-write.js';

/**
 * What an agent is told when it hangs `target` on an action a room has no
 * surface for.
 *
 * The fifteen non-canvas actions are imperatives to one WINDOW — a toast, a
 * panel, the command palette — and a room has no window to push them to.
 * Targeting must not become a way around the verb allow-list a room already
 * enforces, so the action still runs where it was going to run and the target is
 * dropped, out loud.
 */
const TARGET_IGNORED_MESSAGE =
  'A room only shares a canvas, so target does nothing for this action. It ran in this window instead. The six canvas actions are the ones a room can take.';

/** Who is calling a `ui` verb, as much of it as these two handlers read. */
export interface UiCallerContext {
  /** Verified current runtime principal from the capability boundary, never tool arguments. */
  principal?: ServerPrincipalProof;
  /** The calling session, from the surface's own resolution. */
  sessionId?: string;
  /** That session's working directory, when the surface carries one. */
  cwd?: string;
  /**
   * True when the call arrived over the loopback runtime listener — an agent
   * reaching in from outside the DorkOS app, with no way to ask a person about
   * an action that writes to their machine. Never true for Claude Code, whose
   * own surface raises a card instead. See {@link ./ui-surface-consent}.
   */
  fromRuntimeSurface?: boolean;
  /** The tools port's door to this call's inner reads (§5.11), as the handler context carries it. */
  subCall?: UiSubCall;
}

/**
 * Run one `control_ui` call for the session that made it.
 *
 * @param args - The raw command arguments, already parsed against the tool's
 *   own field map and about to be parsed against `UiCommandSchema`.
 * @param caller - The calling session, its directory, and which surface it came
 *   in on.
 * @returns What happened, in the shape the model reads.
 * @throws {CapabilityToolError} On every refusal — an invalid command, a
 *   surface with no session, a room or session canvas that said no.
 */
export async function controlUi(
  args: Record<string, unknown>,
  caller: UiCallerContext
): Promise<Record<string, unknown>> {
  const sessionId = caller.sessionId;
  if (sessionId === undefined) {
    throw new CapabilityToolError({
      ...SESSIONLESS_UI_ERROR,
      action: (args as { action?: string }).action,
    });
  }

  const parsed = UiCommandSchema.safeParse(args);
  if (!parsed.success) {
    throw new CapabilityToolError({ error: 'Invalid UI command', details: parsed.error.issues });
  }
  let command = parsed.data;

  // **An agent reaching in from outside the app cannot be asked**, so an action
  // that writes to the machine is refused rather than run (DOR-639, widened to
  // the surface by spec `canvas-agent-seat` §5). Decided before anything is
  // written, and answered on the one channel that reaches the model.
  if (caller.fromRuntimeSurface === true && reachesPastTheScreen(command.action)) {
    throw new CapabilityToolError({
      success: false,
      action: command.action,
      error: uiActionRefusalMessage(command.action),
    });
  }

  const roomTurn = uiTurnFacts.read(sessionId).roomTurn;

  // **A protected file never reaches a canvas** (DOR-4060). Asked against the
  // folder every writer below resolves a relative path in, before any of them
  // runs, so a refused file gets no document, no event and no room line.
  const protectedSource = canvasSourceRefusal(command, roomTurn?.cwd ?? caller.cwd);
  if (protectedSource !== null) {
    throw new CapabilityToolError({
      success: false,
      action: command.action,
      code: protectedSource.code,
      error: protectedSource.message,
    });
  }

  // **A targeted write goes somewhere else entirely, and it is decided first**
  // (spec `canvas-agent-seat` §9). `target` names a room this agent is a member
  // of, so neither branch below applies: not the room this turn is answering in,
  // and not this session's own canvas.
  //
  // Naming the room the turn is ALREADY in is accepted and is a no-op
  // distinction, so it falls through to the ordinary room path below: one
  // ledger, one allowance and one line for that room, rather than two of each
  // for the same turn in the same place.
  const target = 'target' in command ? command.target : undefined;
  const targetsAnotherRoom = target !== undefined && target.roomId !== roomTurn?.roomId;

  // **A write to a room is the room's to make** (spec `computer-side-starts-alone`
  // §5.11): a canvas verb `target` sends to another room, or anything a room turn
  // does, goes through the tools port's inner write (`./room-canvas-write`), which
  // acts as the caller and only in a room it is in. Asked before anything else
  // runs, so a refusal pushes no event and reaches no window.
  if (targetsAnotherRoom && CANVAS_VERBS.has(command.action)) {
    return toRoom(sessionId, caller, command, target.roomId, roomTurn, 'targeted');
  }
  if (roomTurn !== undefined) {
    return toRoom(sessionId, caller, command, roomTurn.roomId, roomTurn, 'turn');
  }

  // **A canvas shows only files from the agent's folder** (DOR-3519), so a path
  // outside it is an error naming it, before any document or event exists: a
  // one-on-one canvas reads local files only through routes held to the chat's
  // folder, so an outside file would draw an empty card. (A room's canvas also
  // takes that room's own folders, which `toRoom` asks the room for.) One of the
  // install's own pages comes back as the command that shows it instead.
  const outsideFolder = await canvasPlacementRefusal(command, { cwd: caller.cwd });
  if (outsideFolder?.code === 'OWN_PAGE') command = outsideFolder.command;
  else if (outsideFolder !== null) {
    throw new CapabilityToolError({
      success: false,
      action: command.action,
      code: outsideFolder.code,
      error: outsideFolder.message,
    });
  }

  // **Refused in reverse.** A room shares a canvas, not a window, so the other
  // fifteen actions have nowhere to land there — and a room refuses them anyway
  // (`CANVAS_VERBS`), so targeting must not become a way around that. The action
  // still runs where it was going to run and the target is dropped, out loud,
  // because a field that silently does nothing is worse than one that says so.
  //
  // It is read off the RAW arguments rather than off the parsed command, because
  // `target` rides the six canvas members of the union and nothing else — so on
  // any other action the schema has already dropped it, and a check on the
  // parsed value could never see one to complain about.
  const targetIgnored =
    args.target !== undefined && !CANVAS_VERBS.has(command.action)
      ? { targetIgnored: TARGET_IGNORED_MESSAGE }
      : {};

  // **A canvas verb in a SESSION is a write too** (spec `canvas-agent-seat`
  // §1.2). It goes through the same writer the room path uses, under a
  // `session:` scope, and answers with the document id — so the agent knows
  // WHICH document it just put on the table and can read it back.
  //
  // The `ui_command` event still goes out afterwards, unchanged: its job on a
  // session is to reveal the pane. The effect itself arrives separately, as
  // the `canvas` event the service published, in every window of the session
  // rather than just the one that asked.
  if (isSessionCanvasWrite(command)) {
    const applied = applyToSessionCanvasSafely(sessionId, caller.cwd, command, caller.principal);
    if (applied !== null) {
      if (!applied.applied) {
        throw new CapabilityToolError({
          success: false,
          target: 'session',
          reason: applied.reason,
        });
      }
      noteCanvasWrite({
        scope: sessionScope(sessionId),
        documentId: applied.documentId,
        rev: applied.rev,
        writer: SESSION_AGENT_AUTHOR,
        sessionId,
        action: command.action,
      });
      emitToSession(sessionId, { type: 'ui_command', command } as RawSessionEvent);
      return {
        success: true,
        target: 'session',
        action: command.action,
        documentId: applied.documentId,
        rev: applied.rev,
        viewers: applied.viewers,
      };
    }
    // A boot that has not reached the rooms subsystem has no canvas service.
    // Fall through to the `ui_command` event below.
  }

  emitToSession(sessionId, { type: 'ui_command', command } as RawSessionEvent);

  // Optimistically fold the command's deterministic effect into the session's
  // UI-state snapshot so a same-turn `get_ui_state` reflects it. The client only
  // reports its state at turn start, so without this the "verify with
  // get_ui_state" advice would answer with pre-command state. Best-effort:
  // edit-protection deferral or a headless session can make the real client
  // diverge (see CONTROL_UI_DESCRIPTION notes).
  const facts = uiTurnFacts.read(sessionId);
  uiTurnFacts.setUiState(
    sessionId,
    applyUiCommandToState(facts.uiState ?? cloneDefaultUiState(), command)
  );

  return { success: true, action: command.action, ...targetIgnored };
}

/**
 * Answer `get_ui_state` for the session that asked (`./ui-state-report`).
 *
 * @param caller - The calling session and the tools port's door to the inner reads.
 * @returns The report.
 * @throws {CapabilityToolError} When the surface carries no session, or the canvas said no.
 */
export async function getUiState(caller: UiCallerContext): Promise<unknown> {
  const done = await uiStateReport(caller);
  if ('refusal' in done) throw new CapabilityToolError(done.refusal);
  return done.answer;
}

/**
 * Whether this command, in a SESSION, is a write to the canvas table rather than
 * an imperative to the window.
 *
 * Two carve-outs, and both keep behaviour a person already relies on:
 *
 * - **`open_canvas` with no content** asks for the PANE, not a document. There
 *   is nothing to write, and there never was.
 * - **`close_canvas` with no `documentId`** closes the whole panel, both views
 *   with it — the verb names the surface (`UiCommandSchema`'s own words). Naming
 *   a document closes that document; leaving it out is unchanged.
 *
 * @param command - The validated command.
 * @returns Whether it should reach the writer.
 */
function isSessionCanvasWrite(command: UiCommand): boolean {
  if (!CANVAS_VERBS.has(command.action)) return false;
  if (command.action === 'open_canvas') return command.content !== undefined;
  if (command.action === 'close_canvas') return command.documentId !== undefined;
  return true;
}

/**
 * Put one canvas command on this session's own table, through the single
 * writer.
 *
 * @param sessionId - The calling session, which the scope names.
 * @param cwd - Where this session stands, so a file document records it.
 * @param command - The validated command.
 * @returns What was written, or `null` when this process has no canvas service.
 */
function applyToSessionCanvas(
  sessionId: string,
  cwd: string | undefined,
  command: UiCommand,
  principal?: ServerPrincipalProof
): CanvasApplyResult | null {
  const canvas = peekCanvasService();
  // A boot that has not reached the rooms subsystem has no canvas service.
  // `null` means "fall through", not "failed".
  if (!canvas) return null;
  const content = canvas.contentForCommand(command);
  return canvas.apply({
    scope: sessionScope(sessionId),
    authorId: SESSION_AGENT_AUTHOR,
    command,
    principal,
    // A session has one directory, and a file document records it so the agent
    // can read the document back through the same boundary check the file route
    // makes. No labels: there is only one tree and one reader.
    ...(content !== null && cwd !== undefined
      ? { tree: { resolvedCwd: cwd, sourceLabel: null, treeKind: null, aheadOfMain: null } }
      : {}),
    // A session HAS a front document per view, unlike a room — so a bare
    // `update_canvas` lands where it always has: on the document the person is
    // looking at in the view this content belongs to.
    defaultTarget: 'active-in-view',
  });
}

/**
 * Run {@link applyToSessionCanvas} and turn a thrown fault into a sentence.
 *
 * **The exact shape {@link applyToRoomCanvas} has had since it shipped**, for the
 * same reason: a database that is busy, locked or read-only is a thing that
 * happens, and the model must read a refusal it can act on rather than have its
 * turn die on a stack trace. The read-only embed is the case that proved it —
 * `apply` over a read-only database threw `SqliteError: attempt to write a
 * readonly database` straight through the tool.
 *
 * **It says so in the log, and the code says what happened.** The catch was
 * silent, so an operator whose agent reported "Your canvas could not be reached
 * just now" had nothing to work from — and it answered `ROOM_NOT_FOUND`, which
 * every surface that turns a code into a status reads as 404. Nothing was
 * missing; the write failed. `CANVAS_UNAVAILABLE` is a 503 and the sentence the
 * model reads is unchanged. The driver's own message is still NOT passed on to
 * the model — it names internals a model cannot act on — which is precisely why
 * the log line carries it.
 *
 * @param sessionId - The calling session.
 * @param cwd - Where this session stands.
 * @param command - The validated command.
 * @returns What was written, why nothing was, or `null` to fall through.
 */
function applyToSessionCanvasSafely(
  sessionId: string,
  cwd: string | undefined,
  command: UiCommand,
  principal?: ServerPrincipalProof
): CanvasApplyResult | null {
  try {
    return applyToSessionCanvas(sessionId, cwd, command, principal);
  } catch (err) {
    logger.warn('[canvas] a session canvas write faulted', {
      sessionId,
      action: command.action,
      error: err instanceof Error ? err.message : String(err),
    });
    return {
      applied: false,
      code: 'CANVAS_UNAVAILABLE',
      reason: canvasRefusalMessage(err) ?? 'Your canvas could not be reached just now.',
    };
  }
}

/**
 * The words of a refusal the canvas raised for the agent to read (a document
 * that is gone, one somebody else is typing in), or `undefined` for a fault
 * whose message names internals. The canvas raises the rooms' `RoomError`, told
 * by its name: importing the class would be a second import of the rooms here.
 *
 * @param err - What the writer threw.
 */
function canvasRefusalMessage(err: unknown): string | undefined {
  return err instanceof Error && err.name === 'RoomError' ? err.message : undefined;
}

/**
 * Put one command on a room's canvas, through the tools port's inner calls
 * (`./room-canvas-write`), and answer the model with what really happened.
 *
 * - **A canvas shows only files from the agent's folders** (DOR-3519): its own,
 *   its copy of THIS room's files on the room's own turn, and the room's shared
 *   `repo/`, which only a member is told. Anything else is refused, naming it.
 * - **A room turn's own command** (spec `room-canvas` §5.2) joins the turn's
 *   ledger, and its event is stamped with what was written: the room turn's
 *   collector reads the stamp, and without it would apply the command twice.
 * - **A canvas verb `target` sent to another room** (spec `canvas-agent-seat` §9)
 *   pushes no event (viewers of that room see it on the room's stream), and
 *   never falls through to this session's own canvas.
 *
 * Synchronous, because a bound that answers later is a silent drop. A refusal
 * pushes NO event, so nothing shows an effect the model was told did not happen.
 *
 * @param sessionId - The calling session, from the verified context.
 * @param caller - The caller, for its folder and the port's door.
 * @param command - The validated command.
 * @param roomId - The room it is going to.
 * @param roomTurn - The room this turn is answering in, if any.
 * @param kind - A room turn's own write, or a targeted one.
 * @throws {CapabilityToolError} On every refusal.
 */
async function toRoom(
  sessionId: string,
  caller: UiCallerContext,
  command: UiCommand,
  roomId: string,
  roomTurn: UiRoomTurn | undefined,
  kind: 'turn' | 'targeted'
): Promise<Record<string, unknown>> {
  const cwd = roomTurn?.cwd ?? caller.cwd;
  const placement = (roomFolders: readonly string[]) =>
    canvasPlacementRefusal(command, {
      cwd,
      roomFolders,
      roomsDir: path.join(resolveDorkHome(), 'rooms'),
    });
  const done = await writeToRoomCanvas(
    caller.subCall,
    {
      roomId,
      command,
      ...(cwd !== undefined ? { cwd } : {}),
      ...(roomTurn?.worktree !== undefined ? { worktree: roomTurn.worktree } : {}),
      ...(kind === 'turn' && roomTurn !== undefined
        ? {
            turn: {
              turnId: roomTurn.turnId,
              ...(roomTurn.aheadOfMain !== undefined ? { aheadOfMain: roomTurn.aheadOfMain } : {}),
            },
          }
        : {}),
    },
    placement
  );
  if (done.kind === 'outside') {
    throw new CapabilityToolError({
      success: false,
      action: command.action,
      code: done.code,
      error: done.message,
    });
  }
  if (done.kind === 'refused') {
    // A targeted write names the room it was sent to; a room turn's is the turn's own.
    throw new CapabilityToolError({
      success: false,
      target: 'room',
      ...(kind === 'targeted' ? { roomId } : {}),
      reason: done.reason,
    });
  }
  if (done.kind === 'answer') return done.answer;
  noteCanvasWrite({
    scope: roomScope(roomId),
    documentId: done.documentId,
    rev: done.rev,
    writer: done.authorId,
    sessionId,
    action: done.command.action,
  });
  const written = { documentId: done.documentId, rev: done.rev, viewers: done.viewers };
  if (kind === 'targeted') {
    return { success: true, target: 'room', roomId, action: done.command.action, ...written };
  }
  emitToSession(sessionId, {
    type: 'ui_command',
    command: done.command,
    applied: { documentId: done.documentId, rev: done.rev },
  } as RawSessionEvent);
  return { success: true, target: 'room', roomId, ...written };
}

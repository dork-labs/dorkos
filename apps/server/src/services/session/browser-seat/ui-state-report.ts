/**
 * `get_ui_state`: what the DorkOS window holds, for the session that asked
 * (spec `canvas-agent-seat` §1.7, `room-canvas` §5.8).
 *
 * The panels, sidebar and agent parts are the client's own last report; the
 * canvas is read off the table through the tools port's sub-call door
 * (spec `computer-side-starts-alone` §5.11), never by importing the canvas or
 * the rooms: `canvas.read_session_state` for a one-on-one chat and
 * `rooms.read_room_canvas_state` inside a room turn.
 *
 * @module services/session/browser-seat/ui-state-report
 */
import type { ToolsPortOutcome } from '@dorkos/shared/tools-port';
import type { UiState, UiStateReport } from '@dorkos/shared/types';
import { uiTurnFacts, type UiRoomTurn } from './ui-turn-facts.js';

/**
 * What `get_ui_state` came to: its answer, or the refusal payload `ui-control`
 * throws as the tool's error (this file imports no space-side code).
 */
export type UiStateOutcome =
  { readonly answer: unknown } | { readonly refusal: Record<string, unknown> };

/** The port's door to a tool's inner calls, as the handler context carries it. */
export type UiSubCall = (tool: string, input: unknown) => Promise<ToolsPortOutcome>;

/** Default UI state answered with when no client has reported one. */
export const DEFAULT_UI_STATE: UiState = {
  panels: { settings: false, tasks: false, relay: false, picker: false },
  sidebar: { open: true },
  agent: { id: null, cwd: null },
};

/**
 * What a caller is told when it reaches these verbs from a surface with no
 * session behind it.
 *
 * Registering them without a bound session must not pretend to succeed — there
 * is no window to control or read.
 */
export const SESSIONLESS_UI_ERROR = {
  error: 'control_ui and get_ui_state require an attached interactive session',
  detail:
    'These tools drive and read a live DorkOS window bound to a specific session. ' +
    'The current surface has no session attached, so there is no window to control or report.',
};

/** One document as an inner read lists it. */
interface InnerDocument {
  id: string;
  type: string;
  title: string;
  author: string;
  pinned: boolean;
  active?: boolean;
}

/** What the two inner reads answer (`SessionStateRead`, `RoomCanvasStateRead`), as plain data. */
type InnerState =
  | { kind: 'no-canvas' }
  | { kind: 'unreachable' }
  | {
      kind: 'state';
      viewers: number;
      yourLastDocumentId?: string | null;
      documents: InnerDocument[];
    };

/**
 * An inner read's answer, from its output: an object, or the JSON text of one.
 * A gate's refusal or ask is an `ok` answer that is not a read: `undefined`.
 *
 * @param output - The inner call's output.
 */
function innerStateOf(output: unknown): InnerState | undefined {
  let value = output;
  if (typeof value === 'string') {
    try {
      value = JSON.parse(value);
    } catch {
      return undefined;
    }
  }
  const kind = (value as { kind?: unknown } | null)?.kind;
  return kind === 'no-canvas' || kind === 'unreachable' || kind === 'state'
    ? (value as InnerState)
    : undefined;
}

/**
 * Answer `get_ui_state` for the session that asked.
 *
 * In a room it answers about the room's shared table (spec `room-canvas` §5.8).
 * In a session it answers with a {@link UiStateReport}: the panel, sidebar and
 * agent parts the CLIENT reported, plus the canvas read off the table (spec
 * `canvas-agent-seat` §1.7).
 *
 * @param caller - The calling session and the tools port's door to the inner reads.
 * @returns The report, or a refusal when the surface carries no session or no door.
 */
export async function uiStateReport(caller: {
  sessionId?: string;
  subCall?: UiSubCall;
}): Promise<UiStateOutcome> {
  const { sessionId, subCall } = caller;
  if (sessionId === undefined || subCall === undefined) return { refusal: SESSIONLESS_UI_ERROR };
  // In a room, the private session UI state is not what the agent is looking at
  // — the room's shared table is (spec `room-canvas` §5.8).
  const roomTurn = uiTurnFacts.read(sessionId).roomTurn;
  if (roomTurn !== undefined) return roomUiStateReport(roomTurn, subCall);
  return sessionUiStateReport(sessionId, subCall);
}

/**
 * What `get_ui_state` answers with inside a room turn: the room's shared table.
 *
 * A rooms subsystem this process never stood up degrades to a sentence the
 * model can read rather than a stack trace that ends its turn.
 *
 * @param roomTurn - Where this turn is happening.
 * @param subCall - The tools port's door to the inner read.
 * @returns The room's table, or a refusal saying it could not be reached.
 */
async function roomUiStateReport(
  roomTurn: UiRoomTurn,
  subCall: UiSubCall
): Promise<UiStateOutcome> {
  // The room only: the inner read takes its author from this call's own identity.
  const outcome = await subCall('rooms.read_room_canvas_state', { roomId: roomTurn.roomId });
  const read = outcome.ok ? innerStateOf(outcome.output) : undefined;
  if (outcome.ok && read === undefined) return { answer: outcome.output };
  if (read?.kind !== 'state') {
    return {
      refusal: {
        surface: 'room',
        roomId: roomTurn.roomId,
        error: 'That room’s canvas could not be reached just now.',
      },
    };
  }
  const answer = {
    surface: 'room',
    roomId: roomTurn.roomId,
    // Live readers of this room's stream. One person with two tabs counts
    // twice and an agent counts zero, and the teaching says exactly that —
    // `0` means nobody is looking right now.
    viewers: read.viewers,
    // What a bare `update_canvas` would act on, named so the agent can see the
    // default rather than discover it.
    yourLastDocumentId: read.yourLastDocumentId ?? null,
    canvas: {
      documents: read.documents.map(({ id, type, title, author, pinned }) => ({
        id,
        type,
        title,
        author,
        pinned,
      })),
      count: read.documents.length,
    },
  };
  return { answer };
}

/**
 * Compose what `get_ui_state` answers with for a one-on-one session.
 *
 * Three of the four parts are the client's own last report; the fourth is a read
 * of the table. A boot that never stood the rooms subsystem up answers with an
 * empty canvas and `viewers: 0`, the honest reading of "there is no table here"
 * rather than a fabricated one.
 *
 * @param sessionId - The session being asked about.
 * @param subCall - The tools port's door to the inner read.
 * @returns The report.
 */
async function sessionUiStateReport(
  sessionId: string,
  subCall: UiSubCall
): Promise<UiStateOutcome> {
  const state = uiTurnFacts.read(sessionId).uiState ?? DEFAULT_UI_STATE;
  const outcome = await subCall('canvas.read_session_state', {});
  if (!outcome.ok) return { refusal: { error: outcome.message } };
  const read = innerStateOf(outcome.output);
  if (read === undefined) return { answer: outcome.output };
  const documents = read.kind === 'state' ? read.documents : [];
  const answer: UiStateReport = {
    canvas: {
      open: documents.length > 0,
      viewers: read.kind === 'state' ? read.viewers : 0,
      documents: documents.map(({ id, type, title, author, pinned, active }) => ({
        id,
        type,
        title,
        author,
        pinned,
        active: active === true,
      })),
      count: documents.length,
    },
    panels: state.panels,
    sidebar: state.sidebar,
    agent: state.agent,
  } as UiStateReport;
  return { answer };
}

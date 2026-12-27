/**
 * A chat's own canvas, as capabilities the mount serves on the paths the app always used
 * (DOR-4978, spec `canvas-agent-seat` §1.6):
 *
 * | Capability                       | Path                                                        |
 * | -------------------------------- | ----------------------------------------------------------- |
 * | `sessions.list_canvas`           | `GET /api/sessions/{sessionId}/canvas`                      |
 * | `sessions.read_canvas_document`  | `GET /api/sessions/{sessionId}/canvas/{documentId}`         |
 * | `sessions.open_canvas_document`  | `POST /api/sessions/{sessionId}/canvas`                     |
 * | `sessions.update_canvas_document`| `PATCH /api/sessions/{sessionId}/canvas/{documentId}`       |
 * | `sessions.close_canvas_document` | `DELETE /api/sessions/{sessionId}/canvas/{documentId}`      |
 * | `sessions.set_canvas_editing`    | `POST /api/sessions/{sessionId}/canvas/{documentId}/editing`|
 *
 * ## Who may call them, and what is asked first
 *
 * A chat belongs to one person, so there is no membership to check: a caller that is not a person
 * is refused `person_only`. An agent works on its own canvas through `control_ui` and
 * `read_canvas_document`, neither of which can name a chat that is not its own.
 *
 * Each asks, in the hand routes' order: whether the caller may read the chat at all
 * (`http.sessionReadGuard`), the input (`roomCaller: 'after-input'`), who the caller is, under the
 * name the member directory knows these routes by (`session-canvas`), then the person check, then
 * whether this server has a canvas. The three that take a body check the chat id in the handler,
 * after the body, so a body that cannot be read is what a caller hears first.
 *
 * The network reached all six, so the four writes declare `handler-rules`, with no rule of their
 * own (`http/hand-routes/network-reach.baseline.json`). No MCP surface.
 *
 * ## The chat id is whatever the window knows the chat as
 *
 * These do not wait for the canonical one. A canvas opened on a brand-new chat lands under the
 * request's id, and the rekey listener in `services/canvas/index.ts` moves the whole scope when
 * the runtime renames the chat in its first turn.
 *
 * The work runs on the computer side and is wired in by the session routes
 * ({@link setChatCanvasControl}), so this front-door module imports no canvas or session code.
 *
 * @module services/core/runtime-doors/chat-canvas/chat-canvas-capabilities
 */
import { z } from 'zod';
import { APP_WIDGET_REFUSAL } from '@dorkos/shared/app-widget-actions';
import {
  CanvasDocumentListResponseSchema,
  CanvasDocumentSchema,
  CanvasEditingRequestSchema,
  CanvasEditingResponseSchema,
  OpenCanvasDocumentRequestSchema,
  UpdateCanvasDocumentRequestSchema,
  type CanvasDocument,
  type CanvasEditingResponse,
  type OpenCanvasDocumentRequest,
  type UpdateCanvasDocumentRequest,
} from '@dorkos/shared/room-schemas';
import type { HttpSurface } from '@dorkos/shared/capabilities';

import {
  defineCapability,
  ownRefusals,
  type CapabilityToolError,
} from '../../capabilities/capability-definition.js';
import type { CapabilityHandlerContext } from '../../capabilities/index.js';

/** What a person opens on their chat's canvas, and the app that asked for it, if one did. */
type OpenChatCanvasDocument = OpenCanvasDocumentRequest & {
  openedBy?: { extensionId: string } | undefined;
};

/** What the canvas doors ask this computer: the hand routes' bodies. */
export interface ChatCanvasControl {
  /** Whether this server has a canvas at all. */
  available(): boolean;
  /**
   * Everything on the chat's canvas, pinned first, then most recently active.
   *
   * @param chatId - A chat id that parsed.
   */
  list(chatId: string): CanvasDocument[];
  /**
   * One document, or `null` when this chat holds none by that id.
   *
   * @param chatId - A chat id that parsed.
   * @param documentId - The document.
   */
  read(chatId: string, documentId: string): CanvasDocument | null;
  /**
   * Put a document on the canvas as the person, or say why not. Throws the canvas's own refusal
   * (a `RoomError`) for a document somebody is editing.
   *
   * @param chatId - A chat id that parsed.
   * @param request - What to open.
   */
  open(
    chatId: string,
    request: OpenChatCanvasDocument
  ): Promise<CanvasDocument | 'unknown-chat' | 'app-not-running' | 'app-widget'>;
  /**
   * Change a document's content, then its pin, then its place in the order: each only when named.
   * Throws the canvas's own refusal.
   *
   * @param chatId - A chat id that parsed.
   * @param documentId - The document.
   * @param change - What to change.
   */
  update(chatId: string, documentId: string, change: UpdateCanvasDocumentRequest): CanvasDocument;
  /**
   * Take a document off the canvas. Throws the canvas's own refusal.
   *
   * @param chatId - A chat id that parsed.
   * @param documentId - The document.
   */
  close(chatId: string, documentId: string): void;
  /**
   * Hold a document for editing, or let it go. Throws the canvas's own refusal.
   *
   * @param chatId - A chat id that parsed.
   * @param documentId - The document.
   * @param editing - Whether the person is editing.
   */
  setEditing(chatId: string, documentId: string, editing: boolean): CanvasEditingResponse;
}

/** Set by the session routes; absent, every call says this server has no canvas. */
let control: ChatCanvasControl | undefined;

/**
 * Teach the canvas doors where to act.
 *
 * @param next - The doors' work; `undefined` leaves every call answering that there is no canvas.
 */
export function setChatCanvasControl(next: ChatCanvasControl | undefined): void {
  control = next;
}

/** What every canvas door refuses, as its hand route said it. */
const COMMON = {
  CHAT_CANVAS_PERSON_ONLY: {
    status: 403,
    code: 'person_only',
    detail: 'A chat’s canvas is the person’s own.',
    when: 'the caller is an agent',
  },
  CHAT_CANVAS_UNAVAILABLE: {
    status: 503,
    code: 'temporarily_unavailable',
    detail: 'The canvas isn’t available on this server.',
    when: 'this server has no canvas',
  },
} as const;

/** A chat id that is not one, checked after the body by the doors that take one. */
const BAD_CHAT_ID = {
  CHAT_CANVAS_ID_INVALID: {
    status: 400,
    code: 'invalid_request',
    detail: 'That chat id isn’t valid.',
    when: 'the body is not a valid request, or the chat id is not valid',
  },
} as const;

/** The refusals of a door that answers for one document. */
const documentRefusals = ownRefusals({
  ...COMMON,
  CHAT_CANVAS_DOCUMENT_NOT_FOUND: {
    status: 404,
    code: 'not_found',
    detail: 'No such document on this canvas',
    when: 'no such document on this chat’s canvas, or one from another chat',
  },
});
const listRefusals = ownRefusals(COMMON);
const bodyRefusals = ownRefusals({ ...COMMON, ...BAD_CHAT_ID });
const openRefusals = ownRefusals({
  ...COMMON,
  ...BAD_CHAT_ID,
  CHAT_CANVAS_CHAT_NOT_FOUND: {
    status: 404,
    code: 'session_not_found',
    detail: 'That chat wasn’t found.',
    when: 'this server knows no chat by that id',
  },
  CHAT_CANVAS_APP_NOT_RUNNING: {
    status: 400,
    code: 'invalid_request',
    detail: 'No app with that id is running here.',
    when: 'the app named as opening it is not running here',
  },
  CHAT_CANVAS_APP_WIDGET: {
    status: 400,
    code: 'invalid_request',
    detail: APP_WIDGET_REFUSAL,
    when: 'a widget an app opens may only link out',
  },
});

/**
 * The work, for a person, on a server that has a canvas: the hand routes' two last checks.
 *
 * @param context - Who calls, as the room routes' caller resolved them.
 * @param refuse - The door's own refusals.
 */
function canvasFor(
  context: CapabilityHandlerContext,
  refuse: (key: keyof typeof COMMON) => CapabilityToolError
): ChatCanvasControl {
  // Absent only off the two HTTP doors, which the registry refuses first; never read as a person.
  if (context.roomCaller?.author.kind !== 'human') throw refuse('CHAT_CANVAS_PERSON_ONLY');
  if (!control?.available()) throw refuse('CHAT_CANVAS_UNAVAILABLE');
  return control;
}

/** UUIDs, as `parseSessionId` (`lib/route-utils.ts`) accepts them for the hand routes. */
const UUID = z.string().uuid();
const CHAT = 'The chat, by its session id.';
const DOCUMENT = 'The document on that chat’s canvas, by its id.';

/** A chat id as the path carries it: checked by the handler, after the body. */
const chatIdAsSent = z.string().describe(CHAT);
const documentId = z.string().describe(DOCUMENT);
/** The chat alone, or with a document: no body, so a bad chat id is refused with the input. */
const ChatInput = z.object({ sessionId: UUID.describe(CHAT) });
const DocumentInput = ChatInput.extend({ documentId });

/** Refuse a chat id that is not one, once the body was read. */
function requireChatId(sessionId: string): void {
  if (!UUID.safeParse(sessionId).success) throw bodyRefusals.refuse('CHAT_CANVAS_ID_INVALID');
}

/** What every canvas door declares: the read guard first, then the input, then who is calling. */
const ASKS = {
  sessionReadGuard: 'sessionId',
  roomCaller: 'after-input',
  roomCallerDoor: 'session-canvas',
} as const satisfies Partial<HttpSurface>;

/** What the doors with no body tell a bad chat id, or by id a call naming no document. */
const NO_CHAT = { detail: 'That chat id isn’t valid.' } as const;
const NO_DOCUMENT = {
  detail: 'Say which document, by its id.',
  fields: { sessionId: 'That chat id isn’t valid.' },
} as const;

const BAD_INPUT = { 400: { description: '`invalid_request`: the chat id is not valid.' } };
const BEING_EDITED = '`conflict`: somebody is editing the document this would change.';

/** Why these doors need no permission area. */
const AREA = { area: null, areaNote: 'the person’s own chat; an agent is refused' } as const;

/**
 * What the person opens. The window may mark it as opened for an app (DOR-3293): only this door
 * takes the mark, and every later write clears it. The id must name an app whose screens run now.
 */
const OpenInput = z.object({ sessionId: chatIdAsSent }).extend({
  ...OpenCanvasDocumentRequestSchema.shape,
  openedBy: z
    .object({
      extensionId: z
        .string()
        .regex(/^[a-z0-9][a-z0-9-]*$/)
        .max(120),
    })
    .strict()
    .optional()
    .describe('The running app this was opened for, when a window opened it for one.'),
});

/** A chat's canvas on the capability mount. */
export const chatCanvasCapabilities = [
  defineCapability({
    id: 'sessions.list_canvas',
    title: 'Read everything on a chat’s canvas',
    description:
      'The documents open in the chat’s right panel, pinned first, then most recently active: the same table on every device you open the chat on. **The stream is how an app stays current, not this read**: a newly opened stream of the chat’s events carries the whole canvas in its snapshot, and every later change arrives as a `canvas` event. People only.',
    tier: 'observe',
    ...AREA,
    input: ChatInput,
    output: CanvasDocumentListResponseSchema,
    surfaces: {
      http: {
        method: 'get',
        path: '/api/sessions/{sessionId}/canvas',
        stability: 'stable',
        ...ASKS,
        inputRefusal: NO_CHAT,
      },
    },
    httpErrors: { ...BAD_INPUT, ...listRefusals.httpErrors },
    invoke: async (_deps, input, context) => ({
      documents: canvasFor(context, listRefusals.refuse).list(input.sessionId),
    }),
  }),
  defineCapability({
    id: 'sessions.read_canvas_document',
    title: 'Read one document on a chat’s canvas',
    description:
      'One document, content included. A document id from another chat answers exactly as one that never existed, so an id is never a way to read across chats. People only.',
    tier: 'observe',
    ...AREA,
    input: DocumentInput,
    output: CanvasDocumentSchema,
    surfaces: {
      http: {
        method: 'get',
        path: '/api/sessions/{sessionId}/canvas/{documentId}',
        stability: 'stable',
        ...ASKS,
        inputRefusal: NO_DOCUMENT,
      },
    },
    httpErrors: { ...BAD_INPUT, ...documentRefusals.httpErrors },
    invoke: async (_deps, input, context) => {
      const canvas = canvasFor(context, documentRefusals.refuse);
      const document = canvas.read(input.sessionId, input.documentId);
      if (!document) throw documentRefusals.refuse('CHAT_CANVAS_DOCUMENT_NOT_FOUND');
      return document;
    },
  }),
  defineCapability({
    id: 'sessions.open_canvas_document',
    title: 'Put something on a chat’s canvas',
    description:
      'Opening something already on the canvas (the same file path or URL) refreshes that document rather than adding a second tab beside it, so two windows of one chat land on one document. `json` and `widget` have no such identity, so every open of one is a fresh document. Past twelve unpinned documents the least recently active is dropped, and every window is told. People only.',
    tier: 'act',
    ...AREA,
    input: OpenInput,
    output: CanvasDocumentSchema,
    surfaces: {
      http: {
        method: 'post',
        path: '/api/sessions/{sessionId}/canvas',
        success: 201,
        stability: 'stable',
        ...ASKS,
      },
    },
    httpErrors: { ...openRefusals.httpErrors, 409: { description: BEING_EDITED } },
    network: 'handler-rules',
    invoke: async (_deps, { sessionId, ...request }, context) => {
      requireChatId(sessionId);
      const opened = await canvasFor(context, openRefusals.refuse).open(sessionId, request);
      if (opened === 'unknown-chat') throw openRefusals.refuse('CHAT_CANVAS_CHAT_NOT_FOUND');
      if (opened === 'app-not-running') throw openRefusals.refuse('CHAT_CANVAS_APP_NOT_RUNNING');
      if (opened === 'app-widget') throw openRefusals.refuse('CHAT_CANVAS_APP_WIDGET');
      return opened;
    },
  }),
  defineCapability({
    id: 'sessions.update_canvas_document',
    title: 'Change one document on a chat’s canvas',
    description:
      'Three independent changes, any of which may be left out: replace what the document shows, pin or unpin it, and move it to the front of the list. People only.',
    tier: 'act',
    ...AREA,
    input: z
      .object({ sessionId: chatIdAsSent, documentId })
      .extend(UpdateCanvasDocumentRequestSchema.shape),
    output: CanvasDocumentSchema,
    surfaces: {
      http: {
        method: 'patch',
        path: '/api/sessions/{sessionId}/canvas/{documentId}',
        stability: 'stable',
        ...ASKS,
      },
    },
    httpErrors: {
      ...bodyRefusals.httpErrors,
      404: { description: '`not_found`: no such document on this chat’s canvas.' },
      409: { description: BEING_EDITED },
    },
    network: 'handler-rules',
    invoke: async (_deps, { sessionId, documentId: id, ...change }, context) => {
      requireChatId(sessionId);
      return canvasFor(context, bodyRefusals.refuse).update(sessionId, id, change);
    },
  }),
  defineCapability({
    id: 'sessions.close_canvas_document',
    title: 'Take a document off a chat’s canvas',
    description:
      'The document is deleted and every window is told to drop it, unless a save of its file is unresolved. An unresolved save refuses the close, so the document stays for the save to settle. Putting back a tab that closed early does not bring back a lost draft or a pending request. People only.',
    tier: 'act',
    ...AREA,
    input: DocumentInput,
    output: z.null(),
    surfaces: {
      http: {
        method: 'delete',
        path: '/api/sessions/{sessionId}/canvas/{documentId}',
        success: 204,
        stability: 'stable',
        ...ASKS,
        inputRefusal: NO_DOCUMENT,
      },
    },
    httpErrors: {
      ...BAD_INPUT,
      ...listRefusals.httpErrors,
      404: { description: '`not_found`: no such document on this chat’s canvas.' },
      409: {
        description:
          '`conflict`, with `recoveryCode: "DOC_SAVE_RECOVERY_REQUIRED"`: a save of its file must settle first; the document stays open.',
      },
    },
    network: 'handler-rules',
    invoke: async (_deps, input, context) => {
      canvasFor(context, listRefusals.refuse).close(input.sessionId, input.documentId);
      return null;
    },
  }),
  defineCapability({
    id: 'sessions.set_canvas_editing',
    title: 'Say you are editing a canvas document, or that you have stopped',
    description:
      'While you hold this, the agent’s change to the same document is held rather than applied, and the agent is told it was held. Refresh it about every fifteen seconds while an editor is focused; it lapses on its own about forty-five seconds after the last refresh, so a browser that crashed mid-edit cannot leave a document nobody can touch. People only.',
    tier: 'act',
    ...AREA,
    input: z
      .object({ sessionId: chatIdAsSent, documentId })
      .extend(CanvasEditingRequestSchema.shape),
    output: CanvasEditingResponseSchema,
    surfaces: {
      http: {
        method: 'post',
        path: '/api/sessions/{sessionId}/canvas/{documentId}/editing',
        stability: 'stable',
        ...ASKS,
      },
    },
    httpErrors: {
      ...bodyRefusals.httpErrors,
      404: { description: '`not_found`: no such document on this chat’s canvas.' },
    },
    network: 'handler-rules',
    invoke: async (_deps, input, context) => {
      requireChatId(input.sessionId);
      const canvas = canvasFor(context, bodyRefusals.refuse);
      return canvas.setEditing(input.sessionId, input.documentId, input.editing);
    },
  }),
];

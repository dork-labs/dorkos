/**
 * The chat box's launch details, as plain data on the turn port (spec
 * `turns-survive-restarts` §3.8, T6c, DOR-5510): what `POST
 * /api/sessions/:id/messages` hands the launch path beside the words, which
 * the port had no field for. One group, `chatBox`, on both faces' inputs.
 *
 * The computer face takes it only on `interactive` and `agent-launch`, and
 * only on a run's first attempt. Inside it, `trusted: true` and
 * `personSource` are the person's alone (`interactive`), and a `window` is
 * never one of the ids DorkOS writes itself ({@link isDorkosWindowId}).
 *
 * Also here: the list of every lock identity DorkOS writes for its own callers,
 * so a caller can never present one as its window.
 *
 * @module shared/turn-chat-box
 */
import { z } from 'zod';
import { CHAT_CLIENT_PREFIX } from './chat-client-id.js';
import { EXTENSION_CLIENT_PREFIX } from './extension-id.js';
import { MessageDispositionSchema, PackageCommandRequestSchema } from './schemas.js';
import { RELAY_CLIENT_PREFIX } from './session-relay.js';

/**
 * Every prefix of a lock identity DorkOS writes for a caller of its own: the
 * port's, the relay's, a chat's, a mini app's, the heartbeat's, the runtime's
 * own hold, a private message's source, an MCP sign-in's resume and an
 * approval's verdict. A test fails when a caller writes an id that is on
 * neither this list nor {@link DORKOS_WINDOW_IDS}.
 */
export const DORKOS_WINDOW_ID_PREFIXES: readonly string[] = [
  'turn-port:',
  RELAY_CLIENT_PREFIX,
  CHAT_CLIENT_PREFIX,
  EXTENSION_CLIENT_PREFIX,
  'heartbeat:',
  'runtime:',
  'system:',
  'dorkos:',
  'mcp-signin-',
  'approval-verdict-',
];

/** Every fixed lock identity a DorkOS caller of its own uses. */
export const DORKOS_WINDOW_IDS: readonly string[] = [
  'todos',
  // Rooms' turns before T10b-2; queue rows earlier builds wrote still carry it.
  'dorkos-room',
  'local-browser-hand-back',
  'background-work-wake',
  'account-resume',
  'account-handoff',
];

/**
 * Whether an id is one DorkOS writes itself, so no window may present it: a
 * window that did would be read as that caller (a chat's message, a mini
 * app's, a beat) by the dispatcher.
 *
 * @param id - The id a window presented.
 */
export function isDorkosWindowId(id: string): boolean {
  return DORKOS_WINDOW_IDS.includes(id) || DORKOS_WINDOW_ID_PREFIXES.some((p) => id.startsWith(p));
}

/**
 * A room seat's pending birth, as the room's store recorded it: the exact seat
 * generation a first write consumes (DOR-1692). `delivery: 'person-http'` only
 * once the ordinary HTTP route has checked a person, as a person-chat birth is.
 */
export const RoomSeatSourceSchema = z.strictObject({
  kind: z.literal('room-seat'),
  allocationCreatedAt: z.string(),
  roomId: z.string(),
  authorId: z.string(),
  agentPath: z.string(),
  seatCreatedAt: z.string(),
  delivery: z.literal('person-http').optional(),
});

/** A room seat's pending birth. See {@link RoomSeatSourceSchema}. */
export type RoomSeatSource = z.infer<typeof RoomSeatSourceSchema>;

/**
 * A person's chat source as the route prepared it (the launch path's
 * `ChatBirthSource`): the birth context of a chat started from a saved
 * folder or an agent, the stored draft, with every column as stored, nulls
 * included, or the room seat a person is opening for the first time.
 * A claim the launch path's own write compares with the stored row, never an
 * instruction.
 */
export const ChatBoxPersonSourceSchema = z.union([
  z.strictObject({
    birth: z.discriminatedUnion('kind', [
      z.strictObject({
        kind: z.literal('person-location'),
        allocationCreatedAt: z.string(),
        sessionId: z.string(),
        ownerId: z.string(),
        locationId: z.string(),
        cwd: z.string(),
        sourceCreatedAt: z.string().optional(),
      }),
      z.strictObject({
        kind: z.literal('person-agent'),
        allocationCreatedAt: z.string(),
        sessionId: z.string(),
        ownerId: z.string(),
        registeredAgentId: z.string(),
        recordedRegisteredPath: z.string(),
        sourceCreatedAt: z.string(),
      }),
    ]),
  }),
  z.strictObject({
    draft: z.discriminatedUnion('sourceKind', [
      z.strictObject({
        sessionId: z.string(),
        ownerId: z.string(),
        sourceKind: z.literal('person-location'),
        locationId: z.string(),
        registeredAgentId: z.string().nullable(),
        sourcePath: z.string(),
        sourceCreatedAt: z.string(),
      }),
      z.strictObject({
        sessionId: z.string(),
        ownerId: z.string(),
        sourceKind: z.literal('person-agent'),
        locationId: z.string().nullable(),
        registeredAgentId: z.string(),
        sourcePath: z.string(),
        sourceCreatedAt: z.string(),
      }),
    ]),
  }),
  z.strictObject({ roomSeat: RoomSeatSourceSchema }),
]);

/** A person's chat source. See {@link ChatBoxPersonSourceSchema}. */
export type ChatBoxPersonSource = z.infer<typeof ChatBoxPersonSourceSchema>;

/**
 * The chat box's launch details (spec §3.8):
 *
 * - `window`: the sending window's id (`X-Client-Id`, or the one the route
 *   mints), the dispatcher's lock identity for this turn. DorkOS reads nothing
 *   into it, and refuses one on its own list ({@link isDorkosWindowId}).
 * - `disposition`: `queue`, `steer` or `stage`, as asked.
 * - `messageId`: the id the route mints for the message, a UUID as the
 *   receipt has always carried: its queue row's id. The run keeps it as its
 *   queue row (`queue_message_id`); the run's own id stays a ULID.
 * - `clientContext`: the client's context signals (`ClientContextSchema`),
 *   as JSON text: the schema is open and lazy, so it crosses as the text the
 *   route parsed, and the computer face parses it again.
 * - `workspace`: the workspace the message names, and who asked for it, as
 *   the route read it (`workspaceCallerOf`). `trusted: true` only on a
 *   person's own turn.
 * - `personSource`: the person's chat source, only on a person's own turn.
 * - `packageCommand`: the installed command the person's message names
 *   (`PackageCommandRequestSchema`), only on a person's own turn, never its
 *   text. Every other door refuses it, as it refuses `personSource`.
 */
export const ChatBoxSchema = z.strictObject({
  window: z.string().min(1),
  messageId: z.string().uuid().optional(),
  /** A person explicitly starting a chat, including their choice of default account. */
  create: z.literal(true).optional(),
  disposition: MessageDispositionSchema.optional(),
  clientContext: z.string().min(2).optional(),
  workspace: z
    .strictObject({
      key: z.string().min(1),
      provider: z.enum(['worktree', 'clone']).optional(),
      caller: z.strictObject({
        trusted: z.boolean(),
        requestedBy: z.string().optional(),
      }),
    })
    .optional(),
  personSource: ChatBoxPersonSourceSchema.optional(),
  packageCommand: PackageCommandRequestSchema.optional(),
});

/** The chat box's launch details. See {@link ChatBoxSchema}. */
export type ChatBox = z.infer<typeof ChatBoxSchema>;

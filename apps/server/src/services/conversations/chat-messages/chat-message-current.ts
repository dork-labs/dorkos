/**
 * The chat-message service wired at boot, for callers outside the composition
 * root (heartbeats, `session_start`).
 *
 * @module services/conversations/chat-messages/chat-message-current
 */
import type { ChatReportBack } from './chat-report-back.js';
import type { RoomSeatReports } from '../../rooms/handoff/seat-report.js';
import type { ChatMessageService } from './chat-message-service.js';
import { getChatMessageStore } from './chat-message-store.js';

let current: ChatMessageService | undefined;

/**
 * Wire the service at boot (or clear it in a test).
 *
 * @param service - The service, or undefined.
 */
export function setChatMessageService(service: ChatMessageService | undefined): void {
  current = service;
}

/** The wired service, or undefined before boot. */
export function getChatMessageService(): ChatMessageService | undefined {
  return current;
}

/** What report-back asks of the rooms: whether a chat is a seat, and a report into one. */
export type RoomSeatReportsPort = Pick<RoomSeatReports, 'seatOf' | 'holdsSeat' | 'deliver'>;

let seatReports: RoomSeatReportsPort | undefined;

/**
 * Wire the rooms' seat reports at boot (or clear them in a test), so a spin-off
 * started from a room's seat reports back into it (DOR-3488).
 *
 * @param port - The room service's seat reports, or undefined.
 * @internal Exported for testing.
 */
export function setRoomSeatReports(port: RoomSeatReportsPort | undefined): void {
  seatReports = port;
}

/** The wired seat reports, or undefined before the rooms boot. */
export function getRoomSeatReports(): RoomSeatReportsPort | undefined {
  return seatReports;
}

/** Private peer-seat route, composed once its receipt store and rooms both exist. */
let seatMessageFactory:
  import('../../rooms/handoff/seat-message-types.js').RoomSeatMessageFactory | undefined;
let seatMessages:
  import('../../rooms/handoff/seat-message-types.js').RoomSeatMessagesPort | undefined;
let seatMessageStore: import('./chat-message-store.js').ChatMessageStore | undefined;
let seatMessageEmit: ((sessionId: string) => void) | undefined;
let seatLifetime: object | undefined;

/**
 * Dispose the current peer route coherently; stale lifetime owners cannot dispose a successor.
 *
 * @internal Exported for testing.
 */
export function disposeRoomSeatMessages(expected?: object): void {
  if (expected && expected !== seatLifetime) return;
  const previous = seatMessages;
  seatMessages = undefined;
  seatMessageStore = undefined;
  seatMessageEmit = undefined;
  seatMessageFactory = undefined;
  seatLifetime = undefined;
  previous?.stop();
}

/**
 * Register the rooms-owned private route factory before serving chat tools.
 *
 * @internal Exported for testing.
 */
export function setRoomSeatMessageFactory(factory: typeof seatMessageFactory): void {
  if (!factory) {
    disposeRoomSeatMessages();
    return;
  }
  seatMessages?.stop();
  seatMessages = undefined;
  seatMessageFactory = factory;
  if (seatMessageStore && seatMessageEmit) getRoomSeatMessages(seatMessageStore, seatMessageEmit);
}

/** Recover interrupted rows as soon as both halves are wired, in either boot order. */
function getRoomSeatMessages(
  store: import('./chat-message-store.js').ChatMessageStore,
  emit: (sessionId: string) => void
): import('../../rooms/handoff/seat-message-types.js').RoomSeatMessagesPort | undefined {
  if (seatMessageStore && seatMessageStore !== store) {
    seatMessages?.stop();
    seatMessages = undefined;
  }
  seatLifetime ??= {};
  seatMessageStore = store;
  seatMessageEmit = emit;
  return (seatMessages ??= seatMessageFactory?.(store, emit));
}

/** Bind one chat service to its own route lifetime, not a mutable global getter at shutdown. */
export function wireRoomSeatMessageLifetime(
  store: import('./chat-message-store.js').ChatMessageStore,
  emit: (sessionId: string) => void
): {
  get: () => import('../../rooms/handoff/seat-message-types.js').RoomSeatMessagesPort | undefined;
  stop: () => void;
} {
  seatMessages?.stop();
  seatMessages = undefined;
  const token = {};
  seatLifetime = token;
  getRoomSeatMessages(store, emit);
  return {
    get: () => (seatLifetime === token ? getRoomSeatMessages(store, emit) : undefined),
    stop: () => disposeRoomSeatMessages(token),
  };
}

/** Wire both distinct seat routes from the room composition root without growing its façade. */
export function setRoomSeatRoutes(
  service: Pick<
    import('../../rooms/room-service.js').RoomService,
    'handoffs' | 'createSeatMessages'
  >
): void {
  setRoomSeatReports(service.handoffs.reports);
  setRoomSeatMessageFactory((store, emit) => service.createSeatMessages(store, emit));
}

/** The report producer and recovery cursor belong to the current chat-service lifetime. */
let reportBack: ChatReportBack | undefined;
/** Replace the report producer, stopping workers owned by the previous service lifetime. */
export function setChatReportBack(value: ChatReportBack | undefined): void {
  if (reportBack !== value) reportBack?.stop();
  reportBack = value;
}
/** The current report producer, if the chat service has one. */
export function getChatReportBack(): ChatReportBack | undefined {
  return reportBack;
}
/** Resume waiting reports and pending notices owned by the current service. */
export async function recoverChatReports(): Promise<void> {
  await reportBack?.recoverPending();
}
/**
 * Report to every chat that sent the message in a queue row that it was lost
 * to a restart before the chat it was sent to read it (spec
 * `turns-survive-restarts` §7.3, step 4): one report each, through the report
 * path, after the write that decided it has committed. Never rejects: a
 * report that cannot go is the report path's to retry and tell.
 *
 * @param sessionId - The chat the message was sent to.
 * @param messageId - The message, by its queue row's id.
 */
export function reportLostChatMessage(sessionId: string, messageId: string): void {
  const senders = new Set(
    (getChatMessageStore()?.listByQueueMessage(messageId) ?? []).map((row) => row.fromSessionId)
  );
  queueMicrotask(() => {
    for (const sender of senders) {
      void reportBack?.onMessageLost(sessionId, sender, messageId).catch(() => undefined);
    }
  });
}
/** Stop report workers before their database and runtime services close. */
export function stopChatReports(): void {
  setChatReportBack(undefined);
}

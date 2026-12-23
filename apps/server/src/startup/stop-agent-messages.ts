/**
 * The space half of shutdown's messaging stop (spec `computer-side-starts-alone`
 * §7.1): settle private chat receipts and cancel owned messaging waits before
 * server storage closes. `compose/space.ts` exposes it; the computer's half
 * (ending the runs) is handed in, so it still runs last whatever throws first.
 */
import { getRoomService } from '../services/rooms/index.js';
import { stopOwnerRoomWait } from '../services/rooms/service/owner-room-viewer-or-wait.js';
import type { RoomService } from '../services/rooms/room-service.js';
import { stopChatReports } from '../services/conversations/chat-messages/chat-message-current.js';
import { getChatMessageService } from '../services/conversations/chat-messages/chat-message-current.js';
import { getAgentSendService } from '../services/extensions/agent-send/agent-send.js';

/**
 * Stop both messaging owners while SQLite is still open; a late turn cannot revive a receipt.
 *
 * @param stopRuns - The computer's half (`compose/computer.ts` `stopRuns`), run last.
 */
export function stopAgentMessageServices(stopRuns: () => void): void {
  stopChatReports();
  try {
    getChatMessageService()?.stop();
  } finally {
    try {
      getAgentSendService()?.stop();
    } finally {
      // Startup can fail before rooms exist. Resolve separately so dispose failures stay visible.
      let rooms: RoomService | undefined;
      try {
        rooms = getRoomService();
      } catch {
        /* Rooms have not been registered yet. */
      }
      try {
        rooms?.dispose();
      } finally {
        try {
          // A room job waiting for the owner account is dropped with its timer (member checks G8a).
          stopOwnerRoomWait();
        } finally {
          stopRuns();
        }
      }
    }
  }
}

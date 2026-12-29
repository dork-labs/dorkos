/**
 * What a mini app's forward and room calls run through on this server (DOR-4978): rooms, Direct
 * chats and Mesh, each read at call time, as they start after the routes.
 *
 * @module routes/extension-call-doors
 */
import { getReadCursorService } from '../services/core/read-cursor-service.js';
import {
  PersonForwards,
  type PersonForwardDeps,
} from '../services/extensions/forward/person-forward.js';
import type { ExtensionCallDeps } from '../services/extensions/http-capabilities/extension-call-deps.js';
import { ExtensionRoomThreads } from '../services/extensions/rooms/extension-room-threads.js';
import { getDirectChats } from '../services/rooms/direct-chat/index.js';
import { getRoomService } from '../services/rooms/index.js';
import { auditForward, auditReply } from './mini-app-call-audit.js';

/** Room threads over the live room store. It keeps nothing, so each caller may hold its own. */
export function liveRoomThreads(): ExtensionRoomThreads {
  return new ExtensionRoomThreads({ rooms: getRoomService, cursors: getReadCursorService });
}

/** Rooms, Direct chats and Mesh, for forwards. */
function liveForwardDeps(mesh: PersonForwardDeps['mesh']): PersonForwardDeps {
  return {
    rooms: () => {
      try {
        return getRoomService();
      } catch {
        return undefined;
      }
    },
    directChats: () => getDirectChats() ?? undefined,
    mesh,
  };
}

/**
 * The deps of a mini app's calls. Build it once per server: the forward service keeps the comments
 * waiting for the person's Allow.
 *
 * @param mesh - Mesh, when it is running: the agent a mini app forwards to.
 */
export function extensionCallDoorDeps(mesh: PersonForwardDeps['mesh']): {
  extensionCallDeps: ExtensionCallDeps;
} {
  return {
    extensionCallDeps: {
      forwards: new PersonForwards(liveForwardDeps(mesh)),
      threads: liveRoomThreads(),
      isIn: (roomId, viewer) => {
        try {
          getRoomService().requireMembership(roomId, viewer);
          return true;
        } catch {
          return false;
        }
      },
      audit: { forward: auditForward, reply: auditReply },
    },
  };
}

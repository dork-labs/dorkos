/**
 * What the space side hands the computer side's read surfaces at startup
 * (spec `computer-side-starts-alone` §5.12, I7's resolvers).
 *
 * Each surface on the computer side produces its list or stream unfiltered
 * and reads who may see it, and what only the space side holds, through a
 * slot it owns. This step fills those slots from the space side's own rules,
 * the way `setQueuedChatView` is filled. Each slot's unset answer is
 * fail-closed (the operator alone hears, nothing is read, nothing moves), so a
 * surface used before this runs shows less, never more.
 *
 * @module startup/space-views
 */
import { isPersonPrincipal } from '../lib/caller-principal.js';
import { operatorAudience } from '../services/notifications/notification-entitlement.js';
import { projectRegistry } from '../services/projects/project-registry.js';
import { setSessionListSpaceView } from '../services/session/catalog/session-list-space-view.js';
import { setChatRowsPort } from '../services/session/chat-rows/chat-rows-port.js';
import { computerChatRows } from '../services/conversations/chat-messages/computer-chat-rows.js';
import type { ChatMessageStore } from '../services/conversations/chat-messages/chat-message-store.js';
import type { Db } from '@dorkos/db';
import { setChatRekeySettled } from '../services/session/origin/rekey-moves.js';
import {
  chatRekeySettle,
  createChatRekey,
  type ChatRekeyDeps,
} from '../services/conversations/chat-origin/chat-rekey.js';
import { deliverSessionStream } from '../services/core/streams/screen/session-stream-delivery.js';
import {
  agentSyncServer,
  homeRefusalRun,
  watchSessionRelaySwitch,
  wireSessionRelay,
  type SessionRelayWiring,
} from '../services/core/session-relay/index.js';
import { remoteAccessOn } from '../middleware/remote-access-switch.js';
import {
  getRunRecord,
  handOverTurn,
  recordStopReceipt,
  recordStopRequest,
  type StopRequestRef,
} from '../services/runs/index.js';
import { setRecordPorts } from '../services/runs/records/index.js';
import { RequiredRoomLaunchStore } from '../services/rooms/reseat/required-launch-store.js';
import { moveRunSessions } from '../services/tasks/session/active-run-sessions.js';
import { moveBeatChats } from '../services/heartbeats/heartbeat-store.js';
import { runtimeRegistry } from '../services/core/runtime-registry.js';
import { computerReport } from '../services/core/session-relay/wire-clients/computer-report.js';

/**
 * Hand the session-list stream who may hear about each session, and which
 * project a folder belongs to.
 *
 * Every person, about every session: on this computer every caller that is not
 * an agent reads as its owner, who reads every chat (`routes/audit-reader.ts`),
 * and only a person reads the stream (DOR-4986). Anything else is refused, so
 * the rule stays closed if another kind of reader ever reaches it.
 */
export function wireSessionListSpaceView(): void {
  setSessionListSpaceView({
    audience: () => isPersonPrincipal,
    projectOf: (cwd) => projectRegistry.peek(cwd),
  });
}

/**
 * Hand the computer side its view of the chat-message rows: a rekey carries
 * them, and a Claude Code history reads the stops other chats made.
 *
 * @param store - The chat-message store startup just wired.
 */
export function wireChatRowsPort(store: ChatMessageStore): void {
  setChatRowsPort(computerChatRows(store));
}

/**
 * Hand the record writers the space side's re-key: a chat's `chat_rekeyed`
 * record moves who started it, its touches, and a task run's or beat's chat
 * (DOR-3703), decided from the space's own data. A required rekey's moves join
 * the computer's own transaction and settle with it, which only this Mac's
 * composition can do, so the settle is registered here and nowhere else.
 *
 * @param db - The DorkOS database, the same one the computer's rekey writes.
 */
export function wireChatRekey(db: Db): void {
  setRecordPorts({ chatRekeyed: createChatRekey(db, chatRekeyDeps()) });
  setChatRekeySettled(chatRekeySettle);
}

/**
 * The space's reads and moves the re-key writer takes from other domains: the
 * required launch that holds a chat, and a task run's and a beat's rows.
 */
export function chatRekeyDeps(): ChatRekeyDeps {
  return {
    requiredLaunchOf: (tx, chatId) => new RequiredRoomLaunchStore(tx).forSession(chatId),
    moveScheduledChats: (tx, fromId, toId) => {
      moveRunSessions(tx, fromId, toId);
      moveBeatChats(tx, fromId, toId);
    },
  };
}

/**
 * Wire the session relay: the owner's own DorkOS on the web is answered with
 * the same origin lookups and room port the session routes use, so a room
 * turn, a task run or a beat reads the same there as here (spec
 * `everything-is-a-space` B2), read per request and never copied. The space
 * side hands it the session stream and who may hear its presence. Switching
 * Chat from the web off closes a live relay at once.
 *
 * The agents' copies read the same runtimes the status names, and this
 * computer's default, for the launch facts (`agents.sync.launch`, W11 PR2).
 *
 * @param pieces - Mesh and the origin lookups.
 */
export function wireSessionRelayStep(
  pieces: Pick<SessionRelayWiring, 'meshCore' | 'origins'>
): void {
  const runtimeTypes = () => runtimeRegistry.listRuntimes().map((runtime) => runtime.type);
  agentSyncServer().useRuntimes({
    registered: runtimeTypes,
    defaultType: () => runtimeRegistry.getDefaultType(),
  });
  wireSessionRelay({
    ...pieces,
    handOverTurn,
    // A Stop from the web is written on the run, as the Stop button's is (DOR-5015), a
    // run still starting included: change the two together or not at all.
    recordStop: {
      request: (sessionId) => recordStopRequest(sessionId, { via: 'stop' }),
      receipt: (request, receipt) =>
        recordStopReceipt(request as StopRequestRef | undefined, receipt),
    },
    remoteAccessOn,
    deliverSessionStream,
    ownerAudience: operatorAudience,
    report: computerReport({
      refusals: homeRefusalRun(),
      bootId: () => getRunRecord()?.store.epoch,
      runtimeTypes,
      facts: () => agentSyncServer().facts(),
    }),
  });
  watchSessionRelaySwitch();
}

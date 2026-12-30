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
import { computerKitRunner, kitToolIdOf } from './steps/capability-wiring/kit-wiring.js';
import { isPersonPrincipal } from '../lib/caller-principal.js';
import { operatorAudience } from '../services/notifications/notification-entitlement.js';
import { projectRegistry } from '../services/projects/project-registry.js';
import { setSessionListSpaceView } from '../services/session/catalog/session-list-space-view.js';
import { setChatRowsPort } from '../services/session/chat-rows/chat-rows-port.js';
import { computerChatRows } from '../services/conversations/chat-messages/computer-chat-rows.js';
import type { ChatMessageStore } from '../services/conversations/chat-messages/chat-message-store.js';
import type { Db } from '@dorkos/db';
import { chatRekeySettled, setChatRekeySettled } from '../services/session/origin/rekey-moves.js';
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
import { endChatsUnder } from '../services/core/session-relay/runner-lease/end-chats.js';
import { remoteAccessOn } from '../middleware/remote-access-switch.js';
import { getRunRecord, handOverTurn, setQuietTurn, turnPort } from '../services/runs/index.js';
import { setRecordPorts } from '../services/runs/records/index.js';
import { stopChatTurn } from '../services/runs/intents/stop-chat-turn.js';
import { interruptChatOrStart } from '../services/session/index.js';
import { answerChatTurn } from '../services/runs/intents/answer-chat-turn.js';
import {
  createRunTurnLevels,
  type RunTurnLevels,
} from '../services/runs/turn-levels/run-turn-levels.js';
import type { RunStore } from '../services/runs/run-store.js';
import {
  createRunWireReceiver,
  createWireAsks,
  refuseRemoteAsks,
} from '../services/runs/wire-receipts/index.js';
import {
  setWireAskSink,
  setWireReportSink,
} from '../services/core/hub-relay/records-receiver/index.js';
import { RequiredRoomLaunchStore } from '../services/rooms/reseat/required-launch-store.js';
import {
  recordLateMark,
  recordReportsAhead,
  recordReportsTooOld,
  remoteFactPorts,
} from './computers/remote-fact-ports.js';
import { chatStaysOnNow } from './computers/remote-hand-over.js';
import { wireComputerReads } from './space-computers.js';
import { moveRunSessions } from '../services/tasks/session/active-run-sessions.js';
import { moveBeatChats } from '../services/heartbeats/heartbeat-store.js';
import { runtimeRegistry } from '../services/core/runtime-registry.js';
import { recordedAgentNow } from '../services/core/agent-identity/session-agent.js';
import { computerReport } from '../services/core/session-relay/wire-clients/computer-report.js';
import { isChatStartedTurn } from '../services/conversations/chat-messages/chat-started-turns.js';
import { isBeatTurn } from '../services/heartbeats/beat-turns.js';
import { watchRunLifecycle } from '../services/notifications/emitters/run-lifecycle.js';
import { knownChatCwd } from '../services/core/runtime-seam/live-runtime-cwd.js';
import { withSessionLimitStore } from '../services/session/fleet/session-limit-store.js';
import { setNoticeRuntimeOf } from '../services/session/fleet/notices/chat-notice-actor.js';

/**
 * Hand the session-list stream who may hear about each session, which
 * project a folder belongs to, and which agent each session is recorded for.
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
    agentOf: recordedAgentNow,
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

/** How often the home sweeps the receipts of other computers' reports whose time is up. */
const RECEIPT_SWEEP_MS = 60 * 60 * 1_000;

/**
 * Hand the records the space writes their space-side pieces: the re-key
 * ({@link wireChatRekey}), and the receiver for what another computer reports
 * (`records.put`, `run.fact`, step W14), which the home's channel reaches only
 * through its slot, with its receipts swept hourly.
 *
 * @param db - The DorkOS database.
 */
export function wireSpaceRecords(db: Db): void {
  wireChatRekey(db);
  const record = getRunRecord();
  if (!record) throw new Error('The run record must be wired before another computer’s reports.');
  const ports = remoteFactPorts(db, wireComputerReads(db).channelOf);
  setRecordPorts({ lateMark: recordLateMark });
  const receiver = createRunWireReceiver(db, record, ports, {
    ahead: recordReportsAhead,
    tooOld: recordReportsTooOld,
  });
  setWireReportSink(receiver);
  // Another computer's asks are answered unwired until its consent is kept apart (W19),
  // each counted with that computer's dropped reports.
  setWireAskSink(createWireAsks(db, refuseRemoteAsks(), { dropped: receiver.dropped }));
  setInterval(() => receiver.sweep(), RECEIPT_SWEEP_MS).unref();
}

/**
 * The space's reads and moves the re-key writer takes from other domains: the
 * required launch that holds a chat, and a task run's and a beat's rows.
 */
export function chatRekeyDeps(): ChatRekeyDeps {
  return {
    requiredLaunchOf: (tx, chatId) => new RequiredRoomLaunchStore(tx).forSession(chatId),
    settleRegistered: () => chatRekeySettled() === chatRekeySettle,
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
    staysOn: chatStaysOnNow,
    // A Stop from the web is written on the run, as the Stop button's is (DOR-5015), a
    // run still starting included: change the two together or not at all.
    stopTurn: (sessionId, runtime) =>
      stopChatTurn(sessionId, { via: 'stop' }, () => interruptChatOrStart(sessionId, runtime)),
    // A linked Mac's approval, once its passkey checked out (W9).
    answerTurn: answerChatTurn,
    remoteAccessOn,
    deliverSessionStream,
    ownerAudience: operatorAudience,
    report: computerReport({
      refusals: homeRefusalRun(),
      bootId: () => getRunRecord()?.store.epoch,
      runtimeTypes,
      facts: () => agentSyncServer().facts(),
    }),
    // The home's `kit.call`s run on the same kit runner its in-process calls use (W13).
    kit: { runner: computerKitRunner(), toolIdOf: kitToolIdOf },
    // The end of an agent's runner lease ends its chats here at once (W18).
    endChatsUnder: (folder, stopped) =>
      endChatsUnder(runtimeRegistry.listRuntimes(), folder, stopped),
  });
  watchSessionRelaySwitch();
}

/** The run turn-levels reader, built once per run store (security review of #5611, Should 2). */
const turnLevelReaders = new WeakMap<RunStore, RunTurnLevels>();

/** The one turn-levels reader over `store`. */
function levelsOf(store: RunStore): RunTurnLevels {
  let levels = turnLevelReaders.get(store);
  if (!levels) {
    levels = createRunTurnLevels(store);
    turnLevelReaders.set(store, levels);
  }
  return levels;
}

/**
 * Wire what a run's ending tells the person (step C13-3): the record's
 * "finished" notice stays quiet for a turn a beat or another chat's message
 * started, and for a to-do run whose end asks the person (that ask is their
 * one Inbox item for it); and run endings and re-keys raise the error, limit
 * and clear notices. A computer's `notice` record is rendered by the writer
 * port the boot registers with the others (`startup/records/record-ports.ts`).
 *
 * @param db - The DorkOS database, for where a chat runs.
 * @param todoRunAsksPerson - Whether the run a start key names is a to-do run that ends by asking
 *   the person.
 * @returns A function that stops watching.
 */
export function wireRunLifecycle(
  db: Db,
  todoRunAsksPerson: (startKey: string | null) => boolean
): () => void {
  setQuietTurn(
    (chatId, run) =>
      isChatStartedTurn(chatId) || isBeatTurn(chatId) || todoRunAsksPerson(run.startKey)
  );
  setNoticeRuntimeOf((chatId) => runtimeRegistry.getSessionBindings([chatId]).get(chatId)?.runtime);
  return watchRunLifecycle({
    watch: (hear) => {
      const port = turnPort();
      if (!port) throw new Error('The run record must be wired before the run lifecycle.');
      return port.watch(hear);
    },
    reads: {
      cwdOf: (chatId) => knownChatCwd(db, chatId),
      limitOf: (chatId) => {
        const stored = withSessionLimitStore('get', (store) => store.get(chatId));
        if (!stored) return null;
        const { accountId, window, resetsAt, since } = stored.limit;
        return { accountId, window, resetsAt, since, accountPath: stored.accountPath };
      },
      lastRunOf: (chatId) => getRunRecord()?.store.listForChat(chatId).at(-1),
      // The failed run's own frozen marks (C11-3), never the chat's now (M6).
      frozenMarksOf: (runId) => {
        const store = getRunRecord()?.store;
        return store ? levelsOf(store).of(runId)?.marks : undefined;
      },
    },
  });
}

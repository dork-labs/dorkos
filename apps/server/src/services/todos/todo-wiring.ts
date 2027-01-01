/**
 * Boot wiring for to-dos (spec `heartbeats` §12): the service, its due
 * timers rebuilt from the table, what the HTTP routes read, and the capability deps, so
 * the server's entry file holds one call instead of the whole assembly.
 *
 * @module services/todos/todo-wiring
 */
import type { Db, TodoRow } from '@dorkos/db';
import type { MeshCore } from '@dorkos/mesh';
import type { CapabilityDeps, CapabilityRequestFacts } from '../core/capabilities/index.js';
import { ownerAccountExists } from '../core/auth/gate-policy.js';
import { TodoPromiseService } from './todo-promise-service.js';
import { TodoPromiseStore } from './todo-promise-store.js';
import { rowCarriesOutsideWords } from './todo-authority.js';
import { TodoService } from './todo-service.js';
import { TodoStore } from './todo-store.js';
import { TodoTurns, type TodoTurnsDeps } from './todo-turns.js';
import { todoTurnSeams, type TodoTurnSeamDeps } from './todo-turn-wiring.js';
import { agentInRoom, readTodoSourceFacts } from './todo-source.js';
import { logger } from '../../lib/logger.js';
import { getNotificationService, notify } from '../notifications/notification-service.js';
import { getChatMessageService } from '../conversations/chat-messages/chat-message-current.js';
import { createTodoRecipientNotice } from './notice/todo-recipient-notice.js';
import { TodoConfirm } from './notice/todo-confirm.js';
import {
  createTodoRunEndedAsk,
  runEndedAsked,
  type TodoRunEndedAskDeps,
} from './notice/todo-run-ended-ask.js';
import { TodoRunEnded } from './turns/todo-run-ended.js';
import { readOperatorTimeZone } from '../core/config/operator-time-zone.js';

/**
 * How often a pass runs with nothing else asking for one: a new UTC day, a passing refusal, a run
 * that ended before anything listened, and the hooks below once their services are up.
 */
const TODO_PASS_MS = 60 * 1000;

/** How long after a run ends a pass runs, so a burst of endings is one pass. */
const RUN_END_SETTLE_MS = 1000;

/** What the wiring needs from boot. */
export interface TodoWiringDeps extends Pick<
  TodoTurnSeamDeps,
  'reserveChat' | 'folderRefusal' | 'directChatPlace'
> {
  /** The DorkOS database. */
  db: Db;
  /** The agent registry, read lazily: Mesh starts later in boot, or not at all. */
  meshCore: () => Pick<MeshCore, 'get' | 'getByPath' | 'getProjectPath'> | undefined;
  /** Saves a to-do turn's wake: the run record's `wakeChat` (spec `turns-survive-restarts` §6.3). */
  wake: TodoTurnsDeps['wake'];
  /** Whether a to-do turn's run is still live, by its ledger row's id (the run record). */
  turnLive: TodoTurnsDeps['turnLive'];
  /** The agents' queue settings and the install stop (`agent_work_queues`, `work_queue_control`). */
  limits: TodoTurnsDeps['limits'];
  /** Hear every run that ends; undefined until the run record is up, so it is asked again. */
  onRunEnded: TodoPassHook;
  /** Hear every agent that resumes; undefined until the pause service is up. */
  onAgentResumed: TodoPassHook;
  /**
   * Whether a message from a run's chat would carry a hold on, so its run-end ask goes to the
   * person instead (DOR-5703). Read by boot, outside the to-dos domain.
   */
  chatHolds: TodoRunEndedAskDeps['chatHolds'];
}

/** Listen for something that should start a pass; undefined while its service is not up yet. */
type TodoPassHook = (listener: () => void) => (() => void) | undefined;

/** The running to-dos domain, as boot holds it. */
export interface TodoWiring {
  /** Records, reads and watches to-dos; `observe()` is the heartbeat seam. */
  service: TodoPromiseService;
  /** Makes and changes to-dos on the same table (DOR-3088). */
  todos: TodoService;
  /** Starts, queues and holds the turns to-dos ask for. */
  todoTurns: TodoTurns;
  /**
   * The app's to-do and promise doors' capability deps (DOR-4978): the promise reads, a person's
   * promise changes, and the to-do reads and writes.
   */
  httpCapabilityDeps: Pick<
    CapabilityDeps,
    'todoPromiseHttpDeps' | 'todoPromiseWriteDeps' | 'todoViewDeps' | 'todoWriteDeps'
  >;
  /** The agents' to-do tools' capability deps. */
  todoCapabilityDeps: NonNullable<CapabilityDeps['todoDeps']>;
  /** The `todos` capability domain's deps. */
  capabilityDeps: NonNullable<CapabilityDeps['todoPromiseDeps']>;
  /**
   * Whether the run a start key names is a to-do run whose end will ask the person, so its generic
   * "finished" stays quiet and the person gets one Inbox item for it.
   */
  runEndAsksPerson: (startKey: string | null) => boolean;
  /**
   * Ask for a to-do turn pass now: queue settings or the install stop changed, so a waiting or
   * held to-do may start.
   */
  pump(): void;
  /** Disarm every due timer. */
  stop(): void;
}

/**
 * Build the to-dos domain and arm its due timers from the table.
 *
 * @param deps - The database and the lazy agent registry.
 */
export function wireTodos(deps: TodoWiringDeps): TodoWiring {
  const promiseStore = new TodoPromiseStore(deps.db);
  const service = new TodoPromiseService({ store: promiseStore });
  service.start();
  // "Kept" asks the person it was promised to; Not yet reopens it the usual way (DOR-3034).
  const confirm = new TodoConfirm({
    store: promiseStore,
    reopen: (actor, id, note) => service.update(actor, id, { state: 'open', note, from: 'kept' }),
    wakeNow: (id) => service.wakeNow(id),
    clearNotice: (id) => markKeptNoticeRead(id, service.get(id)?.agentId),
  });
  const agentIdForPath = (agentPath: string) => deps.meshCore()?.getByPath(agentPath)?.id;
  const agentExists = (agentId: string) => deps.meshCore()?.get(agentId) !== undefined;
  const ownerChecks = {
    // The same owner bar the account routes use: a person, never an agent,
    // and with login on, the install's owner.
    isOwner: (request: CapabilityRequestFacts) => request.accountOwner,
    // Only the owner's own session cookie mints `person` authority (DOR-3088).
    personProven: (request: CapabilityRequestFacts) => request.ownerProven,
    // With no owner account nobody can be proven; a failed lookup reads as an owner (DOR-3832).
    ownerExists: ownerAccountExists,
  };
  const todoStore = new TodoStore(deps.db);
  const todoTurns = new TodoTurns({
    db: deps.db,
    readTodo: (id) => todoStore.get(id),
    turnLive: deps.turnLive,
    limits: deps.limits,
    ...todoTurnSeams(deps),
  });
  const requestTurn = (row: TodoRow, chargedTo: string | null) => {
    void todoTurns.request(row, chargedTo).catch((err: unknown) =>
      logger.warn('[todos] a to-do turn request failed', {
        todoId: row.id,
        error: err instanceof Error ? err.message : String(err),
      })
    );
  };
  const todos = new TodoService({
    store: todoStore,
    agentExists,
    // One install is one space until spaces ship: two agents share it when both are on this
    // computer's team, read from Mesh, never from the caller.
    mayAssign: (from, to) => agentExists(from) && agentExists(to),
    rearm: (id) => service.track(id),
    onTurnable: requestTurn,
  });
  // Tell whoever a promise was made to when its agent moves, drops or keeps it (DOR-3034); both
  // agent tools share it.
  const tellRecipient = createTodoRecipientNotice({
    isAgent: agentExists,
    agentName: (id) => deps.meshCore()?.get(id)?.name,
    askConfirm: (id) => confirm.ask(id),
    dateWords: (iso) =>
      new Date(iso).toLocaleDateString('en-US', {
        weekday: 'short',
        month: 'short',
        day: 'numeric',
        timeZone: readOperatorTimeZone(),
      }),
    notifyPerson: async (payload) => {
      await notify('todo.changed', payload);
    },
    sendToAgent: async (from, toAgentId, text) => {
      const chat = getChatMessageService();
      if (!chat) throw new Error('chat messages are not running');
      await chat.send(from, { to: toAgentId, message: text, summary: 'A promise changed' });
    },
  });
  // When a to-do's run ends with it still open, whoever gave it is asked once (DOR-5703).
  const askDeps: TodoRunEndedAskDeps = {
    isAgent: agentExists,
    agentName: (id) => deps.meshCore()?.get(id)?.name,
    agentPath: (id) => deps.meshCore()?.getProjectPath(id),
    chatHolds: deps.chatHolds,
    notifyPerson: async (payload) => {
      await notify('todo.changed', payload);
    },
    sendToAgent: async (from, toAgentId, text) => {
      const chat = getChatMessageService();
      if (!chat) throw new Error('chat messages are not running');
      await chat.send(from, { to: toAgentId, message: text, summary: 'A to-do’s run ended' });
    },
  };
  const runEnded = new TodoRunEnded({
    db: deps.db,
    store: todoStore,
    turnLive: deps.turnLive,
    request: requestTurn,
    audit: (row, actor, action, change) => todos.audit(row, actor, action, 'modify', change),
    ask: createTodoRunEndedAsk(askDeps),
    asksPerson: (todo, turn) => runEndedAsked(todo, turn, askDeps).kind === 'person',
  });
  const runner = wireTodoTurnPasses(() => {
    void todoTurns.pump();
    void runEnded.askAll();
  }, [deps.onRunEnded, deps.onAgentResumed]);
  const carriesOutsideWords = (id: string) => rowCarriesOutsideWords(todoStore.get(id));
  // The start's own folder check, asked when a to-do is made with a folder (DOR-5704).
  const checkFolder = async (agentId: string, folder: string) => {
    const agentPath = deps.meshCore()?.getProjectPath(agentId);
    const checked =
      agentPath && deps.folderRefusal ? await deps.folderRefusal(agentPath, folder) : undefined;
    return checked && 'refused' in checked ? checked.refused : undefined;
  };
  return {
    service,
    todos,
    todoTurns,
    httpCapabilityDeps: {
      todoPromiseHttpDeps: {
        service,
        pages: promiseStore,
        agentExists,
        carriesOutsideWords,
        runsOf: (rows) => todoTurns.runsOf(rows),
        ...ownerChecks,
      },
      todoPromiseWriteDeps: { service, confirm, carriesOutsideWords, ...ownerChecks },
      todoViewDeps: {
        todos,
        workSessionOf: (todoId: string) => todoTurns.lastSessionOf(todoId),
        carriesOutsideWords,
        awaitingRunAnswer: (todoIds: readonly string[]) => runEnded.awaitingAnswer(todoIds),
      },
      todoWriteDeps: {
        todos,
        // A failed lookup reads as an owner, so the no-owner allowance fails closed.
        ownerExists: ownerAccountExists,
        readSource: (entryId: string) => readTodoSourceFacts(deps.db, entryId),
        carriesOutsideWords,
        checkFolder,
        runAgain: (actor, id) => runEnded.runAgain(actor, id),
      },
    },
    todoCapabilityDeps: {
      todos,
      agentIdForPath,
      parentOf: (sessionId) => todoTurns.parentOf(sessionId, (id) => todoStore.get(id)),
      readSource: (entryId) => readTodoSourceFacts(deps.db, entryId),
      agentInRoom: (roomId, agentPath) => agentInRoom(deps.db, roomId, agentPath),
      promiseOf: (id) => service.get(id),
      tellRecipient,
      carriesOutsideWords,
      checkFolder,
      runAgain: (actor, id) => runEnded.runAgain(actor, id),
    },
    capabilityDeps: {
      service,
      agentIdForPath,
      tellRecipient,
      carriesOutsideWords,
    },
    runEndAsksPerson: (startKey) => runEnded.endAsksPerson(startKey),
    pump: runner.pump,
    stop: () => {
      runner.stop();
      service.stop();
    },
  };
}

/**
 * When the to-do turn runner passes: soon after a run ends or an agent resumes (its held to-dos
 * are tried again, every rule read anew), and on a timer. Never at boot: Mesh and the rooms are
 * not up yet then, and a launch there would only fail. The run record and the pause service start
 * later in boot, so each tick listens to any hook not yet heard. Each pass also asks about runs
 * that ended with their to-do open (DOR-5703).
 *
 * @param pump - One pass, and the run-end asks with it.
 * @param hooks - What starts a pass soon.
 */
function wireTodoTurnPasses(
  pump: () => void,
  hooks: readonly TodoPassHook[]
): { pump: () => void; stop: () => void } {
  let settle: ReturnType<typeof setTimeout> | null = null;
  const soon = () => {
    settle ??= setTimeout(() => {
      settle = null;
      pump();
    }, RUN_END_SETTLE_MS);
    settle.unref?.();
  };
  const offs: ((() => void) | undefined)[] = hooks.map(() => undefined);
  const listen = () => hooks.forEach((hook, i) => (offs[i] ??= hook(soon)));
  const tick = () => {
    listen();
    pump();
  };
  listen();
  const timer = setInterval(tick, TODO_PASS_MS);
  timer.unref?.();
  return {
    pump,
    stop: () => {
      clearInterval(timer);
      if (settle) clearTimeout(settle);
      for (const off of offs) off?.();
    },
  };
}

/**
 * Mark the Inbox ask for a kept promise read once its person answered it (DOR-3034), so a
 * question already answered never sits there as if it were waiting.
 *
 * @param todoId - The promise.
 * @param agentId - Its agent, whose notices are searched.
 */
function markKeptNoticeRead(todoId: string, agentId: string | undefined): void {
  const notifications = getNotificationService();
  if (!notifications || !agentId) return;
  const unread = notifications.list({ agentId, kind: ['todo.changed'], unread: true, limit: 100 });
  for (const item of unread.notifications) {
    const stored = notifications.payloadOf(item.id)?.payload as
      { todoId?: string; change?: string } | undefined;
    if (stored?.todoId === todoId && stored.change === 'kept') notifications.markRead(item.id);
  }
}

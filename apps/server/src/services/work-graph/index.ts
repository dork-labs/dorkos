/**
 * The work graph (DOR-4966; ADR 261124-131941): what a chat started, claims,
 * opened, works on and produced, as append-only edges between entity
 * references. This barrel installs the edge store and owns its write sites.
 *
 * Every write site here follows one rule: recording the edge never decides the
 * action. A write that fails is logged and dropped, and the re-key, the fork or
 * the start it describes goes on, because a chat must not fail for want of its own record.
 *
 * Write sites today:
 *
 * - **A re-key** (ADR-0267): when a chat's id gives way to its runtime's, the
 *   new id is recorded `rekeyed_from` the old one, as an optional participant of
 *   the durable identity move (`session/turn-identity/durable-rekey.ts`) that
 *   every caller of `createCanonicalRekey` reaches through `rekeyProjector`. It
 *   runs only once the required identity carry succeeded, so a refused move
 *   records nothing.
 * - **A fork**: the fork's id is recorded `forked_from` its source chat
 *   ({@link recordChatFork}, called by `POST /api/sessions/:id/fork`).
 * - **A start** (DOR-5263): a chat that another chat started (the
 *   `session_start` tool, a spin-off) is recorded as the starting chat
 *   `started` the new one, in the same step as its `session_started_by` row,
 *   through `onSessionStartRecorded`
 *   (`conversations/chat-origin/session-started-by-store.ts`). A start no chat made (an
 *   extension's own, or the work queue's) records nothing: it has no starting
 *   chat to name. A carry-over to another account records nothing either: it
 *   is a move, not a new start, and the lineage query follows carries from
 *   `session_started_by` itself. A second record of the same start is not
 *   announced, so it records nothing new. The link stays even when the start
 *   is cancelled before its chat launches, so read starts through the lineage
 *   query (W3, DOR-4969), not this table alone.
 * - **A pull request a chat opened** (DOR-5264): `scripts/open-pr.sh` calls
 *   `work-graph.record-pr` (`work-graph-capabilities.ts`) from the chat's own
 *   shell once the pull request exists, which records the chat `opened` it
 *   and `works_on` each ticket the body names for sure. The chat comes from
 *   the caller's identity token, never from the call, and the link carries
 *   the turn's marks. Unlike the others, this one refuses: it is a capability
 *   call, and its caller is told when nothing was recorded.
 * - **A worktree DorkOS made for a chat** (DOR-5265): the workspace service
 *   announces a git worktree it made for a chat (`onWorkspaceWorktreeCreated`,
 *   wired at the composition root in `startup/steps/work-graph.ts`), and
 *   {@link recordChatWorktree} records the chat `opened` the worktree (by its
 *   folder name) and `opened` its branch (as given). A clone, a reused
 *   workspace and a create with no chat (a person in the app, an agent's own
 *   managed checkout) announce nothing, so record nothing.
 * - **A to-do or a promise an agent made in a chat** (DOR-5266): the to-do
 *   tools announce one an agent made from a chat's turn (`onTodoMadeInChat`,
 *   wired at the composition root in `startup/steps/work-graph.ts`), and
 *   {@link recordChatTodo} records the chat `produced` it (`dork:todo:<id>`;
 *   a promise is a to-do). The chat is server-held state only, and a person's
 *   to-do or promise names none, so records nothing.
 * - **A claim and its end** (DOR-4972): the claim service hands each change
 *   to who holds a claim to {@link recordChatClaim} inside its own
 *   transaction (the recorder is set at the composition root in
 *   `startup/steps/work-graph.ts`), which records the chat `claims` the ticket
 *   or pull request at the claim's time, or `released` it when the claim
 *   ended. A key that is neither `DOR-1234` nor `PR #42` (`CHECKOUT-FF`,
 *   `FIX/BUG#12`, a free-text name) records nothing: an edge holds no free
 *   text (`parseClaimKey`). `work_claims` stays the lock.
 * - **A program's claim and its end** (DOR-5463): the program claim service
 *   hands each change to {@link recordProgramClaim} in its own transaction,
 *   which records the program (`dork:program:<key id>`) `claims` or `released`
 *   the ticket or pull request. `work_program_claims` stays that lock.
 *
 * Two read sites:
 *
 * - **A re-key**: the re-key edges are registered as the durable record
 *   `followChatRekey` asks once the in-memory redirect is gone
 *   (`session/turn-identity/follow-chat-rekey.ts`), so a `/r/` link holding a
 *   new chat's first id still opens it after a restart.
 * - **A lineage** (W3, DOR-4969): {@link readChatLineage} answers a chat's
 *   ancestors and subtree from the `started` links and `session_started_by`,
 *   and is the one place that decides which started chats a reader is shown
 *   (`./chat-lineage.ts`).
 *
 * The read tools (W4, DOR-4970: an agent's chats, a chat's tree and the work
 * linked to either) are in `./reads/`, and read chat bindings only through
 * `./reads/chat-bindings.ts`.
 *
 * The store lives in this computer's SQLite store for now; its move to the
 * space store is DOR-5139 (ADR 261122-173853). The store is space data; turn
 * code reaches it only through hooks or events, so DOR-5139 is a store move,
 * not a rewrite. Nothing under `services/runtimes/` or `services/session/`
 * imports this domain (the `work-graph/stay-out` lint rule): the re-key
 * write and read and the start write register themselves on the session's
 * hooks, and the fork
 * write is called by the route, since a fork raises no event.
 *
 * @module services/work-graph
 */
import type { Db, DbTransaction } from '@dorkos/db';
import { entityRef, parseClaimKey } from '@dorkos/shared/entity-ref';
import { logger } from '../../lib/logger.js';
import {
  getSessionStartedByStore,
  onSessionStartRecorded,
} from '../conversations/chat-origin/session-started-by-store.js';
import { onDurableSessionRekey } from '../session/turn-identity/durable-rekey.js';
import { registerDurableRekeyResolver } from '../session/turn-identity/follow-chat-rekey.js';
import { getRunRecord } from '../runs/index.js';
import { ChatLineageReader, type ChatLineage, type ChatLineageOptions } from './chat-lineage.js';
import { LineageReads, type LineageReadsDeps } from './lineage-reads.js';
import { WorkLinkStore, type ClaimLinkSource, type WorkLinkInput } from './work-link-store.js';

export {
  ChatLineageReader,
  LINEAGE_MAX_CHATS,
  LINEAGE_MAX_DEPTH,
  LINEAGE_MAX_VISITED,
  type ChatLineage,
  type ChatLineageDeps,
  type ChatLineageOptions,
  type LineageAncestor,
  type LineageDescendant,
  type LineageState,
  type LineageVia,
} from './chat-lineage.js';

export {
  CLAIM_LINK_SOURCES,
  REKEY_MAX_DEPTH,
  WORK_LINK_RELATIONS,
  WORK_LINK_SPAN_RELATIONS,
  isSpanRelation,
  type ClaimLinkSource,
  WorkLinkStore,
  type WorkLink,
  type WorkLinkInput,
  type WorkLinkRecordResult,
  type WorkLinkRefusal,
  type WorkLinkRelation,
  type WorkLinkStoreDeps,
} from './work-link-store.js';
export { decodeWorkLinkRef, encodeWorkLinkRef } from './work-link-ref.js';

let store: WorkLinkStore | null = null;
/** The database the store was installed over: the lineage query reads chats' bindings from it. */
let installedDb: Db | null = null;
let stopRekeyWrites: (() => void) | null = null;
let stopRekeyReads: (() => void) | null = null;
let stopStartWrites: (() => void) | null = null;

/**
 * Install the edge store over the database, start recording re-keys and the
 * chats a chat starts, and answer `followChatRekey` from the recorded re-keys.
 * Called once at startup, before any runtime takes a turn. Installing again
 * replaces the store; the re-key participant, the start listener and the
 * resolver are registered once and read the current store.
 *
 * @param db - The DorkOS database.
 * @returns The installed store.
 */
export function installWorkLinkStore(db: Db): WorkLinkStore {
  store = new WorkLinkStore({ db });
  installedDb = db;
  stopRekeyWrites ??= onDurableSessionRekey((oldId, newId) => recordChatRekey(oldId, newId));
  stopRekeyReads ??= registerDurableRekeyResolver(
    (chatId) => store?.resolveRekey(chatId) ?? chatId
  );
  stopStartWrites ??= onSessionStartRecorded(({ sessionId, startedBySessionId, carried }) => {
    if (startedBySessionId !== null && !carried) recordChatStart(startedBySessionId, sessionId);
  });
  return store;
}

/** Remove the installed store and stop recording re-keys and starts and answering re-keys. For tests. */
export function uninstallWorkLinkStore(): void {
  stopStartWrites?.();
  stopStartWrites = null;
  stopRekeyWrites?.();
  stopRekeyWrites = null;
  stopRekeyReads?.();
  stopRekeyReads = null;
  store = null;
  installedDb = null;
}

/** The installed store, or `null` before startup installs it. */
export function getWorkLinkStore(): WorkLinkStore | null {
  return store;
}

/**
 * The database the store was installed over, or `null` before startup
 * installs it: what the read tools hand `./reads/chat-bindings.ts`.
 */
export function getWorkGraphDb(): Db | null {
  return installedDb;
}

/**
 * The chat that started each of these, when another chat did, from
 * `session_started_by` (a carry-over names the chat it continues). For the
 * read tools, which reach the session's records only through this barrel.
 *
 * @param chatIds - Current chat ids.
 * @returns Each started chat's starter; a chat no chat started is absent.
 */
export function chatStartersOf(chatIds: readonly string[]): Map<string, string> {
  const starters = new Map<string, string>();
  for (const [id, row] of getSessionStartedByStore()?.getMany(chatIds) ?? []) {
    if (row.kind === 'chat' && row.startedBySessionId !== null)
      starters.set(id, row.startedBySessionId);
  }
  return starters;
}

/**
 * A chat's ancestors and its subtree with depth, read from this server's
 * stores: the installed edge store, `session_started_by` and the run record.
 * See {@link ChatLineageReader} for what is shown and what is left out.
 *
 * @param chatId - The chat, by any id it has had.
 * @param opts - How many levels of descendants (all by default), and for whom.
 * @returns The lineage; `null` before startup installs the store, or when the
 *   chat has neither a binding nor a run, and nothing it started is shown.
 */
export function readChatLineage(chatId: string, opts?: ChatLineageOptions): ChatLineage | null {
  const deps = lineageDeps();
  return deps ? new ChatLineageReader(deps).read(chatId, opts) : null;
}

/**
 * The lineage query's batched reads over the same stores
 * {@link readChatLineage} reads, so a caller learns a chat's parent and the
 * order it sits in among its siblings exactly as the walk does (the W4 tree's
 * cursor).
 *
 * @returns The reads, or `null` before startup installs the store.
 */
export function readLineageReads(): LineageReads | null {
  const deps = lineageDeps();
  return deps ? new LineageReads(deps) : null;
}

/** What the lineage reads read on this server, or `null` before startup installs the store. */
function lineageDeps(): LineageReadsDeps | null {
  if (store === null || installedDb === null) return null;
  const startedBy = getSessionStartedByStore();
  const runs = getRunRecord()?.store;
  return {
    db: installedDb,
    links: store,
    ...(startedBy ? { startedBy } : {}),
    ...(runs ? { runs } : {}),
  };
}

/**
 * Record one chat-to-chat edge, never throwing. A refusal or a database
 * failure is logged with `ids` (named for the action: `oldId`/`newId` for a
 * re-key, `sourceId`/`forkId` for a fork, `starterId`/`chatId` for a start)
 * and dropped.
 */
function recordChatLink(
  relation: 'rekeyed_from' | 'forked_from' | 'started',
  fromChatId: string,
  toChatId: string,
  ids: Record<string, string>
): void {
  if (store === null) return;
  const from = entityRef('chat', fromChatId);
  const to = entityRef('chat', toChatId);
  if (!from.ok || !to.ok) {
    logger.warn('[work-graph] a chat id has no reference form; edge not recorded', {
      relation,
      ...ids,
    });
    return;
  }
  recordLink({ from: from.value, relation, to: to.value, source: 'server' }, ids);
}

/** Record one edge, never throwing: a refusal or a database failure is logged with `ids` and dropped. */
function recordLink(input: WorkLinkInput, ids: Record<string, string>, tx?: DbTransaction): void {
  if (store === null) return;
  const { relation } = input;
  try {
    const result = store.record(input, tx);
    if (!result.ok)
      logger.warn('[work-graph] edge refused', { relation, ...ids, reason: result.reason });
  } catch (err) {
    logger.warn('[work-graph] could not record an edge', {
      relation,
      ...ids,
      error: err instanceof Error ? err.message : String(err),
    });
  }
}

/**
 * Record that a chat's id `newId` replaced its older id `oldId` (ADR-0267), so
 * an old reference can be resolved after a restart. A chat is re-keyed once,
 * so a second re-key of `oldId` to a different id is refused and logged, and
 * the first stands. Never throws.
 *
 * @param oldId - The id the chat had.
 * @param newId - The id it has now.
 */
export function recordChatRekey(oldId: string, newId: string): void {
  recordChatLink('rekeyed_from', newId, oldId, { oldId, newId });
}

/**
 * Record that `forkId` is a fork of `sourceId`, so a roll-up over a chat and
 * its children still finds the fork. Never throws.
 *
 * @param sourceId - The chat that was forked: the runtime's id for it, the one actually forked.
 * @param forkId - The new chat's id.
 */
export function recordChatFork(sourceId: string, forkId: string): void {
  recordChatLink('forked_from', forkId, sourceId, { sourceId, forkId });
}

/**
 * Record that `starterId` started `chatId`, so "which chats did this chat
 * start" can be answered from the graph. Never throws.
 */
function recordChatStart(starterId: string, chatId: string): void {
  recordChatLink('started', starterId, chatId, { starterId, chatId });
}

/**
 * Record that a chat opened the git worktree DorkOS made for it and that
 * worktree's branch (DOR-5265), so "what did this chat make" includes where
 * its work is. The chat is resolved through recorded re-keys; an exact repeat
 * adds nothing. Never throws.
 *
 * @param made - The chat, the worktree's folder name and its branch, as given.
 */
export function recordChatWorktree(made: {
  chatId: string;
  worktree: string;
  branch: string;
}): void {
  if (store === null) return;
  let chatId = made.chatId;
  try {
    chatId = store.resolveRekey(made.chatId);
  } catch {
    // Unresolved, the chat's id as its caller gave it still names it.
  }
  const ids = { chatId, worktree: made.worktree };
  const chat = entityRef('chat', chatId);
  if (!chat.ok) {
    logger.warn('[work-graph] a chat id has no reference form; edge not recorded', {
      relation: 'opened',
      ...ids,
    });
    return;
  }
  for (const [kind, id] of [
    ['worktree', made.worktree],
    ['branch', made.branch],
  ] as const) {
    const to = entityRef(kind, id);
    if (!to.ok) {
      logger.warn(`[work-graph] a ${kind} has no reference form; edge not recorded`, {
        relation: 'opened',
        ...ids,
      });
      continue;
    }
    recordLink({ from: chat.value, relation: 'opened', to: to.value, source: 'server' }, ids);
  }
}

/**
 * Record that a chat produced a to-do or a promise an agent made from its
 * turn (DOR-5266), so "what did this chat make" includes it. Every id the
 * server held for the chat is resolved through recorded re-keys; ids that
 * resolve to two different chats record nothing, since neither can be picked.
 * An exact repeat adds nothing. Never throws.
 *
 * @param made - The server-held ids of the chat, and the to-do's id.
 */
export function recordChatTodo(made: { chatIds: readonly string[]; todoId: string }): void {
  const links = store;
  if (links === null) return;
  let chats: string[];
  try {
    chats = [...new Set(made.chatIds.map((id) => links.resolveRekey(id)))];
  } catch {
    // Unresolved, the ids as the server gave them still name the chat.
    chats = [...new Set(made.chatIds)];
  }
  const [chatId] = chats;
  if (chatId === undefined || chats.length !== 1) {
    logger.warn('[work-graph] the call named no one chat; edge not recorded', {
      relation: 'produced',
      todoId: made.todoId,
      chatIds: chats,
    });
    return;
  }
  const ids = { chatId, todoId: made.todoId };
  const from = entityRef('chat', chatId);
  const to = entityRef('todo', made.todoId);
  if (!from.ok || !to.ok) {
    logger.warn('[work-graph] a chat or to-do id has no reference form; edge not recorded', {
      relation: 'produced',
      ...ids,
    });
    return;
  }
  recordLink({ from: from.value, relation: 'produced', to: to.value, source: 'server' }, ids);
}

/** One change to who holds a claim, as the claim service hands it over (DOR-4972). */
export interface ClaimLinkChange {
  /** A chat took the claim, or a chat's claim ended. */
  transition: 'claimed' | 'released';
  /** The chat whose claim began or ended. */
  sessionId: string;
  /** The claim's normalised key. */
  key: string;
  /** When it happened (ISO 8601), from the lock. */
  at: string;
  /** What wrote it. */
  writer: ClaimLinkSource;
  /** The chat whose action it was, or `null` for the server's own bookkeeping. */
  recordingChatId: string | null;
}

/**
 * Record a claim or its end as the chat `claims` or `released` the ticket or
 * pull request the key names, in the claim's own transaction, at the
 * transition's own time, so a repeat of one transition lands nothing. A key
 * that names neither records nothing. The chat is resolved through recorded
 * re-keys. Never throws: a refusal or a failure is logged and the claim stands.
 *
 * @param tx - The claim's transaction.
 * @param change - The change.
 */
export function recordChatClaim(tx: DbTransaction, change: ClaimLinkChange): void {
  if (store === null) return;
  // A claim key names a ticket or PR only as `DOR-1234` or `PR #42`: `FIX/BUG#12` is a free key.
  const parsed = parseClaimKey(change.key);
  if (!parsed.ok) return;
  const relation = change.transition === 'claimed' ? 'claims' : 'released';
  let chatId = change.sessionId;
  try {
    chatId = store.resolveRekey(change.sessionId);
  } catch {
    // Unresolved, the chat's id as the lock holds it still names it.
  }
  const chat = entityRef('chat', chatId);
  if (!chat.ok) {
    logger.warn('[work-graph] a chat id has no reference form; edge not recorded', {
      relation,
      chatId,
    });
    return;
  }
  recordLink(
    {
      from: chat.value,
      relation,
      to: { kind: parsed.value.kind, id: parsed.value.id },
      source: change.writer,
      recordingChatId: change.recordingChatId,
      recordedAt: change.at,
    },
    { chatId },
    tx
  );
}

/** One change to who holds a program's claim, as the program claim service hands it over (DOR-5463). */
export interface ProgramClaimLinkChange {
  /** The program took the claim, or its claim ended. */
  transition: 'claimed' | 'released';
  /** The holding program: its API key's record id. */
  keyId: string;
  /** The ticket or pull request. */
  item: { kind: 'ticket' | 'pr'; id: string };
  /** When it happened (ISO 8601), from the lock. */
  at: string;
  /** What wrote it. */
  writer: ClaimLinkSource;
}

/**
 * Record a program's claim or its end as the program (`dork:program:<key id>`)
 * `claims` or `released` the ticket or pull request, in the claim's own
 * transaction, at the transition's own time, so a repeat of one transition
 * lands nothing. No chat recorded it, so the recording chat is null. Never
 * throws, and never logs the key's id: a refusal or a failure is logged by its
 * reason and the claim stands.
 *
 * @param tx - The claim's transaction.
 * @param change - The change.
 */
export function recordProgramClaim(tx: DbTransaction, change: ProgramClaimLinkChange): void {
  const program = entityRef('program', change.keyId);
  if (!program.ok) {
    logger.warn('[work-graph] a program id has no reference form; edge not recorded');
    return;
  }
  recordLink(
    {
      from: program.value,
      relation: change.transition === 'claimed' ? 'claims' : 'released',
      to: change.item,
      source: change.writer,
      recordingChatId: null,
      recordedAt: change.at,
    },
    {},
    tx
  );
}

/**
 * Who worked on a ticket or pull request, and when (DOR-4972): the chats that
 * claimed it, as spans read off the work graph's `claims` and `released`
 * edges. `work_claims` is the lock and holds only live claims; these edges are
 * the history.
 *
 * **How the edges pair into spans.** Per chat (by the id it has now: edges
 * under an older id count as its own, through `rekeyed_from`) and in the
 * order the transitions happened:
 *
 * 1. A `claims` opens a span, when the claim tool, `session_start` (the new
 *    chat's own claim; its recording chat is the caller) or a hand-over (the
 *    taker's) wrote it.
 * 2. The next `released` closes it; what wrote that row says how it ended
 *    (the release tool: released; the lapse sweep: lapsed; a hand-over:
 *    handed over).
 * 3. A second `claims` before any `released` closes the earlier span at the
 *    later one's start, ended by `unknown`.
 * 4. A `released` with no open span is ignored.
 * 5. A `claims` with no later `released` is a span still open.
 *
 * One chat's rows are taken in order of `recorded_at`, then of their id.
 *
 * A span the session-end cleanup closed is left out: its chat never started
 * (`releaseSession` is called for a start that was cancelled before launch),
 * as the lineage query leaves out a chat that never started.
 *
 * **What a reader may not read (Security, DOR-4972; W4's rule).** A span of a
 * chat the reader may not read keeps only its relation and the day it began
 * and ended: no chat, no time finer than the day, no end reason. Two such
 * spans on the same days read as one, with no count (`./private-rows.ts`, the
 * one scrub both reads use), so they need no order
 * between them; private spans are never ordered by a time. A span the reader
 * may read that was handed over to a chat it may not read ends on the day
 * only (`endedAt` null, `endDay` set), as handed over and to no one named.
 * A hand-over's time is visible to the space, and its giver is not: a span
 * that took its claim from a chat the reader may not read keeps its exact
 * `claimedAt` (the space already sees that time in the taker's start, its
 * audit row and its `claims` link) and names no giver. A hand-over between
 * two chats it may read stays exact.
 *
 * **Programs (DOR-5463).** A program (`dork:program:<key id>`, a session
 * outside DorkOS by its own API key) claims and releases a ticket the same
 * way, and its edges pair into spans by the same rule, per program. Only the
 * owner reads a program's span: the program's name (never its key's first
 * characters or id), what it said it is doing while it holds the claim, and
 * the times; a removed key's span reads as held by a removed program. Every
 * other reader gets the private span, scrubbed and merged with the chats'.
 *
 * @module services/work-graph/reads/work-item-chats
 */
import type { EntityRef } from '@dorkos/shared/entity-ref';
import type {
  ClaimSpanEnd,
  WorkItemChatsPage,
  WorkItemSpan,
  WorkKind,
} from '@dorkos/shared/work-graph-reads';
import type { AuditReader } from '../../record/audit/visibility.js';
import type { WorkLink, WorkLinkStore } from '../work-link-store.js';
import { invalidCursor } from '../../core/capabilities/capability-definition.js';
import { decodePageCursor, encodePageCursor } from './page-cursor.js';
import { PrivateRows } from './private-rows.js';

/** What {@link readWorkItemChats} reads. */
export type WorkItemChatsSources = Pick<WorkLinkStore, 'to' | 'resolveRekeys'>;

/** What {@link readWorkItemChats} is asked. */
export interface WorkItemChatsQuery {
  /** The ticket or pull request. */
  ref: EntityRef<WorkKind>;
  /** The `nextCursor` of the page before, if any. */
  cursor?: string | undefined;
  /** Who is asking: a cursor is bound to the reader it was given to. */
  reader: AuditReader;
  /** How many spans this page holds at most. */
  limit: number;
}

/** What the owner reads of a program that held a span. */
export interface ProgramFacts {
  /** The name its owner gave it, or null once its key is gone. */
  name: string | null;
  /** What it said it is doing, while it still holds a claim on the item; otherwise null. */
  note: string | null;
}

/**
 * The programs among these key ids, as the owner reads them for one item: a
 * key that is gone is absent, and reads as a removed program.
 */
export type ProgramFactsReader = (
  ref: EntityRef<WorkKind>,
  keyIds: readonly string[]
) => ReadonlyMap<string, ProgramFacts>;

/**
 * A span with the chat it belongs to, before the reader's view is cut.
 *
 * @internal Exported for testing.
 */
export interface ChatSpan {
  /** The chat, by its current id. */
  chatId: string;
  /** When it began (ISO 8601). */
  claimedAt: string;
  /** When it ended, or null while open. */
  endedAt: string | null;
  /** How it ended, or null while open. */
  endedBy: ClaimSpanEnd | null;
  /** For a hand-over, the chat that took it, by its current id; otherwise null. Never shown. */
  handedTo: string | null;
}

/** The writers whose `claims` row opens a span. */
const STARTED_BY_WRITER: ReadonlySet<string> = new Set([
  'claim-tool',
  'session-start',
  'hand-over',
]);

/** How each writer of a `released` row reads as a span's end; absent ones are left out. */
const END_BY_WRITER: Readonly<Record<string, ClaimSpanEnd>> = {
  'release-tool': 'released',
  'lapse-sweep': 'lapsed',
  'hand-over': 'handed-over',
  // A program's key went: its claim ended, released (DOR-5463).
  'program-removed': 'released',
};

/** The writer whose `released` row means the chat never started. */
const NEVER_STARTED = 'session-end';

/** One holder's span before it is tied to a chat or a program. */
interface HolderSpan {
  claimedAt: string;
  endedAt: string | null;
  endedBy: ClaimSpanEnd | null;
  /** The `released` edge that closed it, or null. */
  closedBy: WorkLink | null;
}

/**
 * One holder's spans, from its own edges, by the rule in this module's header.
 *
 * @param own - One chat's or one program's `claims` and `released` edges, any order.
 */
function pairHolderSpans(own: readonly WorkLink[]): HolderSpan[] {
  const ordered = [...own].sort(
    (a, b) => compare(a.recordedAt, b.recordedAt) || compare(a.id, b.id)
  );
  const spans: HolderSpan[] = [];
  let open: string | null = null;
  for (const link of ordered) {
    if (link.relation === 'claims') {
      if (!STARTED_BY_WRITER.has(link.source)) continue;
      if (open !== null)
        spans.push({
          claimedAt: open,
          endedAt: link.recordedAt,
          endedBy: 'unknown',
          closedBy: null,
        });
      open = link.recordedAt;
      continue;
    }
    if (open === null) continue;
    if (link.source !== NEVER_STARTED) {
      spans.push({
        claimedAt: open,
        endedAt: link.recordedAt,
        endedBy: END_BY_WRITER[link.source] ?? 'unknown',
        closedBy: link,
      });
    }
    open = null;
  }
  if (open !== null) spans.push({ claimedAt: open, endedAt: null, endedBy: null, closedBy: null });
  return spans;
}

/** Group edges by a holder key. */
function byHolder(
  links: readonly WorkLink[],
  keyOf: (link: WorkLink) => string
): Map<string, WorkLink[]> {
  const grouped = new Map<string, WorkLink[]>();
  for (const link of links) {
    const key = keyOf(link);
    grouped.set(key, [...(grouped.get(key) ?? []), link]);
  }
  return grouped;
}

/**
 * Pair a ticket's `claims` and `released` edges from chats into spans, by the
 * rule in this module's header.
 *
 * @param links - The item's `claims` and `released` edges from chats, any order.
 * @param currentOf - Each chat id an edge names (its subject, and a hand-over's
 *   recording chat), mapped to the id it has now.
 * @returns The spans, the left-out ones already dropped.
 * @internal Exported for testing.
 */
export function pairClaimSpans(
  links: readonly WorkLink[],
  currentOf: ReadonlyMap<string, string>
): ChatSpan[] {
  const current = (id: string) => currentOf.get(id) ?? id;
  const spans: ChatSpan[] = [];
  for (const [chatId, own] of byHolder(links, (link) => current(link.from.id))) {
    for (const span of pairHolderSpans(own)) {
      const handOver = span.closedBy?.source === 'hand-over' ? span.closedBy : null;
      spans.push({
        chatId,
        claimedAt: span.claimedAt,
        endedAt: span.endedAt,
        endedBy: span.endedBy,
        handedTo: handOver?.recordingChatId != null ? current(handOver.recordingChatId) : null,
      });
    }
  }
  return spans;
}

/** A program's span, before the reader's view is cut. */
interface ProgramSpan {
  /** The program: its API key's record id. Never shown. */
  keyId: string;
  /** When it began (ISO 8601). */
  claimedAt: string;
  /** When it ended, or null while open. */
  endedAt: string | null;
  /** How it ended, or null while open. */
  endedBy: ClaimSpanEnd | null;
}

/**
 * Pair a ticket's `claims` and `released` edges from programs into spans, per
 * program, by the same rule as a chat's.
 *
 * @param links - The item's `claims` and `released` edges from programs, any order.
 */
function pairProgramSpans(links: readonly WorkLink[]): ProgramSpan[] {
  const spans: ProgramSpan[] = [];
  for (const [keyId, own] of byHolder(links, (link) => link.from.id)) {
    for (const span of pairHolderSpans(own)) {
      spans.push({
        keyId,
        claimedAt: span.claimedAt,
        endedAt: span.endedAt,
        endedBy: span.endedBy,
      });
    }
  }
  return spans;
}

/** A span as a reader sees it, with the key it sorts by. */
interface Shown {
  span: WorkItemSpan;
  key: SortKey;
}

/**
 * Day it began; within a day, the readable spans by their start then chat, then the
 * private ones by the day they ended (open last). No key holds a time the reader may not
 * see: a readable span's holder (`chat:<id>` or `program:<key id>`, sealed in any cursor)
 * breaks a tie only between two starts in one millisecond, both of which the reader sees.
 */
type SortKey = [day: string, group: '0' | '1', a: string, b: string];

/**
 * One page of the chats and programs that claimed `ref`, as the reader may see them.
 *
 * @param query - The item, the page and the reader.
 * @param readable - Decides which of the chats the reader may read.
 * @param sources - The edge store.
 * @param programs - What the owner reads of each program; asked only for the owner.
 */
export function readWorkItemChats(
  query: WorkItemChatsQuery,
  readable: (chatIds: readonly string[]) => ReadonlySet<string>,
  sources: WorkItemChatsSources,
  programs: ProgramFactsReader = () => new Map()
): WorkItemChatsPage {
  const links = [...sources.to(query.ref, 'claims'), ...sources.to(query.ref, 'released')];
  const chatLinks = links.filter((link) => link.from.kind === 'chat');
  const named = chatLinks.flatMap((link) =>
    link.recordingChatId === null ? [link.from.id] : [link.from.id, link.recordingChatId]
  );
  const currentOf = sources.resolveRekeys([...new Set(named)]);
  const spans = pairClaimSpans(chatLinks, currentOf);
  const mayRead = readable([
    ...new Set(
      spans.flatMap((span) => (span.handedTo ? [span.chatId, span.handedTo] : [span.chatId]))
    ),
  ]);

  const shown: Shown[] = [];
  const scrub = new PrivateRows();
  const hide = (claimedAt: string, endedAt: string | null) => {
    const hidden = scrub.span(claimedAt, endedAt);
    // A null end sorts after every day.
    if (hidden)
      shown.push({ span: hidden, key: [claimedAt.slice(0, 10), '1', hidden.endDay ?? '~', ''] });
  };
  for (const span of spans) {
    const day = span.claimedAt.slice(0, 10);
    const endDay = span.endedAt?.slice(0, 10) ?? null;
    if (mayRead.has(span.chatId)) {
      // Handed to a chat this reader may not read: the end is the day only, and no one is
      // named. A start is always exact, and never names a giver (see the module header).
      const endHidden = span.handedTo !== null && !mayRead.has(span.handedTo);
      shown.push({
        span: {
          relation: 'claims',
          holder: 'chat',
          chatId: span.chatId,
          claimedAt: span.claimedAt,
          startDay: day,
          endedAt: endHidden ? null : span.endedAt,
          endDay,
          endedBy: span.endedBy,
        },
        key: [day, '0', span.claimedAt, `chat:${span.chatId}`],
      });
      continue;
    }
    hide(span.claimedAt, span.endedAt);
  }

  const programSpans = pairProgramSpans(links.filter((link) => link.from.kind === 'program'));
  const facts =
    query.reader.kind === 'owner' && programSpans.length > 0
      ? programs(query.ref, [...new Set(programSpans.map((span) => span.keyId))])
      : new Map<string, ProgramFacts>();
  for (const span of programSpans) {
    if (query.reader.kind !== 'owner') {
      hide(span.claimedAt, span.endedAt);
      continue;
    }
    const known = facts.get(span.keyId);
    const day = span.claimedAt.slice(0, 10);
    shown.push({
      span: {
        relation: 'claims',
        holder: 'program',
        program: { name: known?.name ?? null, removed: known?.name == null },
        note: span.endedAt === null ? (known?.note ?? null) : null,
        claimedAt: span.claimedAt,
        startDay: day,
        endedAt: span.endedAt,
        endDay: span.endedAt?.slice(0, 10) ?? null,
        endedBy: span.endedBy,
      },
      key: [day, '0', span.claimedAt, `program:${span.keyId}`],
    });
  }
  shown.sort((a, b) => compareKeys(a.key, b.key));

  const after =
    query.cursor === undefined ? null : keyOf(decodePageCursor(query.reader, query.cursor));
  const rest = after ? shown.filter((entry) => compareKeys(entry.key, after) > 0) : shown;
  const page = rest.slice(0, query.limit);
  const last = page.at(-1);
  return {
    ref: { kind: query.ref.kind, id: query.ref.id },
    spans: page.map((entry) => entry.span),
    nextCursor: rest.length > page.length && last ? encodePageCursor(query.reader, last.key) : null,
  };
}

function compareKeys(a: SortKey, b: SortKey): number {
  for (let i = 0; i < a.length; i += 1) {
    const order = compare(a[i]!, b[i]!);
    if (order !== 0) return order;
  }
  return 0;
}

function compare(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** The sort key a cursor holds, or the refusal. */
function keyOf(position: unknown): SortKey {
  if (
    Array.isArray(position) &&
    position.length === 4 &&
    position.every((part) => typeof part === 'string') &&
    (position[1] === '0' || position[1] === '1')
  ) {
    return position as SortKey;
  }
  throw invalidCursor();
}

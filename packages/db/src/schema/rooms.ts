import { sql } from 'drizzle-orm';
import {
  sqliteTable,
  text,
  integer,
  index,
  uniqueIndex,
  primaryKey,
  foreignKey,
} from 'drizzle-orm/sqlite-core';

/**
 * Everyone who can post: a human, an agent, or the system (spec `rooms` §2,
 * ADR 260726-170126).
 *
 * `id` is opaque and minted once. It is what every other table stores, and it
 * is deliberately NOT the agent manifest's ULID: `agents` is a derived cache
 * (ADR-0043) whose reconciler may rebuild a row under a fresh ULID, so a
 * manifest id names an agent well enough to address it today and not well
 * enough to attribute a message to it forever.
 *
 * `natural_key` is what survives that rebuild — for an agent, its `agentPath`
 * (`agents.project_path` is already `NOT NULL UNIQUE`, so it is genuinely
 * unique); for the local human, `'local'`; for the room's own voice,
 * `'system'`. Resolution is mint-on-first-use: look up `(kind, natural_key)`,
 * insert when absent, return `id`.
 *
 * `display_name` is a render cache, refreshed by a resolve whose caller KNOWS a
 * name (DOR-1264): a blank one, or an agent's slug at a directory whose manifest
 * says the display name is something else, leaves the stored label standing. It
 * is never the key, and nothing may look an author up by it.
 *
 * `minted_for_manifest_id` **partially supersedes** that ADR's "the ULID is
 * never written into an author column" clause (ADR 260801-003051), and the
 * distinction it draws is narrow: the directory is still the identity key, and
 * the stamp only says WHICH occupant of that directory a row was minted for. It
 * exists because the inverse of the moved-agent case was unhandled — registering
 * a NEW agent in a previously-occupied directory silently inherited the previous
 * agent's entire message history. The clause's premise (a reconciler rebuild
 * re-minting ids) is unreachable in current code: no reconciler path mints, and
 * an ADR-0043 rebuild reads ids back from the files that store them. The one
 * event that changes a manifest id — re-initializing it — is exactly the
 * generation boundary this stamp detects.
 */
export const authors = sqliteTable(
  'authors',
  {
    /** Opaque author id (ULID). The only author identifier that reaches the wire. */
    id: text('id').primaryKey(),

    /** `'human' | 'agent' | 'system'`. */
    kind: text('kind').notNull(),

    /**
     * The stable identity behind the id: an agent's `agentPath`, a human's
     * local account key, or `'system'`. Server-side only — a shared room must
     * not carry a home-directory path to its members.
     */
    naturalKey: text('natural_key').notNull(),

    /**
     * Human-readable name, cached for rendering and refreshed by a resolve whose
     * caller knows one (see the table doc above, and `AuthorRegistry`).
     */
    displayName: text('display_name').notNull(),

    /**
     * The author's address: what somebody types after an `@` to reach them
     * (spec `handles` §2).
     *
     * Unlike `display_name`, this IS a key, and it is the only one that reaches
     * a client. Lowercase by grammar (`@dorkos/shared/handle`), unique by index,
     * and — unlike everything else on this row except `natural_key` — **written
     * once at mint and never refreshed on resolve**. `agents` is a derived cache
     * whose reconciler rebuilds it from disk every five minutes (ADR-0043), so a
     * handle re-derived on each resolve would be silently overwritten by
     * whatever the manifest currently says, spaces included.
     *
     * Nullable, because the migration needs a legal intermediate state and
     * because "this author cannot be addressed" is an honest thing for a row to
     * say — the local human's stays null until they are asked. Never the empty
     * string: the partial unique index below permits many NULLs and exactly
     * one `''`, so the write boundary coerces empty to NULL.
     */
    handle: text('handle'),

    /**
     * Render cache: the author's emoji avatar (`agents.icon` for an agent), or
     * null when it has none. Never the key, and never looked up by. Refreshed
     * only by a resolve that carries one — an omitted value leaves the stored
     * emoji alone, which is the same SHAPE of guard `display_name` now has and
     * not the same test: absence is what a caller omits here, where a name is
     * weighed against the manifest.
     */
    emoji: text('emoji'),

    /**
     * Render cache: the author's identity colour (`agents.color`), or null.
     * Same lifecycle as `emoji` above.
     */
    color: text('color'),

    /**
     * Render cache: the URL of the author's photo, or null when they have none.
     *
     * The fourth render-cache field beside `display_name`, `emoji` and `color`,
     * and on exactly `emoji`'s lifecycle — refreshed only by a resolve that
     * carries one, never a key, never looked up by. A photo is an addition to
     * that triplet, not a replacement:
     * an author with a photo AND an emoji keeps both, and the renderer decides
     * which one a given disc shows.
     *
     * **Source-agnostic by construction.** The column stores whatever URL the
     * avatar store handed back — today a server-relative `/api/profile/avatar/…`
     * from the local store, tomorrow an absolute `https://…` from a synced one —
     * so nothing that reads this may join a directory or assume the bytes are
     * on this machine.
     */
    imageUrl: text('image_url'),

    /**
     * The manifest ULID of the occupant this row was minted for, or null on a
     * legacy row minted before the stamp existed (which adopts the current
     * occupant the next time it resolves, and never retires on its own).
     *
     * Agent rows only — a human has no manifest to stamp.
     */
    mintedForManifestId: text('minted_for_manifest_id'),

    /**
     * The `natural_key` of the owner author this row was declared to BE — set
     * only on an external (`platform:`) row, and only by the operator saying
     * "this Telegram account is me" (DOR-1778).
     *
     * It stores the owner's KEY (`'local'`, or `user:<id>`) rather than a
     * boolean, so the declaration names WHO it was made by. An install that
     * gains a login rebinds the `'local'` sentinel onto the account key
     * (`AuthorRegistry.bindOwner`) and carries these along in the same move —
     * the row is the same person, so the link follows it rather than silently
     * lapsing.
     *
     * **It is a claim about ATTRIBUTION, never about authority.** What it
     * answers is "are these words the operator's own", which is what stops the
     * notifier telling them about their own phone's messages. It deliberately
     * does not widen `isOwnerRecord` — the export floor, `seesEveryRoom` and
     * every roster write are gated on that predicate, and a label the operator
     * typed is not the credential those grants are made of. See
     * `isOwnerVoiceRecord` in `author-registry.ts`.
     */
    linkedOwnerKey: text('linked_owner_key'),

    /**
     * When this row stopped being the active author for its directory, or null
     * while it still is. A retired row keeps its id, its history and its
     * memberships forever; it simply stops claiming handles and receiving turns.
     */
    retiredAt: text('retired_at'),

    createdAt: text('created_at').notNull(),
  },
  (table) => [
    // Partial: one ACTIVE author per directory, and any number of retired ones.
    // A directory that changes hands retires its author and mints a fresh one
    // (ADR 260801-003051), so the pair has to be able to coexist — while two
    // live authors for one directory stay impossible. The predicate is raw SQL
    // because that is what a partial index takes.
    uniqueIndex('authors_kind_natural_key_unique')
      .on(table.kind, table.naturalKey)
      .where(sql`"retired_at" is null`),
    // `lower(handle)` even though the grammar already forbids uppercase. It is
    // redundant GIVEN the grammar and it costs nothing, and the redundancy is
    // the point: the constraint stops depending on every future write path
    // remembering to normalize. PARTIAL for the same reason
    // `rooms_channel_slug_unique` is — the predicate is the query. Every handle
    // lookup asks for a non-null one, and during the backfill window most rows
    // have none. NULLs coexist under it; two empty strings would not, which is
    // why the write boundary coerces `''` to NULL.
    uniqueIndex('authors_handle_unique')
      .on(sql`lower("handle")`)
      .where(sql`"handle" is not null`),
  ]
);

/**
 * A handle its author released, reserved to that author forever (spec
 * `handles` §3).
 *
 * **Renaming is already safe; reuse is the vector.** Mentions resolve once at
 * write time and store author ids, so a rename can never re-address an old
 * message. What that does not protect is the person who remembers a name:
 * `@bella-codebase` is released, somebody else claims it, and every message a
 * person addresses to the name they remember reaches a different entity.
 *
 * Three positions exist in the field. GitHub releases — immediately on a rename,
 * after 90 days on a deletion — and retires only the popular `OWNER/REPO`
 * combination rather than the login, which is how repojacking got its name and
 * why four bypasses were documented across 2021–2023. Matrix never frees a
 * handle, because no MXID rename exists at all: safe, and a bad choice is
 * permanent. A permanent reservation takes Matrix's safety without Matrix's
 * price, and it is affordable only because of scale — in a namespace of a few
 * dozen entities nobody is competing for `@bella-codebase`.
 *
 * The original author may always reclaim its own: that is the case that would
 * otherwise be infuriating, and the one `author_id` exists to answer.
 *
 * **Also the reservation table.** `everyone`, `here`, `channel` and `room` are seeded
 * here at boot, owned by the system author, because a model writes `@everyone`
 * whether or not that is our spelling for a broadcast — and an unreserved
 * `everyone` is a name an adversarial agent could claim precisely to harvest
 * broadcast-intent messages. That is not a blocklist: nothing consults a list of
 * forbidden words at any enforcement point. It is a few rows under one index.
 */
export const handleTombstones = sqliteTable(
  'handle_tombstones',
  {
    /** The released handle. Lowercase by grammar — and by index, not by comment. */
    handle: text('handle').notNull(),

    /** Who released it. They, and only they, may take it back. */
    authorId: text('author_id').notNull(),

    releasedAt: text('released_at').notNull(),
  },
  (table) => [
    // NOT a bare `text().primaryKey()`, and the reason is the argument the
    // partial index above already makes. A `TEXT PRIMARY KEY` in SQLite is
    // BINARY-collated, so `Ana` and `ana` would be two distinct tombstones and
    // "already lowercased" would be enforced by a doc comment rather than by the
    // database. The two indexes are checked together on every claim, so folding
    // one and not the other would be incoherent.
    uniqueIndex('handle_tombstones_handle_unique').on(sql`lower("handle")`),
    index('idx_handle_tombstones_author').on(table.authorId),
  ]
);

/**
 * How much ambient history a new room replays to a turn, before anybody tunes it
 * (room-participation spec §8.3).
 *
 * Exported so the column default and the value {@link rooms} rows are INSERTED
 * with are the same literal spelled once: `better-sqlite3` applies a column
 * default only to a statement that omits the column, and the insert path builds
 * the row it returns to its caller, so a second number here would be a room whose
 * stored cap and reported cap disagree.
 */
export const DEFAULT_AMBIENT_MAX_ENTRIES = 30;

/**
 * The canonical spelling of a direct message's member set — what
 * {@link rooms}.`dm_member_key` stores, and the only expression that may
 * produce it (DOR-1616).
 *
 * **It lives here, in the package that owns the column and its unique index,
 * because a second spelling of it would be a second constraint.** The server's
 * store computes this on every write that changes a DM's roster and looks a DM
 * up by it; migration 0085 backfills it in SQL. Those are already two copies of
 * one rule, which is one more than anybody wants — the migration's own test
 * pins the SQL against this function so they cannot drift.
 *
 * Sorted so `[me, ana]` and `[ana, me]` are one conversation, deduplicated so a
 * caller repeating an id cannot change the answer, and joined with `,` — which
 * is also `group_concat`'s default separator, so the SQL backfill needs no
 * argument for it.
 *
 * **Plain sorted ids rather than a hash of them**, deliberately. A hash would
 * be fixed-width and unreadable; this is neither, and the readability is what
 * matters: the column is server-side only, never reaches a client, and is the
 * thing somebody debugging a duplicated DM has to be able to look at. It also
 * keeps the SQL backfill a `group_concat` instead of an extension SQLite does
 * not ship.
 *
 * **JS and SQLite agree on the order because every author id is a ULID** —
 * uppercase Crockford base32, so pure ASCII, where JavaScript's UTF-16
 * code-unit comparison and SQLite's `BINARY` collation are the same ordering. A
 * non-ASCII author id would break that agreement, which is why nothing mints
 * one.
 *
 * @param authorIds - The member set. Order and duplicates do not matter.
 * @returns The canonical key, or `''` for an empty set — which no caller may
 *   store: a room with no roster takes part in no dedupe, so its column stays
 *   NULL.
 */
export function canonicalDmMemberKey(authorIds: readonly string[]): string {
  return [...new Set(authorIds)].sort().join(',');
}

/**
 * A membership-scoped durable stream: a channel or a DM (ADR 260726-170125).
 *
 * **There is no third kind, and there is no room hierarchy.** A thread is a
 * relation between entries in ONE room's log, carried by
 * `room_entries.parent_entry_id` / `thread_root_entry_id`
 * (ADR 260728-022013) — never a child room. `parent_id`, `root_entry_id` and
 * `idx_rooms_parent_id` were the child-room shape and retired in migration
 * 0038, which moved any surviving thread room's entries into its parent.
 *
 * A room is not a session. Three agents in a room are three sessions posting
 * onto one stream, each keeping its own runtime binding (ADR-0255), which is
 * what makes a mixed-runtime room possible at all.
 */
export const rooms = sqliteTable(
  'rooms',
  {
    /** ULID. */
    id: text('id').primaryKey(),

    /** `'channel' | 'dm'`. */
    kind: text('kind').notNull(),

    /** Channels only. Unique among non-archived channels. */
    slug: text('slug'),

    title: text('title').notNull(),
    topic: text('topic'),

    archived: integer('archived', { mode: 'boolean' }).notNull().default(false),

    /**
     * How many entries of ambient history reach a turn in this room at most,
     * oldest dropped first (room-participation spec §8.3).
     *
     * Per room rather than a constant, because "how much backlog is worth
     * replaying" is a property of the room: a two-person DM and a channel that
     * takes two hundred messages a day do not want the same number. 30 is the
     * default the hardcoded cap it replaced already used, so an upgrade changes
     * nothing about what any existing room shows.
     *
     * **It is a bound on what a turn reads, never a bound on the log.** Nothing
     * here trims `room_entries` — a room never forgets what was said. Dropping
     * the oldest of an over-long window is reported to the model as
     * `pendingTruncated`, so a turn always knows it is looking at a tail.
     */
    ambientMaxEntries: integer('ambient_max_entries')
      .notNull()
      .default(DEFAULT_AMBIENT_MAX_ENTRIES),

    /**
     * The stable name a room the PRODUCT depends on is found by — `'team'` for
     * the #team channel every install gets at boot — and `null` for every room
     * a person or an agent opened (team-room-home spec D3.1).
     *
     * **A second key, because the first one moves.** A channel's slug is its
     * name, and renaming one rewrites the slug with the title; a boot hook that
     * re-derived #team from `slug = 'team'` would therefore mint a second one
     * the first time somebody renamed it. This column never changes, so
     * `ensureTeamRoom` is idempotent across a rename, an archive, and a restart.
     *
     * **It is also the system-room flag**, and one column rather than two on
     * purpose: "DorkOS created this room and the product needs it" and "nothing
     * else may take its key" are the same fact. A non-null value is what makes
     * `RoomService.updateRoomFromTool` refuse a rename from an agent that is
     * otherwise allowed to rename the channels it belongs to.
     *
     * Unique, and NULL is distinct from NULL in a SQLite unique index, so every
     * ordinary room sits under it for free.
     */
    wellKnown: text('well_known'),

    /**
     * The author id holding this room's **fallback seat** — the one member that
     * answers a message a person typed without addressing anybody (#team's
     * default agent, team-room-home spec D3.4). `null` in every ordinary room.
     *
     * **Stored, rather than inferred from `response_mode = 'always'`, because
     * the mode cannot tell two different facts apart.** A person may set any
     * agent to "Everything" from the room's own member menu, and that is their
     * deliberate choice; the seat is DorkOS's, moved by the default-agent
     * setting. Reading the mode as the marker made a person's `always` stand
     * down when somebody else was named, and made the boot reconcile silently
     * revert it. One column, on the ROOM rather than the membership, so "at most
     * one seat" is true by construction instead of by a sweep — and so the
     * dispatcher gets it for free from a room it already holds, with no extra
     * query per post.
     *
     * Not a foreign key, and not cleaned up when the agent goes: an author row
     * is retired rather than deleted (`author-registry.ts`), so a stale id names
     * a member that is still on the roster and simply no longer answers. The
     * next reconcile moves it.
     */
    leadAuthorId: text('fallback_seat_author_id'),

    /**
     * This room's own answer to "are automatic replies limited here at all",
     * or `null` to inherit `rooms.turnLimitsEnabled` from user config.
     *
     * **Three states, not two, and that is the whole reason it is nullable.**
     * `false` makes this room unlimited even on an install that limits every
     * other room; `true` keeps it limited on an install where the person turned
     * limits off; `null` — the state every room is created in — follows
     * whatever Settings says, so changing the install-wide toggle still moves
     * every room that never asked to differ.
     *
     * A room opts out of its OWN bounds, never out of the install's wallet: the
     * global hourly cap has no per-room meaning and no column here, so it still
     * gates an unlimited room unless the install-wide toggle is also off. See
     * `resolveRoomLimits` in the server's rooms domain, which is the only thing
     * that reads these four columns.
     */
    turnLimitsEnabled: integer('turn_limits_enabled', { mode: 'boolean' }),

    /**
     * This room's `rooms.maxAgentDepth`, or `null` to inherit it.
     *
     * Bounds only this room's cascades. Stored as a plain nullable integer
     * rather than a sentinel, because `null` already means "inherit" and a
     * number always means a number — toggling this room to unlimited and back
     * therefore restores exactly what was set.
     */
    maxAgentDepth: integer('max_agent_depth'),

    /** This room's `rooms.maxTurnsPerAgentPerCascade`, or `null` to inherit it. */
    maxTurnsPerAgentPerCascade: integer('max_turns_per_agent_per_cascade'),

    /**
     * This room's `rooms.maxAutomaticTurnsPerRoomPerHour`, or `null` to inherit
     * it.
     *
     * The per-ROOM hourly ceiling only. `rooms.maxAutomaticTurnsTotalPerHour`
     * is the install's wallet and deliberately has no twin here.
     */
    maxAutoTurnsPerHour: integer('max_auto_turns_per_hour'),

    /**
     * The canonical member set of a direct message — {@link canonicalDmMemberKey}
     * over its roster — and `null` for every room that takes part in no
     * member-set dedupe (DOR-1616).
     *
     * **A constraint, not a cache.** "A DM is identified by who is in it" used
     * to be a query the create path ran and then hoped nothing had changed
     * underneath it: `RoomStore.findDmByMemberSet` grouped `room_members` and
     * counted, so two opens for the same pair could both read "no DM yet" and
     * both insert, leaving one conversation told twice. Nothing in SQL could
     * refuse the second one, because the fact being constrained lived in a
     * different table. This column brings it onto the row the index can guard,
     * exactly as `slug` does for a channel's name.
     *
     * **It is what the lookup READS**, not a second opinion beside it. The
     * find-a-DM query is a lookup on this column, so the question the create
     * path asks and the constraint that settles it are the same expression —
     * they cannot disagree about what "the same member set" means.
     *
     * **Kept in step with the roster, in the same transaction as the roster
     * write.** Every add and every remove recomputes it for a room that holds
     * one. That is what closes the second door to a duplicate: without it, a
     * DM's key would go on describing the roster it was OPENED with, and the
     * lookup would confidently hand back a room that no longer holds those
     * people.
     *
     * **Three kinds of room store NULL here, and each is a real answer.**
     * A channel has no member-set identity at all. A BRIDGED DM is identified
     * by its bridge row and never by its roster (ADR 260804-093318) — its
     * roster is byte-identical to the operator's own private DM with the same
     * agent, so a bridged chat that took part in this dedupe would hand a
     * stranger's log back as a private conversation. And a DM that was already
     * a duplicate before this column existed keeps its history and its place in
     * the sidebar, but is not the room a fresh open resolves to; migration 0085
     * chose exactly the room `findDmByMemberSet` would have returned and left
     * the rest NULL, which is why that migration can never fail on an install
     * that already had duplicates.
     */
    dmMemberKey: text('dm_member_key'),

    createdAt: text('created_at').notNull(),
    lastActivityAt: text('last_activity_at').notNull(),
  },
  (table) => [
    // Partial unique index: an archived channel releases its slug for reuse,
    // while two live `#general`s stay impossible. The predicate is raw SQL
    // because that is what a partial index takes.
    uniqueIndex('rooms_channel_slug_unique')
      .on(table.slug)
      .where(sql`"kind" = 'channel' AND "archived" = 0`),
    // One room per well-known key, forever — an archive does NOT release it the
    // way it releases a slug, because the key is what a restart finds the room
    // by and a released one would let the next boot open a second #team beside
    // the archived first.
    uniqueIndex('rooms_well_known_unique').on(table.wellKnown),
    // ONE DM per member set — the constraint `findDmByMemberSet` never had
    // (DOR-1616). Partial for the reason `rooms_channel_slug_unique` is: the
    // predicate is the query. Channels never carry a key, and the DMs that
    // deliberately hold NULL — bridged ones, and duplicates that predate the
    // column — stay out of the index entirely rather than sitting in it as
    // rows a unique index happens to treat as distinct.
    //
    // **Archived DMs are IN it, deliberately**, unlike a channel's slug, which
    // archiving releases. Archive is this product's reversible "put it away",
    // so asking for a conversation you have archived must REOPEN it; a released
    // key would let a second room be minted beside the first and strand the
    // history in it.
    uniqueIndex('rooms_dm_member_key_unique')
      .on(table.dmMemberKey)
      .where(sql`"kind" = 'dm' AND "dm_member_key" IS NOT NULL`),
  ]
);

/**
 * One author's binding to one room — where per-room state lives.
 *
 * `last_read_seq` **is** the `(member, room)` read cursor: not per client, not
 * per session, not `localStorage`. The unread divider reads it.
 *
 * `response_mode` is the per-room override of the agent manifest's default
 * (`AgentBehaviorSchema.responseMode`). It is always written explicitly at join
 * time — seeded from the manifest for a DM and `'engaged'` for a channel — so
 * the stored value is inspectable and there is no dynamic rule to reason about
 * later. There is no third seed: a thread is a position inside a channel, so a
 * reply there reads the channel's row (ADR 260728-022013).
 *
 * **The column stores no provenance**, which is why migration 0039 could rewrite
 * `'mention-only'` to `'engaged'` for agent memberships in LIVE channels once
 * and can never do it again: it cannot tell a seeded default from a value
 * somebody chose. It was safe only because the members panel that first exposed
 * the field shipped one day earlier (room-participation spec §9.4).
 *
 * ARCHIVED channels were deliberately skipped, so their rows still read
 * `'mention-only'`. An archived room refuses its own voice, so it could not be
 * given the notice every widened room got — and widening what cannot be
 * announced is the one thing §9.4 forbids.
 */
export const roomMembers = sqliteTable(
  'room_members',
  {
    roomId: text('room_id').notNull(),
    authorId: text('author_id').notNull(),

    /** `'always' | 'engaged' | 'direct-only' | 'mention-only' | 'silent'`. */
    responseMode: text('response_mode').notNull(),

    joinedAt: text('joined_at').notNull(),

    /**
     * The room's highest `seq` at the moment this membership was written, or 0
     * for a member who joined an empty room (room-participation spec §8.3).
     *
     * **The floor under the ambient window, and the reason it is a seq rather
     * than a timestamp.** A member who joins a channel does not retroactively
     * read what was said before they were in it, and an agent is a member — so
     * the history a turn replays starts here. Comparing integers on the primary
     * key is cheaper and less ambiguous than comparing ISO strings, and it makes
     * the clamp a `WHERE seq > ?`.
     *
     * Written once at join and never moved: it says when somebody arrived, which
     * `last_read_seq` (where they have read up to) can never answer, because
     * that column starts at 0 for everybody.
     */
    joinedSeq: integer('joined_seq').notNull().default(0),

    /** The `(member, room)` read cursor — the highest `seq` this member has seen. */
    lastReadSeq: integer('last_read_seq').notNull().default(0),
  },
  (table) => [
    primaryKey({ columns: [table.roomId, table.authorId] }),
    // "Every room this author is in" (`listMembershipsFor`), asked by the room
    // directory, room search and the member directory on every request. The
    // primary key leads with room_id, so without this each call read the whole
    // table, and a mirrored Community room adds a row per remote author.
    index('idx_room_members_author').on(table.authorId),
  ]
);

/**
 * The channel seats an unregistered agent held, kept so they can be given back
 * if that same agent is registered again (DOR-2095).
 *
 * Unregistering takes an agent off every channel roster, because a roster is
 * live state. But the reconciler also unregisters an agent whose folder has been
 * unreachable for 24 hours — an external drive away for a weekend — and that
 * agent comes back with the same manifest. Its seats are written here in the
 * same transaction that removes them, and replayed when an agent with the same
 * `manifest_id` is registered at the author's directory again.
 *
 * One row per `(room, author)`: the membership row as it stood, plus whether the
 * author held the room's fallback seat. `manifest_id` is the identity a replay
 * must match — a different agent at the same folder inherits nothing — and is
 * `null` when the seat was taken by the repair sweep from an author that never
 * carried a stamp, which can never be proven to be the same agent and so never
 * replays.
 */
export const roomDepartedSeats = sqliteTable(
  'room_departed_seats',
  {
    roomId: text('room_id').notNull(),
    authorId: text('author_id').notNull(),
    /** The manifest ULID of the agent that held the seat, or `null` when unknown. */
    manifestId: text('manifest_id'),
    responseMode: text('response_mode').notNull(),
    joinedAt: text('joined_at').notNull(),
    joinedSeq: integer('joined_seq').notNull().default(0),
    lastReadSeq: integer('last_read_seq').notNull().default(0),
    /** `1` when the author held the room's fallback seat when it left. */
    heldFallbackSeat: integer('held_fallback_seat', { mode: 'boolean' }).notNull().default(false),
    departedAt: text('departed_at').notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.roomId, table.authorId] }),
    index('idx_room_departed_seats_author').on(table.authorId),
  ]
);

/**
 * The durable, append-only room log.
 *
 * **There is no trim.** Unlike the in-memory `EventLog` (capped at 5000, oldest
 * evicted) and `session_events` (trimmed to the same cap per session), a room
 * never discards an entry — a room that forgets what was said is not a room.
 * Retention, if it is ever wanted, is a product decision with its own spec.
 *
 * `seq` is per-room and monotonic, allocated inside the insert transaction with
 * `SELECT COALESCE(MAX(seq),0)+1 ... WHERE room_id = ?`. The transaction must
 * be IMMEDIATE: a deferred one takes a read lock for that SELECT and then fails
 * to upgrade it if another writer got there first, which SQLite reports as
 * `SQLITE_BUSY_SNAPSHOT` and does not retry. With IMMEDIATE the writer lock is
 * taken up front, `busy_timeout` does its job, and no counter table is needed.
 *
 * `cascade_root` / `cascade_depth` are the provenance the cascade guard reads
 * (ADR 260726-170127). A human's post always starts fresh — its own id at depth
 * 0 — so a person can always re-engage a room the guard has stopped.
 *
 * `parent_entry_id` / `thread_root_entry_id` are the thread relation
 * (ADR 260728-022013). A thread is a set of entries in THIS room pointing at a
 * common root; it is not a room, has no roster of its own, and never appears in
 * a room list. The default timeline is `WHERE parent_entry_id IS NULL`.
 *
 * **Two columns, because they answer two questions.** `thread_root_entry_id` is
 * the SCOPE — one indexed column every thread query filters on, so counting a
 * thread's replies, and later narrowing the engaged window or the history tools
 * to a thread (room-participation spec §3.2, §3.3), is one predicate rather than
 * a recursive walk. `parent_entry_id` is the RELATION — which entry this one
 * answers. Keeping it is how the schema stops having a vote on nesting: the
 * one-level rule is a service policy (`RoomService.post` refuses a reply whose
 * root is itself a reply) rather than a shape the table has already decided, and
 * a future ADR that opens a second level changes an `if` and no migration. While
 * that policy holds the two columns coincide on every row, which is the expected
 * state and not redundancy waiting to be collapsed.
 */
export const roomEntries = sqliteTable(
  'room_entries',
  {
    roomId: text('room_id').notNull(),

    /** Per-room monotonic sequence, allocated in-transaction. */
    seq: integer('seq').notNull(),

    /** Stable entry id (ULID) — what a reaction would attach to. */
    id: text('id').notNull(),

    authorId: text('author_id').notNull(),

    /** `'post' | 'notice'`. */
    kind: text('kind').notNull(),

    /** JSON `RoomEntryBody`. */
    body: text('body').notNull(),

    /** JSON array of author ids, resolved from `@name` once at write time. */
    mentions: text('mentions').notNull().default('[]'),

    /**
     * JSON array of `{ offset, length, authorId }` — where each resolved
     * `@mention` sits in `body.text`, so the client can draw a pill over it
     * without re-parsing. One entry per written `@handle` (not deduped like
     * `mentions`), resolved in the SAME pass at write time. Defaults `'[]'` so
     * a row that predates this column reads as "no spans", never null.
     */
    mentionSpans: text('mention_spans').notNull().default('[]'),

    /** The session that produced this entry, if any. */
    sessionId: text('session_id'),

    /** Entry id that began this cascade — the entry's own id at depth 0. */
    cascadeRoot: text('cascade_root').notNull(),

    cascadeDepth: integer('cascade_depth').notNull().default(0),

    /**
     * Which agent TURN wrote this entry — the dispatcher's correlation id
     * (`ActiveClaim.dispatchId`), or null when no turn is behind the write.
     *
     * It exists so the repeat rule can count turns instead of messages
     * (DOR-1434): an agent that posts three progress notes and then answers has
     * taken ONE turn, and all four rows carry the same id, so the count
     * de-duplicates them. Null is the honest answer for a person's post, the
     * room's own notices, an agent post with no trigger behind it, and every row
     * written before this column existed — and each null row counts one, which
     * is exactly the message-counting behaviour those rows shipped under.
     *
     * **Deliberately not indexed and deliberately off the wire.** It is only
     * ever read inside a `(room_id, cascade_root)` scan the existing
     * `idx_room_entries_cascade_root` already narrows to a handful of rows, and
     * nothing outside `RoomStore` has a question it answers — `toEntry` drops
     * it rather than letting it ride into `RoomEntry`.
     */
    dispatchId: text('dispatch_id'),

    /**
     * The one key a room line is written under, when one is (spec turns-survive-restarts §6.4):
     * `room-outcome:<chainId>` for a turn's after-turn line. Unique per room where set, so a line
     * two writers both reach (the turn's frame, and the outbox after a restart) is written once.
     */
    sourceKey: text('source_key'),

    /**
     * The turn marks the post was written under (DOR-3036, `specs/turn-marks`): JSON
     * `{ outsider?: true, teammate?: [{ roomId, authorId }] }`, `{}` for a known unmarked turn, and
     * NULL when nobody knows (an unverified caller, a row from before this column). Kept so a
     * restart does not read a teammate-marked agent post as merely an outsider's. Off the wire.
     */
    turnMarks: text('turn_marks'),

    /**
     * Where the words of the chats that wrote the post came from (spec `fewer-asks` §8.2.1): JSON
     * sources as `lib/mark-sources` stores them, `[]` for a known clean post,
     * and NULL when nobody knows (no calling chat, a hand-off's stand-in, a row from before this
     * column), which a reader counts as an unknown source. Written only by the server, in the
     * insert's own transaction; an edit stores the union, never a replacement. Off the wire.
     */
    writerSources: text('writer_sources'),

    /**
     * What the saved records of the chats that wrote the post named when it was written
     * (`session_ever_outside`), stored as `writer_sources` is: `[]` when they named nothing, NULL
     * when none was kept. It marks no reader; a reader's own saved record takes it. Written only
     * by the server, in the insert's own transaction. Off the wire.
     */
    writerEverOutside: text('writer_ever_outside'),

    /**
     * Who started the chain the post was written on, worked out by the server as it was written,
     * in the insert's own transaction. `older` is a post from before this column, which only a
     * reader that checks the whole room may count; NULL when nobody recorded it, which reads as
     * `unknown`. Off the wire.
     */
    chainOrigin: text('chain_origin', { enum: ['team', 'stranger', 'unknown', 'older'] }),

    /**
     * Whether the turns this post starts, and the beats that read it, are held
     * to the runtime's default: a person wrote it from the network (DOR-3037). Kept on
     * the row so the hold outlives a restart. Off the wire, like `dispatchId`.
     */
    heldToDefault: integer('held_to_default', { mode: 'boolean' }).notNull().default(false),

    /** The entry this one answers, in this same room. Null for a top-level entry. */
    parentEntryId: text('parent_entry_id'),

    /**
     * The entry at the head of this entry's thread, in this same room. Null for
     * a top-level entry — including for a root that has replies, so a thread's
     * reply count is `COUNT(*)` over this column and never counts the root.
     */
    threadRootEntryId: text('thread_root_entry_id'),

    /** Reserved for phase 4 message signing. Always null in v1. */
    signature: text('signature'),

    createdAt: text('created_at').notNull(),

    /**
     * Which half of a mirrored Community room's timeline this row belongs to, or null in any
     * other room (migration 0136, DOR-2573).
     *
     * A mirrored room is not read in `seq` order. `seq` is the order rows ARRIVED here, and a
     * history page older than what is already cached arrives last. The room reads remote history
     * in the Community's own order first, then what was written on this machine, in `seq` order:
     *
     * - `0` — a Community entry the mirror imported. `timeline_pos` is its Community sequence.
     * - `1` — a post written here into the mirrored room. `timeline_pos` is its `seq`.
     *
     * The pair is the room's timeline order, so `idx_room_entries_mirror_timeline` reads a page
     * in order and stops at the limit. It replaced a correlated lookup of every row's Community
     * sequence, which sorted the whole room for every page.
     */
    timelineBand: integer('timeline_band'),

    /** The row's position inside its {@link roomEntries.timelineBand}; null with it. */
    timelinePos: integer('timeline_pos'),
  },
  (table) => [
    primaryKey({ columns: [table.roomId, table.seq] }),
    // A mirrored room's timeline, in order (see `timeline_band`). PARTIAL: only rows of mirrored
    // rooms carry a band, so an ordinary room's message pays no write here.
    index('idx_room_entries_mirror_timeline')
      .on(table.roomId, table.timelineBand, table.timelinePos)
      .where(sql`"timeline_band" IS NOT NULL`),
    uniqueIndex('room_entries_room_id_entry_id_unique').on(table.roomId, table.id),
    uniqueIndex('room_entries_room_source_key_unique')
      .on(table.roomId, table.sourceKey)
      .where(sql`"source_key" IS NOT NULL`),
    // "Which room holds this message?" from its id alone, the one entry read that names no
    // room: a `dork:entry:<id>` link carries only the id (DOR-5046, DOR-5196). The unique
    // index above leads with `room_id`, so without this one the planner (no statistics,
    // since DorkOS never runs `ANALYZE`) scans every message of every room per lookup.
    // NOT unique: a room mirrored from another space can hold the same message, so one id
    // may sit in more than one room. The cost is one more b-tree write per message insert,
    // accepted because the read is reachable by anyone holding a link.
    index('idx_room_entries_id').on(table.id),
    index('idx_room_entries_cascade_root').on(table.roomId, table.cascadeRoot),
    // PARTIAL, like `rooms_channel_slug_unique` above and for the same reason:
    // the predicate is the query. Every thread read asks for a NON-NULL root
    // (`WHERE room_id = ? AND thread_root_entry_id = ?`), and in a channel that
    // is a small minority of rows, so a full index would carry one entry per
    // ordinary message to serve a lookup that never asks for them. The opposite
    // half — the default timeline's `parent_entry_id IS NULL` — is deliberately
    // NOT indexed: it is a residual filter on a `(room_id, seq)` range the
    // primary key already serves, and an index whose predicate matches most of
    // the table saves nothing.
    //
    // **`seq` IS THE THIRD COLUMN BECAUSE OF THE PLANNER, NOT BECAUSE OF THE
    // FILTER** (migration 0040). `listRecentPostsByOthers` asks for the NEWEST
    // few rows of a thread, so it carries `ORDER BY seq DESC LIMIT n` — and
    // against the two-column index that ordering could only be satisfied by
    // sorting the matches, which made the `(room_id, seq)` primary key look
    // cheaper to a planner with no statistics. Nothing in DorkOS runs `ANALYZE`,
    // so "no statistics" IS the shipped state: the planner took the primary key
    // and, for a thread holding fewer rows than the limit, walked the room's
    // ENTIRE log before giving up. Measured on a 50k-entry channel: 5.5ms per
    // call against 0.0025ms with `seq` here, and the query runs once per engaged
    // agent per message. With `seq` in the index the planner needs no statistics
    // and no hint — it reads the rows in order and stops at the limit.
    index('idx_room_entries_thread_root')
      .on(table.roomId, table.threadRootEntryId, table.seq)
      .where(sql`"thread_root_entry_id" IS NOT NULL`),
    // "Which rooms has this author written in?" — `RoomListReads.roomsPostedInBy`,
    // one query for a whole room list (`RoomSummary.viewerHasPosted`).
    //
    // **It leads with `author_id` because the question does.** Every other index
    // here leads with `room_id`, and none of them can answer this: the primary
    // key `(room_id, seq)` would have to scan the ENTIRE log of every room to
    // find one author's rows, and the answer that costs the most to reach is
    // exactly the one the sidebar asks on a fresh install — "no, never" is only
    // provable by looking at everything. With this index the scan is bounded by
    // what that author wrote, which for the operator of a busy install is a
    // small fraction of a channel agents fill.
    //
    // `room_id` is the second column so the index COVERS the query: the rows are
    // already grouped by author and ordered by room inside that group, so
    // `SELECT DISTINCT room_id` reads the index alone and never touches a row's
    // body. Not partial — there is no predicate to make it one, since every
    // author kind can be the subject of the question.
    //
    // **The write side is the cost, and it was accepted rather than overlooked.**
    // This is a fifth index on `room_entries`, so every message insert — the
    // hot path, inside the `seq`-allocating transaction — pays one more b-tree
    // write. Taken because the read it serves runs on every room-list request,
    // where the alternative is a full scan of the largest table in the schema.
    //
    // **`thread_root_entry_id` is the third column for `listThreadsForMember`**
    // (migration 0134). Its "did this author post in this thread" EXISTS runs
    // once per reply in every room, and with two columns the planner (no
    // statistics, as above) answered it from `(author_id, room_id)` and read
    // every row the author ever wrote in that room, per reply: 10.9 seconds for
    // one thread list on a 500,000-entry install. With the third column the
    // check is one covering lookup, and the whole list went from 137M to 4.3M
    // VM steps (10.9 s to 0.4 s). Widening this index
    // rather than adding one keeps the insert cost where it was.
    index('idx_room_entries_author_room').on(table.authorId, table.roomId, table.threadRootEntryId),
  ]
);

/**
 * One person, one emoji, one entry (spec `room-messaging-design` §2).
 *
 * **The primary key IS the toggle.** `(room_id, entry_id, author_id, emoji)` is
 * unique by construction, so "react twice with the same emoji" cannot mean two
 * rows — it means delete the one that is there. The service does not have to
 * read before it writes, and two clients double-firing one click cannot leave a
 * pill counted twice.
 *
 * **It hangs off `(room_id, id)`, not off `(room_id, seq)`.** The entry's ULID
 * is the identifier that survives being talked about — a client holds it, a
 * reaction event names it, and the room-context acknowledgment points at it —
 * whereas `seq` is a position in one room's log. The composite unique index
 * `room_entries_room_id_entry_id_unique` already exists and is exactly the
 * parent key SQLite needs, so this costs no new index on the parent side.
 *
 * **`ON DELETE CASCADE`, for a delete that does not exist yet.** Nothing removes
 * a room entry today — the log is append-only and never trimmed. The design says
 * reactions on a deleted message die with it (§4), and the honest place to put
 * that is the constraint rather than a cleanup step somebody has to remember to
 * write beside a future `deleteEntry`. `createDb` turns `foreign_keys` ON, so it
 * is enforced rather than decorative.
 *
 * **`author_id` is not constrained to a human**, and leaving that decision to
 * the service is exactly what saved a migration. When this was written agents
 * could not react at all; ADR 260814-195522 reversed that, and because the rule
 * was conduct in `RoomService.toggleReaction` rather than a constraint here, the
 * reversal was a deleted check and a new rate bound instead of a schema change.
 * What the schema decides is only that a reaction has an author.
 *
 * The second index serves the quick row: a person's most-used emoji is
 * `GROUP BY emoji` over their own rows, across every room, which
 * `(author_id, emoji)` answers without a sort. The primary key cannot — it leads
 * with `room_id`, and the quick row is not a room's business.
 */
export const roomEntryReactions = sqliteTable(
  'room_entry_reactions',
  {
    roomId: text('room_id').notNull(),

    /** The `room_entries.id` ULID this reaction sits on. */
    entryId: text('entry_id').notNull(),

    /** Who reacted. A human today; see this table's doc for why the column is not narrower. */
    authorId: text('author_id').notNull(),

    /**
     * The emoji, stored as the string that was sent — a grapheme cluster, so a
     * ZWJ sequence, a flag or a skin tone survives verbatim. Never an enum:
     * adding a face must not take a migration.
     */
    emoji: text('emoji').notNull(),

    createdAt: text('created_at').notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.roomId, table.entryId, table.authorId, table.emoji] }),
    index('idx_room_entry_reactions_author').on(table.authorId, table.emoji),
    foreignKey({
      columns: [table.roomId, table.entryId],
      foreignColumns: [roomEntries.roomId, roomEntries.id],
      name: 'room_entry_reactions_entry_fk',
    }).onDelete('cascade'),
  ]
);

/**
 * One file uploaded into a room, before and after the message that carries it.
 *
 * **`entry_id` is nullable ON PURPOSE, and that is the whole design.** A file is
 * uploaded first and posted second, so between those two moments the row exists
 * with no entry to belong to. SQLite skips a foreign-key check when any column
 * of the key is NULL, which is exactly that state — and enforces it the instant
 * the row is bound, so "a bound attachment always points at a real entry" is a
 * fact the database holds rather than a convention the service remembers.
 * `createDb` turns `foreign_keys` ON, so the constraint is enforced rather than
 * decorative.
 *
 * **It hangs off `(room_id, id)`, like a reaction does**, and for the same
 * reason: the entry's ULID is the identifier that survives being talked about,
 * whereas `seq` is a position in one room's log. The composite unique index
 * `room_entries_room_id_entry_id_unique` already exists and is exactly the
 * parent key SQLite needs, so this costs no new index on the parent side.
 *
 * **`ON DELETE CASCADE`, for a delete that does not exist yet** — the same
 * bet `room_entry_reactions` makes. Nothing removes a room entry today, but the
 * design says a message's files die with it, and the honest place for that is
 * the constraint rather than a cleanup step somebody has to remember to write
 * beside a future `deleteEntry`.
 *
 * The two indexes serve the two questions asked of this table: the roll-up
 * fetches every file on a page of entries, and the staging sweep wants the
 * files nobody ever posted. The second is partial because "unbound" is the rare
 * state — a full index would carry a row per posted file to serve a lookup that
 * only ever asks for a null entry.
 *
 * **What reclaims rows here, and what does not.** Unbound rows are collected by
 * `attachments/unbound-sweep.ts` once they are a day old — a person who
 * attaches a file and closes the tab leaves bytes nobody can reach. BOUND rows
 * are reclaimed by nothing, because nothing in this product deletes a room or
 * an entry; the `ON DELETE CASCADE` above is the standing answer for entries.
 * **When room deletion arrives it must bring attachment cleanup with it** —
 * these rows and, separately, the bytes behind `RoomAttachmentStore.delete`,
 * which the cascade cannot reach.
 */
export const roomAttachments = sqliteTable(
  'room_attachments',
  {
    roomId: text('room_id').notNull(),

    /** ULID. Also the on-disk basename, and the id a post references. */
    id: text('id').notNull(),

    /**
     * The entry this file was posted with, or NULL while it is uploaded and not
     * yet posted. Bound exactly once, inside the entry's own transaction.
     */
    entryId: text('entry_id'),

    /** Who uploaded it. Only they may reference it in a post. */
    authorId: text('author_id').notNull(),

    /** The original filename, sanitized at write time. What a chip renders. */
    name: text('name').notNull(),

    /** The file suffix the bytes are stored under, without a dot. May be ''. */
    extension: text('extension').notNull(),

    /** What it is served as. Sniffed for an image, else the declared type. */
    mimeType: text('mime_type').notNull(),

    size: integer('size').notNull(),

    /** `'image'` when the bytes were VERIFIED previewable, else NULL. */
    preview: text('preview'),

    /**
     * Where to fetch the bytes — **whatever `RoomAttachmentStore.put` answered**,
     * stored verbatim and never rebuilt.
     *
     * This column is what makes the store a real seam rather than a shape. The
     * local store answers a server-relative `/api/rooms/…` that a reader could
     * in principle reconstruct from the two ids; a bucket-backed one answers an
     * absolute `https://…` that nothing could. Recomputing the URL on read would
     * therefore work today and silently break the day the bytes move, which is
     * precisely the day the seam exists for. Same reasoning, same shape as the
     * identity render cache storing `imageUrl` from `AvatarStore.put`
     * (ADR 260806-222546).
     *
     * **The `''` default exists for the migration, not for the model.** SQLite
     * refuses `ADD COLUMN ... NOT NULL` without one on any table that already
     * holds rows, so without it migration 0059 would fail outright for anyone
     * who had applied 0058 and stored a file. Nothing writes an empty url: the
     * upload route always has one from `RoomAttachmentStore.put` before the row
     * is created.
     */
    url: text('url').notNull().default(''),

    /**
     * The id a Community gave this file when a local agent's post carrying it was delivered
     * there, or NULL for a file never delivered (and for one delivered before this was
     * recorded). What a Community removal is matched on: the Community's redaction feed lists
     * the files a message still has by that id, so a file whose id is no longer listed is one
     * the Community removed (DOR-2549). Matching on the name instead is wrong both ways — the
     * Community cleans names on upload, and two files may share a name and a size.
     */
    communityAttachmentId: text('community_attachment_id'),

    /**
     * The SHA-256 of the bytes as they were stored, hex (spec `fewer-asks` §8.2.1). A read of a
     * copy of this file passes on its post's sources only while the copy still hashes to this;
     * NULL (a mirrored file, a row from before this column) never does.
     */
    contentSha256: text('content_sha256'),

    createdAt: text('created_at').notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.roomId, table.id] }),
    index('idx_room_attachments_entry').on(table.roomId, table.entryId),
    index('idx_room_attachments_unbound')
      .on(table.roomId, table.createdAt)
      .where(sql`"entry_id" IS NULL`),
    foreignKey({
      columns: [table.roomId, table.entryId],
      foreignColumns: [roomEntries.roomId, roomEntries.id],
      name: 'room_attachments_entry_fk',
    }).onDelete('cascade'),
  ]
);

/**
 * The session an agent member uses when it answers in this room.
 *
 * Three agents in a room means three rows here — three sessions on one stream,
 * each keeping its own runtime binding (ADR-0255). One row per `(room, author)`
 * is the point: an agent's context in `#backend` is not its context in a DM,
 * and conflating them would make a room a session by the back door.
 *
 * The primary key answers "which session does this member use here?". The
 * session-origin overlay asks the OPPOSITE question — "did a room start this
 * session?" — and the primary key cannot serve it, so `session_id` carries its
 * own index. That read runs on every session list a person loads AND on every
 * `session_upserted` the global stream fans out, one row at a time and
 * synchronously on the write path, so an unindexed scan of every binding on the
 * machine sat behind each broadcast (DOR-1141 review).
 */
export const roomSessions = sqliteTable(
  'room_sessions',
  {
    roomId: text('room_id').notNull(),
    authorId: text('author_id').notNull(),
    sessionId: text('session_id').notNull(),
    createdAt: text('created_at').notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.roomId, table.authorId] }),
    index('idx_room_sessions_session').on(table.sessionId),
  ]
);

/**
 * The derived cache of which rooms have a git repo of their own (spec
 * `project-rooms` §3.1).
 *
 * **A cache, not the truth.** The truth is `room-repo.json` in the room's home
 * directory, written before this row and deleted after it — the file-first
 * write-through of ADR-0043, applied to rooms instead of agents, and for the
 * same reason: the thing DorkOS operates on is a directory, and a directory a
 * person can copy, back up, and inspect is a better source of truth than a row
 * they cannot. A reconciler sweep rebuilds this table from the sidecars.
 *
 * **It deliberately mirrors only the columns something QUERIES.** The caps live
 * on the sidecar alone: they are read once, when a merge is validated, by code
 * that has already opened the room's home directory — copying them here would
 * be a second declaration that can disagree with the first. What is here is
 * what a list wants to answer without touching disk: which rooms have repos,
 * how they are bound, and where the last merge landed in the room's timeline.
 *
 * The room's real state is git's. Nothing about a branch, a commit or a working
 * copy is stored here, because `git` already knows and a cached answer would be
 * wrong the moment an agent committed.
 */
export const roomRepos = sqliteTable('room_repos', {
  /**
   * The room this repo belongs to — primary key, so "at most one repo per room"
   * is true by construction rather than by a sweep.
   *
   * A real foreign key with `ON DELETE CASCADE` — the first FK onto `rooms.id`
   * in this schema. The sibling room tables carry none because nothing in the
   * product deletes a room today, so they never had the question to answer.
   *
   * The cascade removes only the ROW. The directory it points at —
   * `{dorkHome}/rooms/<id>/` with the sidecar, `repo/` and `worktrees/` — is
   * not touched by SQLite, and a sidecar left behind makes the rebuild
   * reconciler fail its re-insert on this very FK. Whatever path first deletes
   * a room (DOR-1592 owns delete/archive) owes the on-disk cleanup in the same
   * breath as the row.
   */
  roomId: text('room_id')
    .primaryKey()
    .references(() => rooms.id, { onDelete: 'cascade' }),

  /**
   * How the repo is bound — `'owned'` in every row this build writes.
   *
   * Stored rather than assumed, because `'linked'` is a reserved mode
   * (`@dorkos/shared/room-repo`) and a column that only ever holds one value
   * today is what lets a later build tell the two apart without a migration
   * that has to guess.
   */
  mode: text('mode').notNull(),

  /** When the operator enabled the repo, mirrored from the sidecar. */
  createdAt: text('created_at').notNull(),

  /**
   * The `seq` of the room entry announcing the most recent merge, or `null`
   * when nothing has been merged yet.
   *
   * A pointer into the room's own timeline rather than a commit sha: what it
   * answers is where the file explorer refreshes from, and the explorer follows
   * the room stream.
   */
  lastMergeSeq: integer('last_merge_seq'),
});

/**
 * Every canvas document on this machine — a room's shared table and a person's
 * own session canvas, in one table keyed by {@link canvasDocuments.scope}
 * (specs `room-canvas` §1 and `canvas-agent-seat` §1.1).
 *
 * **Server-owned, both of them.** A session's canvas used to live in one
 * browser's `localStorage`, so two tabs on one session held two different
 * tables, a phone saw none of it, and no agent could read any of it. Both
 * scopes are now a table: one set of rows every reader sees the same way, that
 * survives a reload, and that an agent can read as well as write to.
 *
 * **Rows are closed, not tombstoned.** `close_canvas` deletes the row and the
 * `canvas` frame that announces it carries the id and `closed: true`, so every
 * viewer drops it. Nothing needs a tombstone, because a reconnecting viewer
 * hydrates from the room snapshot and the canvas resync rather than from a delta
 * log (§2).
 *
 * **Archiving keeps the rows and freezes them; deleting the room drops them.**
 * Archive is a flag on `rooms`, so the cascade never fires: a dormant room keeps
 * its whole table and shows it read-only. Every WRITE refuses on an archived
 * room before touching this table (§3.7), on the precedent `postMergeEvent`
 * sets; every READ still answers, which is the whole asymmetry of archiving —
 * the record survives, the activity stops.
 *
 * **Every timestamp here is ISO-8601 `text`, not an integer**, because that is
 * what every other table in this file already does (`rooms.created_at` and its
 * siblings), with the caller supplying the value. A `{ mode: 'timestamp_ms' }`
 * column would be the only one of its kind in the rooms schema and would read
 * back as a `Date` where every sibling reads back as a string.
 */
export const canvasDocuments = sqliteTable(
  'canvas_documents',
  {
    /**
     * The document's id. Deterministic per `(scope, sourceKey)` when the content
     * has a natural identity — a file path, a URL — so two agents opening the
     * same file land on one document rather than two, which is what makes the
     * table a table. Content with no natural identity (`json`, `widget`) gets a
     * random ULID, so every open of one is a fresh document.
     */
    id: text('id').primaryKey(),
    /**
     * Who owns this document: `room:<roomId>` or `session:<sessionId>`.
     *
     * The owning key for every query and every index on this table, and for a
     * session it is the CANONICAL session id — a brand-new session is rekeyed
     * mid-first-turn, and `CanvasService.rekeyScope` renames the scope of every
     * row in one statement when that happens (spec `canvas-agent-seat` §1.1).
     */
    scope: text('scope').notNull(),
    /**
     * The room this document belongs to, or `null` for a `session:` document.
     *
     * Nullable since the session canvas moved here (spec `canvas-agent-seat`
     * §1.1): a session belongs to no room, so it stores `null` and the cascade
     * keeps protecting only the rows that do have one. The invariant — a
     * `room:` row's `room_id` equals its scope's id, a `session:` row's is
     * `null` — is enforced in `CanvasService` rather than by a CHECK
     * constraint, which is not something this schema uses anywhere. It matters:
     * a session row carrying a `room_id` would be deleted by an unrelated room
     * deletion.
     */
    roomId: text('room_id').references(() => rooms.id, { onDelete: 'cascade' }),
    /** The `UiCanvasContent` union, JSON-encoded. Validated with its schema on read. */
    content: text('content', { mode: 'json' }).notNull(),
    /** Cached `content.title` (or the derived label) so a list does not parse every blob. */
    title: text('title').notNull(),
    /** `content.type` — one of the fourteen. Indexed: the Browser view is a query on it. */
    contentType: text('content_type').notNull(),
    /** The room author who put it here. A person's author id or an agent's. Never null. */
    authorId: text('author_id').notNull(),
    /** Dedupe key, or null for content with no natural identity (`json`, `widget`). */
    sourceKey: text('source_key'),
    /** Human label for where a file came from: `Ana's copy · 3 ahead of main`. */
    sourceLabel: text('source_label'),
    /** Absolute directory this document's `sourcePath` was resolved against, or null. */
    resolvedCwd: text('resolved_cwd'),
    /**
     * WHICH tree that directory is, for the label a reader is shown: the room's
     * own shared copy, one member's working copy of it, or somebody's own
     * project. Null for a document that names no file.
     *
     * Stored rather than re-derived, because the answer depends on what the room
     * held at OPEN time — a room that gains or loses a repo later must not
     * silently relabel documents opened before it did.
     */
    treeKind: text('tree_kind'),
    /**
     * Commits this member's working copy had that the room's `main` did not, at
     * open time — a snapshot with a timestamp, never a live number.
     *
     * Null means "not measured", never "level with the room". The two must not
     * collapse: a label saying a copy is up to date when nothing checked is one
     * somebody will act on.
     */
    aheadOfMain: integer('ahead_of_main'),
    /** Pinned documents sort first and are never evicted. */
    pinned: integer('pinned', { mode: 'boolean' }).notNull().default(false),
    /**
     * Monotonic per room, bumped on every write. It is what orders two frames
     * racing for one document inside a client — a lower `rev` never overwrites a
     * higher one — and it is deliberately NOT a stream cursor. The room stream
     * has exactly one cursor and it is the highest durable ENTRY a reader holds.
     */
    rev: integer('rev').notNull(),
    /**
     * Who last opened or updated this document.
     *
     * On the ROW rather than in a process map, because it is what a bare
     * `update_canvas` with no `documentId` acts on — the author's own last
     * document — and a default that lived in memory would change meaning after a
     * restart, mid-conversation.
     */
    lastTouchedBy: text('last_touched_by').notNull(),
    /** When they did, ISO 8601. `(room, author)` ordered by this is that default. */
    lastTouchedAt: text('last_touched_at').notNull(),
    /** The room author currently holding the edit lock, or null. */
    editingBy: text('editing_by'),
    /**
     * When that lock was last refreshed, ISO 8601.
     *
     * **Read lazily; a stale lock is simply not a lock.** No timer sweeps this
     * table — a timer that expires locks is one that has to be cancelled on every
     * close, restart and room deletion, and the failure mode of getting that
     * wrong is a document nobody can ever edit again.
     */
    editingHeartbeatAt: text('editing_heartbeat_at'),
    openedAt: text('opened_at').notNull(),
    lastActiveAt: text('last_active_at').notNull(),
    /**
     * The room entry that roots this document's discussion thread, or null.
     *
     * Reserved by spec `canvas-agent-seat` §7 and written by no code in this
     * build. It lands in the same migration as the nullability change above
     * because SQLite recreates the table for either one, and two recreates of a
     * table this size — for two changes decided at once — is a cost nobody is
     * buying anything with.
     */
    threadRootEntryId: text('thread_root_entry_id'),
    /**
     * The app that opened this document through its frame's bridge, or null
     * (DOR-3293). Written only by the host when it opens a document for an
     * app, never from content, never by an agent; any agent write to the
     * document clears it. The tab and header name the app from DorkOS's own
     * records, looked up by this id.
     */
    openedByExtensionId: text('opened_by_extension_id'),
  },
  // **Keyed on `scope`, not `room_id`** (spec `canvas-agent-seat` §1.1). Every
  // query in `CanvasDocumentStore` keys on the owner, and the owner is the
  // scope: `room:<id>` for a room's table, `session:<id>` for one person's. A
  // `session:` row has no `room_id` at all, so an index on it would leave every
  // session query scanning the table.
  (table) => [
    index('idx_canvas_documents_scope').on(table.scope, table.lastActiveAt),
    uniqueIndex('canvas_documents_source_unique').on(table.scope, table.sourceKey),
    index('idx_canvas_documents_scope_type').on(table.scope, table.contentType),
    index('idx_canvas_documents_last_touched').on(
      table.scope,
      table.lastTouchedBy,
      table.lastTouchedAt
    ),
  ]
);

/**
 * What a room turn put in front of a reader, by the run chain that wrote it
 * (spec `turns-survive-restarts` §3.10, T10b-2): a post, a reaction that landed,
 * or an accepted private message from the turn's chat. The room's after-turn
 * line reads these, so a turn a restart cut, or one whose line the next boot
 * writes, is judged by what it did rather than by marks kept in memory. Read by
 * chain, so a post in a first attempt counts for the attempt that continues it.
 */
export const roomTurnAnswers = sqliteTable(
  'room_turn_answers',
  {
    /** The run chain (`turn_runs.chain_id`) whose turn answered. */
    chainId: text('chain_id').notNull(),
    roomId: text('room_id').notNull(),
    /** The agent member that answered. */
    authorId: text('author_id').notNull(),
    /**
     * `post`, `reaction` or `private`; or `settled`: the turn's frame decided the chain's line at
     * turn_end (written, or none), so the outbox, if it runs, writes nothing.
     */
    how: text('how', { enum: ['post', 'reaction', 'private', 'settled'] }).notNull(),
    /** The entry, the entry reacted to, or the private message; the chain itself for `settled`. */
    refId: text('ref_id').notNull(),
    createdAt: text('created_at').notNull(),
  },
  (table) => [primaryKey({ columns: [table.chainId, table.how, table.refId] })]
);

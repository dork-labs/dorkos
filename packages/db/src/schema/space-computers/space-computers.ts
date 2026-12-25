/**
 * The computer record and the placement (spec `space-computer-contract` §8 and
 * §9, step W5, DOR-5168): which computers this space's agents may run on, and
 * which one each agent runs on.
 *
 * Space data, kept in the machine store of the private space's home until the
 * space store holds it (item 16, ADR `261122-173853`). One writer,
 * `services/space-computers/`: linking, unlinking, presence, a person renaming
 * one, and startup. A person alone decides where an agent runs, so the
 * placement is a table here, never a field in the agent's own folder.
 *
 * @module db/schema/space-computers/space-computers
 */
import { sql } from 'drizzle-orm';
import { check, integer, sqliteTable, text, uniqueIndex } from 'drizzle-orm/sqlite-core';

/**
 * What a computer is to the space (spec §8). `own`: the home itself, one row.
 * `added`: a machine a person added (§11). `local-sealed`: the VM on this Mac
 * (§10). `cloud`: a cloud agent computer, only on a cloud home.
 */
export const SPACE_COMPUTER_KINDS = ['own', 'added', 'local-sealed', 'cloud'] as const;

/** One of {@link SPACE_COMPUTER_KINDS}. */
export type SpaceComputerKind = (typeof SPACE_COMPUTER_KINDS)[number];

const kindList = sql.raw(SPACE_COMPUTER_KINDS.map((kind) => `'${kind}'`).join(', '));

/** Crockford base32, upper case, 26 characters: a ULID, as SQLite's GLOB spells it. */
const ULID_GLOB = sql.raw(`'${'[0-9A-HJKMNP-TV-Z]'.repeat(26)}'`);

/** 32 lowercase hex characters, as SQLite's GLOB spells it. */
const HEX32_GLOB = sql.raw(`'${'[0-9a-f]'.repeat(32)}'`);

/**
 * One computer of the space. Never deleted once linked: an unlinked one is
 * marked, so its agents' runs still name it.
 */
export const spaceComputers = sqliteTable(
  'space_computers',
  {
    /** A ULID the home minted; the computer's `dork:host:` id. */
    id: text('id').primaryKey(),
    /** The channel's `computerId`, which the computer chose; null for `own`. */
    channelComputerId: text('channel_computer_id'),
    /** The name a person sees. */
    name: text('name').notNull(),
    /** See {@link SPACE_COMPUTER_KINDS}. */
    kind: text('kind', { enum: SPACE_COMPUTER_KINDS }).notNull(),
    /** For `cloud` only: the public contract's `CloudComputerSchema.id`. */
    cloudComputerId: text('cloud_computer_id'),
    /**
     * For `own` only: this install's one-way hash, as provenance lines sign it,
     * so the two names for this computer can be joined (DOR-5586 rules which
     * one `dork:host:` means).
     */
    installHostHash: text('install_host_hash'),
    /** The account id of the person who minted the link code; null when none did. */
    linkedBy: text('linked_by'),
    /** When it was linked (for `own`, when the record was made). ISO 8601 UTC. */
    linkedAt: text('linked_at').notNull(),
    /** When it was unlinked; null while linked. Never set on `own`. */
    unlinkedAt: text('unlinked_at'),
    /** When it was last present (§4.5). ISO 8601 UTC. */
    lastSeenAt: text('last_seen_at'),
    /** JSON: the features its last hello named. */
    featuresJson: text('features_json'),
    /** The DorkOS version its last hello named. */
    appVersion: text('app_version'),
    /** JSON: notable events, newest first, at most 50 (`services/space-computers/`). */
    eventsJson: text('events_json').notNull().default('[]'),
  },
  (t) => [
    // One live record per channel; an unlinked one keeps its channel id.
    uniqueIndex('space_computers_channel_unique')
      .on(t.channelComputerId)
      .where(sql`"channel_computer_id" IS NOT NULL AND "unlinked_at" IS NULL`),
    // One home.
    uniqueIndex('space_computers_one_own')
      .on(t.kind)
      .where(sql`"kind" = 'own'`),
    check('space_computers_id', sql`${t.id} GLOB ${ULID_GLOB}`),
    check('space_computers_kind', sql`${t.kind} IN (${kindList})`),
    check('space_computers_channel', sql`(${t.kind} = 'own') = (${t.channelComputerId} IS NULL)`),
    check('space_computers_cloud', sql`(${t.kind} = 'cloud') = (${t.cloudComputerId} IS NOT NULL)`),
    check(
      'space_computers_install_hash',
      sql`${t.installHostHash} IS NULL OR (${t.kind} = 'own' AND ${t.installHostHash} GLOB ${HEX32_GLOB})`
    ),
    check('space_computers_own_linked', sql`${t.kind} <> 'own' OR ${t.unlinkedAt} IS NULL`),
    check(
      'space_computers_features_json',
      sql`${t.featuresJson} IS NULL OR json_valid(${t.featuresJson})`
    ),
    check('space_computers_events_json', sql`json_valid(${t.eventsJson})`),
  ]
);

/**
 * Where each agent runs (spec §9): one row per agent placed on a computer. An
 * agent with no row runs on the home. Only a person writes or moves one.
 */
export const spaceComputerAgents = sqliteTable(
  'space_computer_agents',
  {
    /** The agent's id (a Mesh ULID). */
    agentId: text('agent_id').primaryKey(),
    /** The computer it runs on. A record is never deleted, so this always resolves. */
    hostId: text('host_id')
      .notNull()
      .references(() => spaceComputers.id, { onDelete: 'restrict' }),
    /** Its home folder on that computer, as the computer answered `agents.sync` (W11). */
    homePath: text('home_path'),
    /** Its desk on that computer, as the computer answered `agents.sync` (W11). */
    deskPath: text('desk_path'),
    /** The version of the facts last synced to that computer (W11). */
    factsVersion: integer('facts_version').notNull().default(0),
    /** When it was placed there. ISO 8601 UTC. */
    placedAt: text('placed_at').notNull(),
    /**
     * The runner lease's end as last granted, ISO 8601 UTC. Written before the
     * grant leaves, and read only to say that a lease was out when the home
     * restarted: its time is never compared (§6.5, W18).
     */
    leaseUntil: text('lease_until'),
    /** The boot of the computer the lease was last granted to (W18). */
    leaseBootId: text('lease_boot_id'),
  },
  (t) => [check('space_computer_agents_facts_version', sql`${t.factsVersion} >= 0`)]
);

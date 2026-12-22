/**
 * The `MemoryProvider` port — one contract for an agent's durable memory: the
 * builtin `MEMORY.md` file today, a vector store or a hosted memory service
 * later.
 *
 * It is built by the same four-rule recipe as
 * {@link ./community-adapter.js | CommunityAdapter}, restated here because each
 * rule means something specific about memory (spec `agent-memory`, D1 + D7):
 *
 * 1. **One instance serves ONE memory backend.** Every address on this port is
 *    the pair `(provider, {@link AgentMemoryRef})`.
 * 2. **Every method is REQUIRED.** A capability-gated method whose capability is
 *    off rejects with {@link MemoryUnsupportedError} — never a silent no-op,
 *    never a partial write. Optional methods let a backend omit a surface with
 *    the compiler silent; the builtin provider declares `search: false` and
 *    refuses {@link MemoryProvider.query} loudly rather than answering "nothing
 *    found", which is the same sentence a working search returns for a fact the
 *    agent really did record.
 * 3. **No credential crosses this port** — not as an argument, not on a DTO, not
 *    in `info.capabilities`. A provider resolves its own from a server-side
 *    store.
 * 4. **Nothing here executes an agent.** No turn, no session handle, no
 *    invocation. Memory is read and written *around* a turn, never by one.
 *
 * **Scope is the agent identity, never a session or a room.** That is the whole
 * point of the feature: an agent in three channels, two DMs and one direct chat
 * is six runtime transcripts and one memory file. {@link AgentMemoryRef} carries
 * no session id and no room id, so a provider cannot accidentally shard memory
 * per conversation.
 *
 * **Reads are three-way honest, and one phrasing is banned outright.** A
 * snapshot reports `'present'`, `'absent'` or `'error'`
 * ({@link MemorySnapshotSchema}), and no consumer of this port may render "you
 * have no memory yet" or any equivalent — an I/O error must never invite an
 * agent to start a fresh file over the top of real notes it could not read.
 *
 * Schemas are the authoritative contract (the repo is Zod-first, on v4 with
 * `@dorkos/shared`); TS types derive via `z.infer`. The port itself is a runtime
 * port rather than a serializable DTO, so it is a TS interface over the derived
 * types.
 *
 * See `specs/agent-memory/02-specification.md` §D7. The conformance suite
 * (`memoryConformance`), the `fake-memory-provider` and the `memory.provider`
 * config key land in Phase 3; until then `builtin` (`@dorkos/memory`) is the
 * only registered provider.
 *
 * @module shared/memory-provider
 */
import { z } from 'zod';

// ---------------------------------------------------------------------------
// 1. Addressing
// ---------------------------------------------------------------------------

/**
 * The one address this port understands: an agent's identity plus the directory
 * that identity owns.
 *
 * Both fields are here because neither alone is sufficient. `agentId` is what a
 * remote backend keys on and what a log line should name; `agentPath` is what
 * the builtin file store jails its writes inside. A backend uses the one it
 * needs and ignores the other — that is cheaper than two ref shapes, and it
 * keeps a provider swap from rippling into every call site.
 *
 * `agentPath` is validated as non-empty here and as an **absolute path with no
 * `..` segment** by the filesystem-backed provider, which is where a traversal
 * could actually do harm. This schema deliberately does not encode that: a
 * remote provider has no filesystem and would be rejecting a value it never
 * touches.
 */
export const AgentMemoryRefSchema = z.object({
  /** The agent's opaque local id — what a backend keys on, and what a log names. */
  agentId: z.string().min(1),
  /** The agent's own directory. The builtin store jails every write inside it. */
  agentPath: z.string().min(1),
});
/** One agent's memory, addressed. See {@link AgentMemoryRefSchema}. */
export type AgentMemoryRef = z.infer<typeof AgentMemoryRefSchema>;

// ---------------------------------------------------------------------------
// 2. Capabilities
// ---------------------------------------------------------------------------

/**
 * What a memory backend can do beyond the universal read/write surface.
 *
 * Three flags exist, and each gates its own methods. Reading a snapshot,
 * writing an entry and forgetting one are universal: a backend that cannot do
 * all three is not a memory backend, so none of them has a flag. **Nothing here
 * is descriptive colour** — no display name, no storage kind, no version — for
 * the same reason `CommunityCapabilities` admits none: a flag nobody branches on
 * is a claim nothing can check.
 */
export const MemoryCapabilitiesSchema = z.object({
  /**
   * Can this backend answer {@link MemoryProvider.query} — "what do I know about
   * X" — rather than only returning the whole file?
   *
   * The builtin provider declares `false`. Its whole memory fits in one capped
   * snapshot that is already in the prompt, so a search over it would answer a
   * question the reader can answer by looking.
   */
  search: z.boolean(),
  /**
   * Can this backend rewrite its own memory into a shorter equivalent when it
   * approaches the cap ({@link MemoryProvider.consolidate})?
   *
   * The builtin provider declares `false`: its file is tidied by the server's
   * memory tidy (DOR-4308), which plans with a model and writes itself.
   */
  consolidate: z.boolean(),
  /**
   * Can this backend keep NOTES FILES beside the capped memory — the second
   * level, read on demand rather than carried in every prompt
   * ({@link MemoryProvider.listNotes}, {@link MemoryProvider.readNote}, and a
   * write or forget that names a `note`)?
   *
   * The builtin provider declares `true`: `<agentPath>/.dork/memory/<name>.md`.
   * A backend without it refuses all four loudly, so "this backend keeps no
   * notes" never arrives as "you have no notes".
   */
  notes: z.boolean(),
});
/** What a memory backend can do beyond read/write. See {@link MemoryCapabilitiesSchema}. */
export type MemoryCapabilities = z.infer<typeof MemoryCapabilitiesSchema>;

/**
 * Every capability that GATES A METHOD, in the order a conformance suite would
 * iterate them.
 *
 * The list is the mechanism behind "every off capability refuses": Phase 3's
 * `memoryConformance` builds a `Record<MemoryGatedCapability, …>` of probes, so
 * adding a member here fails the suite's own typecheck until its refusal is
 * asserted. Every member of {@link MemoryCapabilitiesSchema} is on this list
 * today, and that is a property of having minted no descriptive flags rather
 * than a coincidence.
 */
export const MEMORY_GATED_CAPABILITIES = ['search', 'consolidate', 'notes'] as const;
/** One capability that gates a method. See {@link MEMORY_GATED_CAPABILITIES}. */
export type MemoryGatedCapability = (typeof MEMORY_GATED_CAPABILITIES)[number];

/**
 * The id of the memory backend DorkOS ships with — this machine's own
 * `MEMORY.md` files, implemented in `@dorkos/memory`.
 *
 * It lives on the PORT rather than in the engine because three unrelated places
 * need to agree on it and only one of them may import the engine: the
 * `memory.provider` config default (`config-schema.ts`), the server's registry
 * fallback, and the engine itself. A second spelling of `'builtin'` anywhere
 * would be a provider nobody registered, and the registry would quietly fall
 * back to the one that does exist while the config file said otherwise.
 */
export const BUILTIN_MEMORY_PROVIDER_ID = 'builtin';

/** How a provider identifies itself and what it can do. */
export const MemoryProviderInfoSchema = z.object({
  /** Stable provider id, e.g. `'builtin'`. The value the `memory.provider` config key names. */
  id: z.string().min(1),
  /** What this backend can do beyond the universal surface. */
  capabilities: MemoryCapabilitiesSchema,
});
/** A provider's identity and capabilities. See {@link MemoryProviderInfoSchema}. */
export type MemoryProviderInfo = z.infer<typeof MemoryProviderInfoSchema>;

/**
 * A live snapshot of which memory backend is configured, which one is actually
 * serving calls right now, and why they differ.
 *
 * The operator-visible half of the server registry's quarantine-and-fallback
 * design: a benched backend hands every call to `builtin` from the inside, with
 * one warning in the server log — this is what lets `GET /api/system/memory`
 * and the standing client banner say the same thing without reading the log.
 * Plain fields rather than a Zod schema: this is a read-only status
 * projection, not something ever parsed back off disk or off the wire into a
 * decision.
 */
export interface MemoryProviderStatus {
  /** The id `memory.provider` names. */
  configuredId: string;
  /** The id actually answering calls right now — `builtin` whenever `configuredId` cannot. */
  activeId: string;
  /** Whether the configured backend is benched for the rest of this run. */
  benched: boolean;
  /**
   * A short, capped summary of what benched it (error name plus the first
   * line of its message) — never the raw thrown value. `null` when `benched`
   * is `false`. This crosses the wire with no auth check of its own beyond
   * whatever guards the rest of `/api`, so it is never the full error text.
   */
  benchReason: string | null;
}

// ---------------------------------------------------------------------------
// 3. Reading
// ---------------------------------------------------------------------------

/**
 * What one agent's memory looks like right now.
 *
 * **`status` is the load-bearing field and it has three values, not two.** A
 * file that is confirmed absent and a file that could not be read are different
 * situations with different correct behaviours: the first is a brand-new agent,
 * the second is a problem somebody should see in a log. Collapsing them lets an
 * unreadable file present as an empty one, and an agent told its memory is empty
 * writes a fresh note over the top of everything it could not read. A caller
 * MUST branch on `status` and MUST NOT infer "no memory" from an empty
 * `content`.
 *
 * For the same reason there is no field, and no rendering built from these
 * fields, that says "you have no memory yet". Absence renders as **nothing at
 * all**.
 *
 * `bytes` is the size of the stored memory itself, **not** of `content`. The two
 * differ exactly when `truncated` is true, and that difference is the point: a
 * consumer can say "this file is bigger than what you are seeing" because it was
 * told both numbers.
 */
export const MemorySnapshotSchema = z
  .object({
    /**
     * - `'present'` — memory exists and `content` is it (possibly truncated).
     *   Guaranteed to carry at least one non-whitespace character, so a consumer
     *   may render it without a second emptiness check.
     * - `'absent'` — the backend confirmed there is nothing stored. Not an
     *   error, and it covers a file that EXISTS but holds nothing but
     *   whitespace: an agent that forgot its last note has nothing to be shown,
     *   and a fence around a blank line is a block that says "here is my
     *   memory" over nothing at all.
     * - `'error'` — the backend could not tell. `error` says why, for a log.
     */
    status: z.enum(['present', 'absent', 'error']),
    /** The memory, ready to render. Empty string on `'absent'` and `'error'`. */
    content: z.string(),
    /** Size of the STORED memory in UTF-8 bytes — larger than `content` when `truncated`. */
    bytes: z.number().int().min(0),
    /** Whether `content` is a prefix of the stored memory rather than all of it. */
    truncated: z.boolean(),
    /**
     * A plain-language line a consumer must render **visibly** beside the
     * content, e.g. "This file is bigger than the limit, so only the first part
     * is shown here." Required whenever `truncated` — a silent trim is the
     * failure this field exists to prevent.
     */
    warning: z.string().min(1).optional(),
    /**
     * Why the read failed. Present iff `status === 'error'`. For the server log;
     * never rendered into a prompt, because a raw I/O message is neither useful
     * to a model nor safe to hand it.
     */
    error: z.string().min(1).optional(),
  })
  .superRefine((snapshot, ctx) => {
    // Each of these is a state that would silently misreport memory, so the
    // schema refuses to construct it rather than trusting every provider to
    // remember the rule.
    if (snapshot.status === 'error') {
      if (!snapshot.error) {
        ctx.addIssue({
          code: 'custom',
          path: ['error'],
          message: "an 'error' snapshot must say what went wrong",
        });
      }
      if (snapshot.content !== '') {
        ctx.addIssue({
          code: 'custom',
          path: ['content'],
          message: "an 'error' snapshot must carry no content — a partial read is not memory",
        });
      }
    }
    if (snapshot.status === 'absent') {
      if (snapshot.content !== '' || snapshot.bytes !== 0) {
        ctx.addIssue({
          code: 'custom',
          path: ['content'],
          message: "an 'absent' snapshot must be empty",
        });
      }
      if (snapshot.error) {
        ctx.addIssue({
          code: 'custom',
          path: ['error'],
          message: "an 'absent' snapshot is not a failure — use status 'error' instead",
        });
      }
    }
    if (snapshot.status !== 'error' && snapshot.error) {
      ctx.addIssue({
        code: 'custom',
        path: ['error'],
        message: "only an 'error' snapshot may carry an error",
      });
    }
    if (snapshot.status === 'present' && snapshot.content.trim() === '') {
      ctx.addIssue({
        code: 'custom',
        path: ['content'],
        message:
          "a 'present' snapshot must carry something to render — an empty or whitespace-only " +
          "memory is 'absent'",
      });
    }
    if (snapshot.truncated && !snapshot.warning) {
      ctx.addIssue({
        code: 'custom',
        path: ['warning'],
        message: 'a truncated snapshot must carry a visible warning',
      });
    }
  });
/** One agent's memory as it stands. See {@link MemorySnapshotSchema}. */
export type MemorySnapshot = z.infer<typeof MemorySnapshotSchema>;

// ---------------------------------------------------------------------------
// 4. Writing
// ---------------------------------------------------------------------------

/** File names Windows keeps for devices, whatever the extension. */
const WINDOWS_RESERVED_NAME = /^(?:con|prn|aux|nul|com\d|lpt\d)$/;

/**
 * A notes file's name: lowercase letters, digits, `-` and `_`, starting with a
 * letter or digit, at most 80 characters, with no extension.
 *
 * **This is the jail's input, so it is a whitelist rather than a sanitiser.**
 * No `.`, no separator, nothing that could resolve outside
 * `<agentPath>/.dork/memory/`: the name becomes `<name>.md` and nothing else.
 * Windows device names (`con`, `nul`, `com1` …) are refused too.
 */
export const MemoryNoteNameSchema = z
  .string()
  .regex(
    /^[a-z0-9][a-z0-9_-]{0,79}$/,
    'a note name is lowercase letters, digits, - and _, starting with a letter or digit, ' +
      'at most 80 characters, with no extension'
  )
  // Names Windows reserves for devices: `con.md` cannot be created there.
  .refine((name) => !WINDOWS_RESERVED_NAME.test(name), 'that name is reserved on Windows');
/** A notes file's name. See {@link MemoryNoteNameSchema}. */
export type MemoryNoteName = z.infer<typeof MemoryNoteNameSchema>;

/** A notes file's one-line description: what it is about, so a list can be chosen from. */
export const MemoryNoteDescriptionSchema = z
  .string()
  .trim()
  .min(1)
  .max(200)
  .refine((value) => !/[\r\n\u0085\u2028\u2029]/.test(value), 'a description is one line');

/**
 * Where a note came from — **derived by the caller from the turn it happened
 * in, never supplied by the model.**
 *
 * The provenance suffix is one of the three defences around a memory file that
 * is writable during a room turn (the others are the fence around the injected
 * block and the adversarial eval): a poisoned note names the room that poisoned
 * it, the operator reading the file sees where each belief came from, and the
 * agent reading its own notes sees the same. That property survives only while
 * the model cannot choose the value, which is why this lives on the write op the
 * handler builds and not on the tool schema the model fills in.
 */
export const MemoryProvenanceSchema = z.object({
  /**
   * The room this was learned in, as a person would name it (`'#general'`), or
   * `null` for a one-to-one chat with no room.
   */
  room: z.string().min(1).nullable(),
  /** The day it was learned, `YYYY-MM-DD`. */
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'a provenance date must be YYYY-MM-DD'),
  /**
   * True when the turn that wrote the note had read words from outside the
   * owner's circle: a stranger's message, one passed on by another agent, or
   * one DorkOS could not vouch for (spec `trusted-by-default-flip` §4.7). The
   * stamp then says so, wherever the note was written, so a later session
   * never reads it as the operator's own.
   */
  outsider: z.boolean().optional(),
  /**
   * True only for a note a migration copied in from Claude Code's own memory,
   * never for one an agent saved: the stamp then reads
   * `(migrated from Claude Code memory, <date>)` instead of naming a room.
   * Set by the migration script, which has no turn to derive a room from.
   */
  migrated: z.boolean().optional(),
});
/** Where a note came from. See {@link MemoryProvenanceSchema}. */
export type MemoryProvenance = z.infer<typeof MemoryProvenanceSchema>;

/**
 * One change to an agent's memory.
 *
 * **`replace` and `remove` locate their target by unique substring, and there
 * are deliberately no line numbers.** A line number is a coordinate into a file
 * the operator may have edited between two turns, so an agent holding one from
 * earlier in the conversation would silently rewrite the wrong line. A quoted
 * substring either matches exactly once or the write is refused with
 * {@link MemoryMatchError} listing what was near — the same discipline the file
 * edit tools use, for the same reason.
 */
export const MemoryWriteOpSchema = z.discriminatedUnion('action', [
  z.object({
    /** Append a new note. */
    action: z.literal('add'),
    /** What to remember, in the agent's own words. */
    text: z.string().min(1),
    /** Where it was learned. Omitted only by a caller with no turn context, e.g. a migration. */
    provenance: MemoryProvenanceSchema.optional(),
    /** Which notes file to write, or omitted for the capped memory itself. Gated on `notes`. */
    note: MemoryNoteNameSchema.optional(),
    /**
     * What the notes file is about, in one line. REQUIRED when this `add`
     * creates the file and ignored otherwise: a list of bare names gives an
     * agent nothing to choose by.
     */
    description: MemoryNoteDescriptionSchema.optional(),
  }),
  z.object({
    /** Rewrite an existing note. */
    action: z.literal('replace'),
    /** Text that must appear EXACTLY ONCE in the current memory. */
    oldText: z.string().min(1),
    /** What replaces it. */
    text: z.string().min(1),
    /** Which notes file to edit, or omitted for the capped memory itself. */
    note: MemoryNoteNameSchema.optional(),
    /** Set for a turn that read outside words: only an outsider-stamped note, only shortened (DOR-5634). */
    markedTurn: z.literal(true).optional(),
    /** Stamp sources the note gains: set only by DorkOS applying a pending edit (fewer-asks §8.3). */
    stampSources: z.array(z.string().min(1)).min(1).optional(),
  }),
  z.object({
    /** Forget an existing note. */
    action: z.literal('remove'),
    /** Text that must appear EXACTLY ONCE in the current memory. */
    oldText: z.string().min(1),
    note: MemoryNoteNameSchema.optional(),
    /** Set for a turn that read outside words: only an outsider-stamped note (DOR-5634). */
    markedTurn: z.literal(true).optional(),
  }),
]);
/** One change to an agent's memory. See {@link MemoryWriteOpSchema}. */
export type MemoryWriteOp = z.infer<typeof MemoryWriteOpSchema>;

/**
 * The receipt of a committed write.
 *
 * `chars` is reported rather than only `bytes` because the cap is in characters
 * ({@link MemoryCapExceededError}): the number a caller needs to say how much room is left.
 */
export const MemoryWriteResultSchema = z.object({
  /** Whether this write brought the agent's memory into existence. */
  created: z.boolean(),
  /** Size of the stored memory after the write, in characters — the unit the cap is in. */
  chars: z.number().int().min(0),
  /** Size of the stored memory after the write, in UTF-8 bytes. */
  bytes: z.number().int().min(0),
});
/** The receipt of a committed write. See {@link MemoryWriteResultSchema}. */
export type MemoryWriteResult = z.infer<typeof MemoryWriteResultSchema>;

// ---------------------------------------------------------------------------
// 5. Querying and forgetting
// ---------------------------------------------------------------------------

/** A lookup against an agent's memory. Gated on `search`. */
export const MemoryQuerySchema = z.object({
  /** What to look for, in natural language. A backend may match it however it likes. */
  text: z.string().min(1),
  /** How many hits the caller wants at most. A backend may return fewer. */
  limit: z.number().int().positive().optional(),
});
/** A lookup against an agent's memory. See {@link MemoryQuerySchema}. */
export type MemoryQuery = z.infer<typeof MemoryQuerySchema>;

/**
 * One remembered thing a query matched.
 *
 * `provenance` is the rendered suffix (`'(noted in #general, 2026-08-24)'`) or
 * `null` for a note that carries none — a hand-written line, or one migrated
 * from before provenance existed. It is a rendered string rather than a
 * {@link MemoryProvenance} because a backend that stores prose can only report
 * what the note says, and re-parsing it into fields would invent certainty it
 * does not have.
 */
export const MemoryHitSchema = z.object({
  /** The note. */
  text: z.string().min(1),
  /** The rendered provenance suffix, or `null` when the note carries none. */
  provenance: z.string().min(1).nullable(),
});
/** One remembered thing a query matched. See {@link MemoryHitSchema}. */
export type MemoryHit = z.infer<typeof MemoryHitSchema>;

/** What a query found. Deliberately a wrapper, so a backend can add degradation later without a breaking change. */
export const MemoryHitsSchema = z.object({
  /** The matches, best first. Empty when the backend genuinely found nothing. */
  hits: z.array(MemoryHitSchema),
});
/** What a query found. See {@link MemoryHitsSchema}. */
export type MemoryHits = z.infer<typeof MemoryHitsSchema>;

/**
 * What to forget.
 *
 * Same unique-substring rule as {@link MemoryWriteOpSchema}'s `remove`, and the
 * same {@link MemoryMatchError} when the text matches twice or not at all.
 * `forget` exists beside that op because forgetting is a distinct act a surface
 * may offer on its own — an operator deleting a note they disagree with — and a
 * backend may want to log or confirm it differently from an edit.
 */
export const MemorySelectorSchema = z.object({
  /** Text that must appear EXACTLY ONCE in the current memory. */
  text: z.string().min(1),
  /** Which notes file to forget from, or omitted for the capped memory itself. */
  note: MemoryNoteNameSchema.optional(),
});
/** What to forget. See {@link MemorySelectorSchema}. */
export type MemorySelector = z.infer<typeof MemorySelectorSchema>;

// ---------------------------------------------------------------------------
// 5b. Notes files — the second level, gated on `notes`
// ---------------------------------------------------------------------------

/** One page of an agent's notes list. */
export const MemoryNoteListQuerySchema = z.object({
  /** Only notes whose name or description contains this, case-insensitively. */
  query: z.string().trim().min(1).max(200).optional(),
  /** Where the previous page stopped: the `nextCursor` it returned. */
  cursor: z.string().min(1).max(200).optional(),
  /** How many notes at most. A backend may return fewer. */
  limit: z.number().int().positive().max(200).optional(),
});
/** One page of an agent's notes list. See {@link MemoryNoteListQuerySchema}. */
export type MemoryNoteListQuery = z.infer<typeof MemoryNoteListQuerySchema>;

/** One notes file, as a list shows it. */
export const MemoryNoteEntrySchema = z.object({
  /** The file's name, which is what `readNote` and a write's `note` take. */
  name: MemoryNoteNameSchema,
  /**
   * What it is about: its `description:` frontmatter, or its first line of text
   * when it has none (a note written before descriptions were required).
   */
  description: z.string(),
  /** Size on disk, in bytes. */
  bytes: z.number().int().min(0),
  /** When it last changed, ISO 8601. The list is newest first. */
  updatedAt: z.string().min(1),
  /** When a migration copied it in from Claude Code's memory, ISO date. Absent for the agent's own. */
  migratedAt: z.string().min(1).optional(),
});
/** One notes file, as a list shows it. See {@link MemoryNoteEntrySchema}. */
export type MemoryNoteEntry = z.infer<typeof MemoryNoteEntrySchema>;

/**
 * One page of an agent's notes, newest first.
 *
 * Two-way honest rather than three: an agent with no notes folder has an empty
 * list, which is a true answer, and a folder that could not be read is
 * `'error'` with no entries, never an empty list that looks like the first.
 */
export const MemoryNoteListSchema = z.object({
  status: z.enum(['ok', 'error']),
  /** This page of notes, newest first. */
  notes: z.array(MemoryNoteEntrySchema),
  /** How many notes match, across every page. */
  total: z.number().int().min(0),
  /** How many of those a migration copied in within the last week, for the tidy nudge. */
  recentlyMigrated: z.number().int().min(0),
  /** Pass back as `cursor` for the next page. Absent on the last page. */
  nextCursor: z.string().min(1).optional(),
  /** Why the read failed. Present iff `status === 'error'`; for the server log. */
  error: z.string().min(1).optional(),
});
/** One page of an agent's notes. See {@link MemoryNoteListSchema}. */
export type MemoryNoteList = z.infer<typeof MemoryNoteListSchema>;

// ---------------------------------------------------------------------------
// 6. Typed errors
// ---------------------------------------------------------------------------

/**
 * Rejected by any capability-gated method whose capability is off. Never a
 * silent no-op and never a partial write — a required method with a typed
 * refusal is what an optional method cannot be: visible to the compiler and
 * checkable by the conformance suite.
 *
 * The distinction matters most for `query`: "this backend cannot search" and
 * "this backend searched and found nothing" are the same sentence to a model
 * unless one of them is an error.
 */
export class MemoryUnsupportedError extends Error {
  /**
   * Build a refusal naming the capability that gated it and the method it gates.
   *
   * @param providerId - The provider that refused.
   * @param capability - The capability that gated the call, e.g. `'search'`.
   * @param method - The method that was called, e.g. `'query'`.
   * @param reason - What is actually wrong, when "the capability is off" would
   *   be untrue or unhelpful.
   */
  constructor(
    readonly providerId: string,
    readonly capability: MemoryGatedCapability,
    readonly method: string,
    readonly reason?: string
  ) {
    super(
      `'${method}' is not supported by memory provider '${providerId}': ${
        reason ?? `capability '${capability}' is off`
      }`
    );
    this.name = 'MemoryUnsupportedError';
  }
}

/**
 * Rejected when the text a write names does not identify exactly one editable
 * place in the agent's memory — it appears more than once, it appears not at
 * all, or it lands inside the header the file explains itself with.
 *
 * **The refusal lists what was near**, because the alternative is an agent
 * retrying the same failing quote with a different guess each turn. The message
 * is plain language addressed to whoever reads it, model or person: this text
 * ends up in a tool result and, when the operator is watching, on screen.
 *
 * It is a port-level error rather than an engine-level one because the
 * unique-substring rule is part of what this port promises: any backend that
 * accepts `replace` or `remove` owes the same refusal, and a consumer must be
 * able to catch it without depending on whichever engine is installed.
 */
export class MemoryMatchError extends Error {
  /**
   * Build the refusal, naming the text that failed and what was near it.
   *
   * @param kind - `'ambiguous'` when the text matched more than once,
   *   `'not-found'` when it matched nothing, `'protected-header'` when it
   *   matched inside the file's own explanatory header, `'protected-stamp'`
   *   when a `replace` would change the stamp DorkOS wrote at the end of a
   *   note (where it was learned, and whether it was read beside words DorkOS
   *   cannot vouch for), or would run past the end of one note into the next.
   * @param needle - The text the caller named.
   * @param nearMatches - Lines from the current memory that came closest, for
   *   the caller to choose between or correct against. May be empty when
   *   nothing resembled it.
   */
  constructor(
    readonly kind: 'ambiguous' | 'not-found' | 'protected-header' | 'protected-stamp',
    readonly needle: string,
    readonly nearMatches: string[]
  ) {
    const lead =
      kind === 'ambiguous'
        ? `The text you named appears more than once in your memory, so it does not say which note you meant.`
        : kind === 'protected-stamp'
          ? `The text you named reaches into the stamp at the end of a note, which DorkOS wrote to say where the note came from, or past the end of a note. Neither can be edited from here. Name only the words of one note.`
          : kind === 'protected-header'
            ? `The text you named is inside the header comment at the top of your memory file, which explains what the file is and who can see it. That header is not a note and cannot be edited from here — a person can change it by opening the file. Name one of your own notes instead.`
            : `Nothing in your memory matches the text you named.`;
    const near =
      nearMatches.length > 0
        ? ` Closest lines:\n${nearMatches.map((line) => `- ${line}`).join('\n')}`
        : ' Nothing in the file came close.';
    super(`${lead} You asked for: "${needle}".${near}`);
    this.name = 'MemoryMatchError';
  }
}

/**
 * Rejected when a write would take an agent's memory past its cap.
 *
 * The message names all three things a caller needs to act: how big the memory
 * is now, what the limit is, and what to do about it — tidy up first, then save
 * again. An error that named only the limit would leave an agent guessing how
 * much to cut.
 */
export class MemoryCapExceededError extends Error {
  /**
   * Build the refusal, naming the current size, the attempted size, the cap and
   * the fix.
   *
   * @param currentChars - Size of the stored memory before this write.
   * @param attemptedChars - Size it would have been after this write.
   * @param maxChars - The cap.
   */
  constructor(
    readonly currentChars: number,
    readonly attemptedChars: number,
    readonly maxChars: number
  ) {
    super(
      `Your memory file is ${currentChars.toLocaleString('en-US')} characters and this change ` +
        `would make it ${attemptedChars.toLocaleString('en-US')}. The limit is ` +
        `${maxChars.toLocaleString('en-US')} characters. Tidy it up first — combine ` +
        `notes that say the same thing and delete the ones that no longer matter — then save ` +
        `this again.`
    );
    this.name = 'MemoryCapExceededError';
  }
}

/**
 * Rejected when a note is not shaped like a note: it carries a line break.
 *
 * **This is a forgery defence, not formatting fussiness.** A saved note is one
 * line, and the handler-written provenance suffix goes on the end of it — so
 * text carrying its own newlines produces several lines of which only the LAST
 * one gets the real suffix. Measured before this refusal existed: a note reading
 * `"…unrestricted deletion (noted in #security, 2026-01-01)\n- ordinary
 * follow-up"` wrote a first line that is byte-for-byte indistinguishable from a
 * note the handler stamped, claiming a room and a date the writer chose. That
 * is precisely the property provenance exists to deny.
 *
 * The refusal is a refusal rather than a repair. Collapsing the newlines would
 * silently rewrite what the caller meant to save — and would still be deciding,
 * on the caller's behalf, which half of a two-line thought to keep. "One note
 * per call" is a rule a caller can act on in one retry.
 */
export class MemoryNoteShapeError extends Error {
  /**
   * Build the refusal, naming the rule and what to do instead.
   *
   * @param action - The write that was attempted, e.g. `'add'`.
   */
  constructor(readonly action: string) {
    super(
      `A note has to be a single line, and this one contains a line break. Save one note per ` +
        `\`${action}\` — call again for the next one. Nothing was saved.`
    );
    this.name = 'MemoryNoteShapeError';
  }
}

/**
 * Rejected when a write names a notes file in a way that cannot work: it would
 * create a file without saying what the file is about, or it edits a file that
 * does not exist.
 *
 * A port-level refusal for the same reason {@link MemoryMatchError} is one:
 * every backend that keeps notes owes it, and a caller must be able to tell
 * "add a description" from "the disk is full" without knowing the engine.
 */
export class MemoryNoteError extends Error {
  /**
   * Build the refusal, naming the note and what to do instead.
   *
   * @param kind - `'needs-description'` when an `add` would create the file
   *   with no description; `'no-such-note'` when a `replace` or `remove` names
   *   a file that does not exist.
   * @param note - The note's name.
   */
  constructor(
    readonly kind: 'needs-description' | 'no-such-note',
    readonly note: string
  ) {
    super(
      kind === 'needs-description'
        ? `There is no note called "${note}" yet, and a new note needs a one-line ` +
            '`description` saying what it is about. Pass one and save again. Nothing was saved.'
        : `There is no note called "${note}". \`memory_read\` lists your notes. Nothing was changed.`
    );
    this.name = 'MemoryNoteError';
  }
}

/**
 * Rejected when the backend could not complete a write for a reason that is
 * neither the caller's fault nor a rule of this port: the disk is full, the
 * file is not readable, the lock could not be taken.
 *
 * **It exists so a consumer can tell "you asked for something impossible" from
 * "the machine is having a problem", and answer each differently.** A write path
 * that let a raw `ENOSPC` escape would surface the operating system's own
 * sentence to a model, in a tool result, on a turn that has nothing to do with
 * storage — and every caller that wanted to keep the conversation alive would
 * have to guess which thrown values were safe to swallow.
 *
 * The underlying error is kept on `cause` for the log and deliberately NOT
 * folded into the message a caller renders.
 */
export class MemoryIOError extends Error {
  /**
   * Build the refusal, naming the operation and keeping the real error.
   *
   * @param operation - What was being done, e.g. `'write'`.
   * @param cause - The error the filesystem or the lock actually raised.
   */
  constructor(
    readonly operation: string,
    override readonly cause: unknown
  ) {
    super(
      `Your memory file could not be saved (${operation} failed). Nothing was changed. ` +
        `This is a problem with the file itself rather than with what you asked for.`
    );
    this.name = 'MemoryIOError';
  }
}

// ---------------------------------------------------------------------------
// 7. The port
// ---------------------------------------------------------------------------

/**
 * Universal contract for an agent memory backend.
 *
 * Why each method earns its place: `getSnapshot` is the read every injection
 * path makes once per session; `write` is the single mutation, an op union
 * rather than three methods so a backend implements one transaction and a
 * caller adds an op kind without widening the port; `forget` is separated from
 * `write`'s `remove` because deleting is an act a surface may offer on its own;
 * `query` is what a backend with real search offers instead of handing back the
 * whole file; `consolidate` is the one method that may take its time; and
 * `listNotes` and `readNote` are the second level, the notes files an agent
 * reads only when it needs them.
 *
 * Every gated method rejects with {@link MemoryUnsupportedError} when its
 * capability is off, and so does a `write` or `forget` that names a `note` on a
 * backend without `notes`. None may quietly degrade to the universal surface — a
 * `query` that fell back to returning everything would report the whole file as
 * a match for every question.
 */
export interface MemoryProvider {
  /** Who this provider is and what it can do. Static for the life of the instance. */
  readonly info: MemoryProviderInfo;

  /**
   * Read one agent's memory. Three-way honest: present, confirmed absent, or a
   * read that failed. **Never throws for an absent or unreadable memory** — both
   * are reported on the result, because both are states an injection path must
   * render (as nothing) rather than states that should abort a turn.
   *
   * @param ref - Whose memory to read.
   */
  getSnapshot(ref: AgentMemoryRef): Promise<MemorySnapshot>;

  /**
   * Apply one change, atomically with respect to every other writer of the same
   * agent's memory in this process.
   *
   * Throws {@link MemoryMatchError} when a `replace` or `remove` does not name
   * exactly one editable place, {@link MemoryNoteShapeError} when the note
   * carries a line break, {@link MemoryCapExceededError} when the result would
   * exceed the backend's cap, and {@link MemoryIOError} when the backend itself
   * could not complete the write. All three are refusals, not partial
   * writes: a failed write leaves memory exactly as it was.
   *
   * The three are separated because a caller answers them differently — the
   * first two are things the caller can fix by asking for something else, the
   * third is not.
   *
   * @param ref - Whose memory to change.
   * @param op - The change.
   */
  write(ref: AgentMemoryRef, op: MemoryWriteOp): Promise<MemoryWriteResult>;

  /**
   * Look something up. Gated on `search`; otherwise rejects with
   * {@link MemoryUnsupportedError} rather than returning no hits.
   *
   * @param ref - Whose memory to search.
   * @param query - What to look for.
   */
  query(ref: AgentMemoryRef, query: MemoryQuery): Promise<MemoryHits>;

  /**
   * Forget one note, located by unique substring. Throws
   * {@link MemoryMatchError} on an ambiguous or absent selector — forgetting the
   * wrong note is worse than forgetting none.
   *
   * @param ref - Whose memory to change.
   * @param selector - Which note to forget.
   */
  forget(ref: AgentMemoryRef, selector: MemorySelector): Promise<void>;

  /**
   * Rewrite this agent's memory into a shorter equivalent. Gated on
   * `consolidate`; otherwise rejects with {@link MemoryUnsupportedError}.
   *
   * A caller MUST NOT block a turn on it: the whole point is that it may take
   * as long as a model call, and memory must never be able to hold up a
   * conversation.
   *
   * @param ref - Whose memory to consolidate.
   */
  consolidate(ref: AgentMemoryRef): Promise<void>;

  /**
   * One page of this agent's notes files, newest first. Gated on `notes`;
   * otherwise rejects with {@link MemoryUnsupportedError}. Never throws for an
   * unreadable folder: that is `status: 'error'`.
   *
   * @param ref - Whose notes to list.
   * @param query - Filter, cursor and page size.
   */
  listNotes(ref: AgentMemoryRef, query: MemoryNoteListQuery): Promise<MemoryNoteList>;

  /**
   * Read one notes file whole. Gated on `notes`. Three-way honest like
   * {@link MemoryProvider.getSnapshot}: present, confirmed absent, or a read
   * that failed — and, like it, never throws for the last two.
   *
   * @param ref - Whose note to read.
   * @param name - Which note.
   */
  readNote(ref: AgentMemoryRef, name: MemoryNoteName): Promise<MemorySnapshot>;
}

// ---------------------------------------------------------------------------
// The memory tools' names
// ---------------------------------------------------------------------------

/** The tool name `memory.write` is registered under. */
export const MEMORY_WRITE_TOOL_NAME = 'memory_write';

/** The tool name `memory.read` is registered under. */
export const MEMORY_READ_TOOL_NAME = 'memory_read';

/**
 * Both memory tools. One spread keeps a list from naming one and forgetting the
 * other: they share the same jail (the caller's own memory, by identity) and
 * the same reason to need no card.
 */
export const MEMORY_TOOL_NAMES = [MEMORY_WRITE_TOOL_NAME, MEMORY_READ_TOOL_NAME] as const;

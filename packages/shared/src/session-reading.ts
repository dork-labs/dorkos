/**
 * The live reading of a turn: what a session is doing right now, as the
 * projector derives it (`SessionStatus.activity` and `SessionStatus.phase`).
 * The rules that set and clear them are in `session-activity.ts`.
 *
 * A leaf module (zod only), so the session stream may import it. Import these
 * from `@dorkos/shared/session-stream`, which re-exports them beside the status
 * they live on.
 *
 * @module shared/session-reading
 */
import { z } from 'zod';
import { extendZodWithOpenApiOnce } from './zod-openapi.js';

extendZodWithOpenApiOnce();

/**
 * What a session is doing RIGHT NOW, structured rather than phrased.
 *
 * Only the two facts the server can actually know: which tool the session most
 * recently started, and the one argument of it a person would recognize (a file
 * name, a command excerpt). No prose rides the wire — the client owns the
 * wording, so a reading minted by an older server never puts stale copy on a
 * newer screen, and a consumer that is not a cockpit (a menu bar, a bot) can
 * phrase it its own way.
 *
 * The `toolName` is whatever the session's own runtime calls it, verbatim:
 * claude-code's `Bash`, codex's synthesized `Shell`/`ApplyPatch`, opencode's
 * lowercase `bash`, an MCP server's `mcp__slack__send_message`. Normalizing it
 * here would throw away the only thing a client can honestly fall back on when
 * it does not recognize the tool.
 */
export const SessionActivitySchema = z
  .object({
    /** The tool the session most recently started, named as its runtime names it. */
    toolName: z.string(),
    /**
     * The one human-relevant argument, when the input carried one a reader
     * would recognize — a file's basename, a command's first line, a search
     * pattern, a host. Absent when the tool takes no such argument, or when the
     * input could not be read: a client says less rather than inventing it.
     */
    target: z.string().optional(),
  })
  .openapi('SessionActivity');

/** Inferred type for {@link SessionActivitySchema}. */
export type SessionActivity = z.infer<typeof SessionActivitySchema>;

/**
 * What KIND of thing a live turn is doing right now (DOR-3065): thinking
 * (`reasoning`), running a tool (`tool`), or writing its answer (`text`).
 *
 * Coarser than {@link SessionActivitySchema} and wider: it also covers the
 * stretches of a turn no tool runs in, which is what lets a client tell a
 * session that is thinking from one that is talking.
 */
export const SessionPhaseSchema = z.enum(['reasoning', 'tool', 'text']).openapi('SessionPhase');

/** Inferred type for {@link SessionPhaseSchema}. */
export type SessionPhase = z.infer<typeof SessionPhaseSchema>;

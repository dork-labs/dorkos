/**
 * The turn port's closed list of refusals (spec `turns-survive-restarts`
 * §3.1, as `space-computer-contract` §6.5 and §17.1 amend it). Kept apart so
 * `turn-port.ts`, which is over its line limit, does not grow; it re-exports
 * everything here. The run record's own words (statuses, endings, waits) are
 * in `run-schemas.ts`, a leaf the session stream reads too.
 *
 * @module shared/turn-port-vocab
 */
import { z } from 'zod';

/**
 * Why the computer face refused a start (spec §3.1). It has no "waiting"
 * answer: waiting is decided on the space side before the computer face is
 * asked (spec §3.5). Closed: each reason says what happens to the run.
 *
 * - `already_held`: the computer side already holds THIS `runId`: a repeated
 *   start (§6.2), or a hand-over racing a launch the dispatcher still holds.
 *   No second turn starts and no transition is written: the run keeps its
 *   status, and the `start_turn` handler keeps waiting for the `started`
 *   fact. It is not answered as `accepted`.
 * - `chat_busy`: a live run of the chat holds it, and this run's words stay
 *   at their source (no queue row). The run stays `queued` (on a Mac it never
 *   left it; for a remote computer the handler writes transition 8), and the
 *   handler tries again with backoff, without counting attempts, bounded by
 *   the run's `notAfter`. Words that belong in a composer are queued as a row
 *   instead and never refused for a busy chat, and a chat busy with no run
 *   behind it (a summary, an open ask) is never `chat_busy`.
 * - `agent_paused`: the agent is paused and the turn is a person's own chat.
 *   The caller sees today's `AGENT_PAUSED` refusal (§3.5).
 * - The door's own refusals, each answered before the chat is bound or
 *   anything is queued (`launch-session.ts`): `invalid_agent_path` (no
 *   registered agent there), `unknown_runtime`, `room_session_moved` (a room
 *   conversation kept in the room's files), `desk_not_own` (the turn would
 *   stand in a room's files, or in a folder that is not its agent's), and
 *   `account_not_allowed` (the account may not work in this project).
 * - `package_command_unavailable`: the person's message runs an installed
 *   package command whose verified install is gone or changed (DOR-4440).
 * - `runtime_mismatch`: the start asked for one runtime, and its agent's home
 *   is placed on a computer that runs another (`COMPUTER_RUNTIME_MISMATCH` in
 *   `launch-session.ts`). Asking again cannot change that, so it is a refusal,
 *   not a failure retried with backoff.
 * - `chat_moved`: an agent's run was sent to a chat whose work already went on
 *   in a new chat because its account was out, and the moves cannot be
 *   followed: they lead in a circle, too far, or to a chat the run may not
 *   write into (DOR-5190). Admission's own refusal, never the computer's.
 * - `account_out`: a person's own turn in a chat whose account is out
 *   (DOR-5190). It is never moved without them: the chat's usage limit is
 *   written, so the composer offers the continue choices. Admission's own.
 * - `chat_not_found`, `chat_not_reachable`: a `watcher-wake` start for a chat not bound
 *   here, or whose launch origin is not in `MESSAGEABLE_ORIGINS` (one-wake §5.3). The computer's.
 * - `rules_missing`: another computer holds no valid rules copy for this run
 *   (`space-computer-contract` §5.2, §5.6). The `start_turn` handler sends the
 *   copy again and repeats the start once; a second one sends the run back to
 *   `queued`, waiting `computer_not_ready`. Never cancelled.
 * - `not_this_computer`: the start reached a computer that holds no runner
 *   lease for the agent (§9). The run goes back to `queued`, waiting `moving`
 *   until a status from the agent's computer names the lease. Never cancelled.
 *
 * Every other reason cancels the run, with the reason kept in
 * `ending_detail`. None is ever carried as `ended` with `refused`, which
 * stays the runtime's own refusal (DOR-2994).
 *
 * Where a refusal cancels from depends on who writes `queued` → `starting`.
 * On a Mac the dispatcher hook writes it when the launch begins, so a door
 * refusal cancels the run from `queued` (row 5). For a remote computer the
 * space side has already written `starting`, so it cancels from `starting`
 * (row 9).
 */
export const RefusalReasonSchema = z.enum([
  'already_held',
  'chat_busy',
  'agent_paused',
  'invalid_agent_path',
  'unknown_runtime',
  'room_session_moved',
  'desk_not_own',
  'account_not_allowed',
  'runtime_mismatch',
  'package_command_unavailable',
  'chat_moved',
  'account_out',
  'chat_not_found',
  'chat_not_reachable',
  'rules_missing',
  'not_this_computer',
]);

/** Why a start was refused. See {@link RefusalReasonSchema}. */
export type RefusalReason = z.infer<typeof RefusalReasonSchema>;

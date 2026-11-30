/**
 * Static configuration for the Claude Code runtime — capability flags, and the
 * one reading of them that answers "is this mode id one I run?".
 *
 * @module services/runtimes/claude-code/runtime-constants
 */
import type { RuntimeCapabilities } from '@dorkos/shared/agent-runtime';
import type { PermissionMode, PermissionModeId } from '@dorkos/shared/types';
import { PermissionModeSchema } from '@dorkos/shared/schemas';

/**
 * Claude Code's `dontAsk` mode, "Never ask": what the agent's own allow rules
 * permit runs, and everything the Default mode would ask a person about is
 * refused instead (the SDK's "deny if not pre-approved"). DorkOS's own gate
 * refuses it too, should the CLI ever hand it a call (`resolveModeDecision`).
 *
 * Only a person sets it: `session_start` will not name it for another chat, and
 * a chat in it may only start chats that cannot ask either
 * (`mcp-tools/session-start-permission.ts`).
 */
export const NEVER_ASK_MODE_ID = 'dontAsk';

/**
 * Static Claude Code capabilities.
 *
 * `permissionModes.values[].id` mirrors the Claude Agent SDK's `PermissionMode`
 * union. Every mode the SDK takes is declared, `dontAsk` included since DOR-2838
 * ({@link NEVER_ASK_MODE_ID}); it was left out until then only because nobody had
 * needed it (research/20260315_agent_runtime_permission_modes.md recommended it).
 *
 * `features` is the typed extension point for Claude-specific UI metadata.
 * Only keys with an actual consumer (current or planned in task #12 —
 * `ChatStatusSection` and friends) belong here; see ADR 0256.
 */
export const CLAUDE_CODE_CAPABILITIES: RuntimeCapabilities = {
  type: 'claude-code',
  supportsToolApproval: true,
  supportsCostTracking: true,
  supportsResume: true,
  supportsMcp: true,
  supportsManagedMcpServers: true,
  supportsQuestionPrompt: true,
  supportsPlugins: true,
  supportsAccounts: true,
  // This adapter CAN hold one process across many turns: `SessionPump` owns it,
  // `SessionTurnWindows` cuts the turns out of its output, and
  // `PersistentDispatch` is the path a message takes to reach it (spec
  // `persistent-session-runtime` §P3).
  //
  // The capability says the adapter is able to, not that every session does.
  // Whether a given session holds its process is the operator's setting
  // `runtimes.claudeCode.persistentSession`, which ships ON since it graduated
  // (spec `full-power-defaults`, D1) — so on a default install sessions DO go
  // warm, and `getSessionWarmth` reports the real thing rather than a uniform
  // `cold`. It is still per session and still readable as `false`: a chat keeps
  // the path it started on, so a `cold` answer stays a normal one.
  //
  // Two consequences of how that opt-in is read, both deliberate, both spelled
  // out in `sessions/persistent-dispatch.ts`: turning it ON takes effect at a
  // session's next message, and turning it OFF does not take a session that is
  // already warm back — it keeps its process until the idle reap, an eviction, a
  // warm-ceiling reclaim, or a restart. A measurement run that flips the flag
  // off must reap or restart before it can claim it is measuring the other path.
  supportsPersistentSession: true,
  // Both land in P4: `deliverIntoTurn(mode: 'steer')` rides the persistent pump's
  // held `streamInput` (task 4.1), and `deliverIntoTurn(mode: 'stage')` reaches
  // the transcript with `shouldQuery: false` (task 4.2). A capability is what this
  // adapter DOES, and it now does both.
  supportsSteer: true,
  supportsContextStaging: true,
  // Shipped (DOR-2065): a warm process holding background work is written to
  // `messaging/background-work-ledger.ts`, and the boot after a restart wakes
  // each chat it names (`session/runtime-turns/wake-cut-short-work.ts`).
  wakesForLostBackgroundWork: true,
  // Measured on CLI 2.1.304 (spec `turns-survive-restarts` §7.6, T18): the CLI
  // writes its transcript as the turn runs, so a turn killed mid-tool leaves the
  // cut call on disk. `--resume` then writes a result for that call saying its
  // outcome is unknown, and the agent checked what it had done, redid the cut
  // step and finished, in all three tries.
  continuesInterruptedTurn: true,
  // The FLOOR, not the answer: `ClaudeCodeRuntime.getCapabilities` overrides it
  // to `'attachments'` whenever the composition root handed the runtime a
  // `SessionAttachmentStore`. Wired without one there is nowhere to put a
  // picture, and `'none'` is then the truth.
  //
  // What it used to mean: a `Read` of a PNG produced an image block that both
  // readers filtered away (`extractToolResultText` live,
  // `extractToolResultContent` in the transcript), so the most ordinary media
  // case of all three runtimes was discarded without a word on the DEFAULT
  // runtime. `tool-result-images.ts` + `media-capture.ts` read it now, on both
  // paths (ADR 260901-135657, DOR-1664).
  mediaOutput: 'none',
  // DorkOS credits ride the Anthropic Messages API Claude Code already speaks
  // (ADR 261001-000811): a credits session runs in the DorkOS-owned credits
  // folder with the endpoint and token in its environment, and is refused,
  // never moved, when no live token can be had (`messaging/launch-resolver.ts`).
  credits: { protocol: 'anthropic-messages', scope: 'conversation' },
  // Native git is suppressed via `excludeDynamicSections` (ADR-0273 A2), so the
  // server injects all context kinds from the bag — none are runtime-native.
  nativeContext: [],
  permissionModes: {
    supported: true,
    default: 'default',
    values: [
      {
        id: 'default',
        label: 'Default',
        description: 'Prompt on tool use and respect project permission settings.',
        stop: 'ask',
        asks: 'always',
        reach: 'edit',
        promise: 'Asks before it edits a file or runs a command.',
      },
      {
        // A setting INSIDE the Ask stop, not a stop of its own: declared after
        // `default`, so the stop still means Default and this is the switch
        // beneath it (`resolveTrustStops`, first declared wins).
        //
        // `asks: 'always'` and `reach: 'edit'` are Default's level on purpose,
        // and they are what every power rule reads (`isNoLooserThan`,
        // `clampModeToCeiling`, the `session_start` ceiling). This mode runs
        // exactly what Default runs without a person and refuses the rest, so
        // it must rank no looser than Default anywhere. Declaring the literal
        // `asks: 'never'` would rank it ABOVE Default: a ceiling recorded from
        // it would admit Accept edits and Auto on another agent's turn, and a
        // stranger's ceiling would push it down to Default, which asks. Where
        // it differs from Default (it refuses instead of asking) is read by
        // id, in the Claude Code adapter only.
        //
        // Declared after Default also keeps it out of a ceiling's substitutes:
        // the two rank the same, so a mode the ceiling refuses is replaced by
        // Default, the first declared, and never quietly by this one.
        id: NEVER_ASK_MODE_ID,
        label: 'Never ask',
        // Never "everything else is refused": reads inside the agent's own
        // folder still run, whatever its rules say (DOR-3292).
        description: 'Never prompts. Refuses tools your settings don’t allow.',
        stop: 'ask',
        asks: 'always',
        reach: 'edit',
        promise: 'Reads in its own folder still run, whatever its rules say.',
      },
      {
        id: 'acceptEdits',
        label: 'Accept edits',
        description: 'Auto-accept file edits; still prompt for other tools.',
        stop: 'act',
        asks: 'when-risky',
        reach: 'edit',
        promise: 'Edits files on its own. Asks before it runs a command.',
      },
      {
        // The one mode that is not a trust level: `axis: 'working'` takes it off
        // the dial and puts it beside the composer, where a person switches it on
        // for a stretch of work rather than leaving a session parked at it (spec
        // `trust-dial`, decision 1). `stop: 'ask'` stays honest for the surfaces
        // that still have to place it — plan changes nothing until the person
        // approves the plan it hands back.
        id: 'plan',
        label: 'Plan',
        description: 'Read-only planning mode — the agent cannot execute tools.',
        stop: 'ask',
        axis: 'working',
        asks: 'always',
        reach: 'read',
        promise: 'Reads and plans only. Nothing changes until you approve the plan.',
      },
      {
        id: 'bypassPermissions',
        label: 'Bypass permissions',
        description: 'Skip all tool approval prompts — use only in trusted contexts.',
        stop: 'autonomy',
        asks: 'never',
        reach: 'everything',
        // No softening clause (DOR-1754). This sentence is what the consent
        // dialog reads out at the moment somebody turns the stop on, and it
        // used to end "Still asks when it needs your call" — which contradicts
        // `asks: 'never'` and read like the safer stop below it.
        promise:
          'Edits files and runs commands on its own, including outside this project. It will not stop to ask you.',
      },
      {
        // Research preview, and the middle stop's intelligence rather than a
        // stop of its own (spec `trust-dial`, decision 1). `asks: 'when-risky'`
        // is measured, not assumed: under `auto` the classifier resolves most
        // calls, and DorkOS still raises an approval card for the ones it
        // escalates (`resolveModeDecision` in `messaging/interactive-handlers`).
        id: 'auto',
        label: 'Auto',
        description:
          'A safety classifier approves or denies tool calls automatically — fewer interruptions on long autonomous runs. Research preview.',
        stop: 'act',
        asks: 'when-risky',
        reach: 'edit',
        promise: 'Edits files on its own and weighs each command, asking you about the risky ones.',
      },
    ],
    // The SDK's deny tool result carries a free-text reason the agent receives
    // verbatim (DOR-825). Declared explicitly, though it also happens to be
    // the default, so the capability is documented rather than implied.
    denyReason: true,
  },
  // Effort is real at the API here, and the per-model rungs come from the model
  // catalog (`ModelOption.supportedEffortLevels`) — both gates apply. The
  // `claude-accounts` section is the relocated billing-account feature, which
  // reads its live account list from `GET /api/config`, not from here.
  settings: {
    configSection: 'claudeCode',
    supportsEffort: true,
    sections: [{ kind: 'claude-accounts' }],
  },
  // Claude fulfills `compact` by sending the bare `/compact` prompt through its
  // existing send path (DOR-109 task 2.1, ADR-0273); `executeCommandIntent`
  // carries that body.
  commandIntents: { compact: { supported: true } },
  // Deny rules keep file tools off the shared protected list (`secret-files/`,
  // `messaging/directory-grants.ts`), and below Full the shell hook asks before a
  // protected read (`shell-guard/`). Below Full the agent's own setup stays closed
  // (`folder-settings/own-folder-open.ts`).
  // Proved in `__tests__/safety-guards.test.ts`.
  guards: { protectedPaths: true, ownFolder: true },
  // `session_status.costUsd` is the session's running total; a turn's own share is `turnCostUsd`.
  costUsdIsRunningTotal: true,
  features: {
    /** Claude loads named skills from `.claude/skills/` (SDK `Options.skills`). */
    claudeSkills: true,
    /** Claude's pre/post/session hook events stream through tool call cards. */
    claudeHooks: true,
    /** Claude scans `.claude/commands/` and the SDK's slash-command registry. */
    claudeSlashCommands: true,
  },
};

/**
 * Turn a mode id from anywhere into one this adapter may hand the Agent SDK.
 *
 * A permission-mode id is whatever its own runtime declared, so the ids that
 * travel through the settings store, a PATCH body and `SessionOpts` are plain
 * {@link PermissionModeId} strings — `test-mode` persists `always-allow` in the
 * very same text column (DOR-885). What reaches `Options.permissionMode`,
 * `resolveModeDecision` and the auto-mode guard cannot be: those read a mode by
 * NAME, off the closed {@link PermissionModeSchema} union. This is the one
 * place the wide id becomes the narrow one, and it does it by a CHECK rather
 * than by an assertion.
 *
 * `PermissionModeSchema` is the right authority here precisely because it is
 * the union of ids the Agent SDK accepts — every id in it is a mode this
 * adapter can send.
 *
 * An id outside it falls back rather than travelling on, and the fallback can
 * only ever be SAFER: callers pass Claude Code's declared default (`'default'`,
 * its most cautious mode), so an unrecognized id asks about everything instead
 * of reaching an SDK that would fail the whole turn on a value it has never
 * heard of.
 *
 * Unreachable in normal operation — `PATCH /api/sessions/:id` already refuses
 * an id the session's own runtime does not declare — but a settings row can be
 * written before any runtime is bound, so the type is honest about what can
 * arrive.
 *
 * @param id - A mode id from a request, the settings store, or a runtime.
 * @param fallback - The mode to use when `id` is absent or not one the SDK takes.
 * @returns A mode id the Agent SDK accepts.
 */
export function narrowToClaudeCodeMode(
  id: PermissionModeId | undefined,
  fallback: PermissionMode
): PermissionMode {
  const parsed = PermissionModeSchema.safeParse(id);
  return parsed.success ? parsed.data : fallback;
}

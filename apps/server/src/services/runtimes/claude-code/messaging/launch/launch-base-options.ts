/**
 * The SDK options every Claude Code launch starts from: the fixed switches, the
 * system prompt and the process environment, before `resolveLaunch` layers the
 * resume, model, permission, folder and hook settings on top. Split out of
 * `launch-resolver.ts` to keep it under the line limit; it decides nothing the
 * resolver did not already decide, it only spells the options.
 *
 * @module services/runtimes/claude-code/messaging/launch/launch-base-options
 */
import type { Options } from '@anthropic-ai/claude-agent-sdk';
import { childEnvironment } from '../../../shared/runtime-environment-config.js';
import { turnReferenceEnv } from '../../../shared/references/turn-reference-env.js';
import { hasUnmovedClaudeMemory } from '../../claude-memory-folder.js';
import { forCredits } from '../credits-launch.js';

/** What the base options are built from, all already resolved by `resolveLaunch`. */
export interface BaseLaunchInput {
  /** The directory the turn launches in, already gated. */
  effectiveCwd: string;
  /** The system-prompt append, agent memory included. */
  systemPromptAppend: string;
  /** The id the turn was sent under. */
  sessionId: string;
  /** The Mesh id of the agent the token is minted for, when there is one. */
  meshAgentId: string | undefined;
  /** The anchored agent's home, when the turn acts as an agent. */
  turnAgentPath: string | null | undefined;
  /** The Claude Code account folder this launch runs and bills on. */
  accountRoot: string;
  /** The credits endpoint and token on a credits launch, else `undefined`. */
  creditsEnv: Record<string, string> | undefined;
  /** `CLAUDE_CONFIG_DIR`, always spelled out (`claudeConfigDirEnv`). */
  accountEnv: { CLAUDE_CONFIG_DIR: string | undefined };
  /** A stored credential resolved into `ANTHROPIC_API_KEY`, or `{}`. */
  claudeCredentialEnv: Record<string, string>;
  /** This session's freshly minted agent identity token, or `{}`. */
  agentTokenEnv: Record<string, string>;
  /** The Claude Code binary to run, when configured. */
  claudeCliPath: string | undefined;
}

/**
 * The SDK options a launch starts from.
 *
 * @param input - The values `resolveLaunch` resolved for this launch
 */
export function baseLaunchOptions(input: BaseLaunchInput): Options {
  const { effectiveCwd, systemPromptAppend, sessionId, turnAgentPath, accountRoot } = input;
  return {
    cwd: effectiveCwd,
    includePartialMessages: true,
    promptSuggestions: true,
    agentProgressSummaries: true,
    // Stream subagent text deltas (tagged with parent_tool_use_id) so the operator
    // can watch what a subagent is doing, not just a progress spinner. Mapped to
    // `subagent_text_delta` events in sdk-event-mapper.ts (SDK 0.2.119+).
    forwardSubagentText: true,
    settingSources: ['local', 'project', 'user'],
    systemPrompt: {
      type: 'preset',
      preset: 'claude_code',
      append: systemPromptAppend,
      // Move the preset's native working-directory/auto-memory/git sections out of
      // the system prompt so DorkOS's own server-derived <git_status> block is the
      // single source of truth there (ADR-0273 decision A2). The SDK re-injects
      // them as the first user message rather than dropping them, which is why
      // auto-memory is switched off separately, in the env below.
      excludeDynamicSections: true,
    },
    toolConfig: { askUserQuestion: { previewFormat: 'html' } },
    // Send the plugin list over stdin instead of on the command line (SDK
    // 0.3.261). ADR-0239 activates every enabled marketplace plugin through
    // `options.plugins`, and that array is an unbounded, person-controlled
    // count of absolute paths under `<dorkHome>/plugins/`. Windows has a hard
    // command-line length limit, so with enough plugins installed the CLI stops
    // starting at all — on the one platform whose desktop build has no confirmed
    // end-user install to notice. Loading is otherwise identical.
    //
    // `initializationResult().plugins_applied` is NOT a success signal, whatever
    // its name suggests: it says the CLI read and acted on this list, not that
    // every entry loaded. It was observed `true` beside a `plugin_errors` entry
    // of `path-not-found`. Read `plugin_errors` for whether a plugin is actually
    // there.
    pluginDelivery: 'initialize',
    env: forCredits(
      input.creditsEnv,
      childEnvironment('claude-code', 'turn', {
        DORKOS_SESSION_ID: sessionId,
        // The agent the token below is minted for, and this install's space,
        // for signatures (provenance v2); left out when unknown.
        ...turnReferenceEnv(input.meshAgentId),
        CLAUDE_CODE_EMIT_SESSION_STATE_EVENTS: '1',
        // Keeps the task and todo tools on the model's surface. SDK 0.3.233 took
        // TodoWrite / TaskCreate / TaskUpdate / TaskGet / TaskList off the DEFAULT
        // tool set on every newer model, and 0.3.268 restated that as a positive
        // list ending at Opus 4.7 / Sonnet 4.6 / Haiku 4.5. DorkOS builds its whole
        // task and todo surface by watching those exact tool names go past
        // (`sdk/build-task-event.ts`, `sessions/task-reader.ts`), so without this
        // the model simply never calls them, the todo panel and the Tasks surface
        // stay empty forever, and nothing errors. The env var is the only lever
        // that does not cost something else: `allowedTools` is an auto-approval
        // list rather than an access list, so naming tools there widens
        // auto-approval (DOR-519, recorded in ADR-0070),
        // and `tools` would mean declaring a whole base tool set DorkOS has never
        // taken a position on. Fixture-fed tests cannot catch a regression here —
        // fixtures keep supplying the blocks a real model would have stopped
        // sending — so this is verified by one live turn per bump.
        CLAUDE_CODE_ENABLE_TODO_TOOLS: '1',
        // **One memory per agent: Claude Code's own auto-memory is off for every
        // turn that runs as an agent** (ADR 261017-153539). An agent's memory is its DorkOS
        // memory, `MEMORY.md` plus its notes files, written through
        // `memory_write` with stamps and the outsider rule. Left on, Claude Code
        // keeps a second, unstamped memory per folder and splits the notes in two.
        // `excludeDynamicSections` does NOT do this: it only moves the
        // auto-memory section into the first user message (SDK 0.3.280 docs on
        // `systemPrompt`). The variable beats every setting layer, including
        // `autoMemoryEnabled: true`. Two cases keep Claude Code's memory: a
        // plain-folder session, which has no DorkOS memory to use instead, and an
        // agent whose old Claude Code notes have not been copied over yet, so an
        // upgrade never hides them. In the env, so it is in the relaunch digest.
        ...(turnAgentPath && !hasUnmovedClaudeMemory(accountRoot, turnAgentPath)
          ? { CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1' }
          : {}),
        // NOTE: an inherited MCP_TOOL_TIMEOUT is deliberately passed through
        // untouched. DorkOS used to raise it to the approval hold's cap, because
        // the variable governs every MCP server in the subprocess and a low value
        // killed held destructive calls mid-wait (DOR-987). The `dorkos` server now
        // declares its own per-call ceiling instead (`mcp-tools/tool-timeout.ts`),
        // so the operator's value applies to the external server they lowered it
        // for and to nothing else.
        // The account, ALWAYS spelled out (see `claudeConfigDirEnv`) so it is never
        // inherited from `process.env`. That is load-bearing for D8: rename and
        // fork point the in-process SDK at an account by mutating
        // `process.env.CLAUDE_CONFIG_DIR` process-globally for the duration of the
        // call (`claude-config-env-lock.ts`), and a query spawning inside that
        // window must not pick the transient value up. The two changes are safe
        // only together — do not separate them.
        ...input.accountEnv,
        // Resolved credential (if any) wins over an inherited ANTHROPIC_API_KEY.
        ...input.claudeCredentialEnv,
        // This session's freshly minted agent identity token (or nothing).
        ...input.agentTokenEnv,
      })
    ),
    ...(input.claudeCliPath ? { pathToClaudeCodeExecutable: input.claudeCliPath } : {}),
  };
}

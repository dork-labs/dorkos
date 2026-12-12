/**
 * Span names and the attribute allowlist for DorkOS tracing.
 *
 * This module is the single source of truth for WHAT a span may record. The
 * file span processor filters every exported span's attributes through
 * {@link ALLOWED_ATTRIBUTE_KEYS}, so a debug trace can only ever contain the
 * keys named here — durations, counts, opaque ids, and coarse enums. Prompts,
 * file paths, tokens, env, hostnames, usernames, and session content have no
 * key to ride on and are dropped even if a future seam sets them by mistake.
 *
 * @module services/telemetry/attributes
 */

/** Stable span names, one per instrumented seam. */
export const SPAN = {
  /** Interactive session turn orchestration (trigger-turn). */
  SESSION_TURN: 'session.turn',
  /** A single AgentRuntime `sendMessage` invocation (the runtime boundary). */
  RUNTIME_SEND_MESSAGE: 'runtime.send_message',
  /** Publishing a message onto the relay bus. */
  RELAY_DISPATCH: 'relay.dispatch',
  /** A scheduled or manual task run. */
  TASK_RUN: 'task.run',
} as const;

/**
 * The complete set of attribute keys a DorkOS span may carry. Every value is an
 * opaque id, a count, a duration, or a coarse enum — never user content. This
 * set IS the no-PII contract: {@link ALLOWED_ATTRIBUTE_KEYS} enforces it at the
 * export seam.
 */
export const ATTR = {
  /**
   * Opaque session id (random UUID / run id) for correlating spans in a file.
   * The one allowlisted key carrying an id rather than a count/enum: it MUST
   * stay an opaque identifier — never a filesystem-derived or otherwise
   * content-bearing value — which is a precondition on any future runtime.
   */
  SESSION_ID: 'dorkos.session_id',
  /**
   * Opaque `dsp_`-prefixed dispatch correlation id; joins spans to the NDJSON
   * log lines of the same dispatch.
   *
   * Admissible on the same grounds as {@link ATTR.SESSION_ID} and no others: it
   * is random, opaque, and derives from nothing — not a path, not a name, not a
   * session id. `isDispatchId` from `lib/identity/dispatch-id` makes that
   * checkable rather than asserted.
   *
   * This is the bridge that closes the gap ADR 260711-154514 recorded as an
   * accepted negative. Spans stay FLAT: no `startActiveSpan`, no context
   * propagation, no span tree. The dispatch id is what joins them.
   */
  DISPATCH_ID: 'dorkos.dispatch_id',
  /** Runtime type, e.g. `'claude-code'` | `'codex'` | `'opencode'`. */
  RUNTIME: 'dorkos.runtime',
  /** Number of stream events observed during a runtime turn. */
  EVENT_COUNT: 'dorkos.event_count',
  /** Coarse relay subject bucket: `'system'` | `'agent'` (never the raw subject). */
  SUBJECT_KIND: 'dorkos.subject_kind',
  /** Number of relay endpoints a publish was delivered to. */
  DELIVERED_TO: 'dorkos.delivered_to',
  /** Task trigger: `'scheduled'` | `'manual'`. */
  TASK_TRIGGER: 'dorkos.task_trigger',
  /** Task dispatch path: `'relay'` | `'direct'`. */
  TASK_DISPATCH: 'dorkos.task_dispatch',
  /**
   * Why a run took the direct path — one of `RelayDispatchRefusal`'s five
   * states (DOR-1636). Set only when the answer was `'direct'`, because
   * "it rode the bus" has no reason to give. Coarse by construction: an
   * enum member, never an id, a path or a subject.
   */
  TASK_DISPATCH_REASON: 'dorkos.task_dispatch_reason',
} as const;

/**
 * Every OpenTelemetry GenAI attribute name DorkOS sets, in one place (DOR-5006).
 * Set on the runtime-turn span so an operator's own trace or OTLP stack reads
 * agent turns with the standard names. Each value is a coarse enum, an opaque
 * id or a number from the turn usage fold, never a prompt, an output, a tool
 * argument or a path.
 *
 * Names follow OpenTelemetry semantic conventions 1.43 (the GenAI group, now
 * kept in its own repository). Pinned as our own strings, not imported, so an
 * upstream rename changes what we send only when this block changes. A future
 * `$ai_*` mapping (analytics plan T11) reads the same fold and these names.
 *
 * Content keys (`gen_ai.input.messages`, `gen_ai.output.messages`,
 * `gen_ai.system_instructions`, tool arguments and results) are deliberately
 * absent, so the allowlist drops them.
 */
export const GEN_AI = {
  /**
   * What the span does: always {@link GEN_AI_OPERATION.INVOKE_AGENT} on the
   * runtime-turn span.
   */
  OPERATION_NAME: 'gen_ai.operation.name',
  /** The model provider when the runtime pins one, else the DorkOS runtime id. */
  PROVIDER_NAME: 'gen_ai.provider.name',
  /**
   * Deprecated by the convention in favour of {@link GEN_AI.PROVIDER_NAME}.
   * Still set to the DorkOS runtime id, as before, so an operator's existing
   * dashboards keep working through the upgrade window; it goes in a later
   * release.
   */
  SYSTEM: 'gen_ai.system',
  /** The opaque DorkOS session id, the same value as `dorkos.session_id`. */
  CONVERSATION_ID: 'gen_ai.conversation.id',
  // `gen_ai.request.model` is deliberately absent: no runtime tells a requested
  // model from the answering one at this seam; add it when one does.
  /** The model that answered the turn, when the runtime reports one. */
  RESPONSE_MODEL: 'gen_ai.response.model',
  /**
   * Turn-total input tokens, as the runtime counts them: the ledger's number.
   * The convention asks for cached tokens to be included; Claude Code's count
   * leaves them out, and the span keeps it so it matches the ledger. The docs
   * say to add the two cache counts.
   */
  USAGE_INPUT_TOKENS: 'gen_ai.usage.input_tokens',
  /** Turn-total output tokens. */
  USAGE_OUTPUT_TOKENS: 'gen_ai.usage.output_tokens',
  /** Turn-total tokens read from a prompt cache. */
  USAGE_CACHE_READ_INPUT_TOKENS: 'gen_ai.usage.cache_read.input_tokens',
  /**
   * Turn-total tokens written to a prompt cache. The 1.43 spelling; the GenAI
   * repository has since renamed it `gen_ai.usage.cache_write.input_tokens`.
   * Change it here, with the docs, when that name reaches a release.
   */
  USAGE_CACHE_CREATION_INPUT_TOKENS: 'gen_ai.usage.cache_creation.input_tokens',
  /**
   * Turn-total thinking tokens: a SHARE of the output tokens, never an
   * addition, as the convention defines it. Absent means "not reported", not
   * zero. Replaces `dorkos.gen_ai.thinking_tokens`, which predated the standard
   * name.
   */
  USAGE_REASONING_OUTPUT_TOKENS: 'gen_ai.usage.reasoning.output_tokens',
  /**
   * The turn's own cost in USD. The convention has no cost key, so it stays in
   * the `dorkos.` namespace: still a plain number, never content.
   */
  COST_USD: 'dorkos.gen_ai.cost_usd',
} as const;

/** The `gen_ai.operation.name` values DorkOS sets. */
export const GEN_AI_OPERATION = {
  /** One agent turn: the runtime-turn span. */
  INVOKE_AGENT: 'invoke_agent',
} as const;

/**
 * The runtimes whose usual path is one model provider, by the convention's
 * provider value. Best knowledge, as the convention allows: Claude Code can
 * also run through a cloud host's copy of the same models. A runtime missing
 * here (OpenCode, Doe) can reach many providers, so the span names the DorkOS
 * runtime instead of guessing.
 */
const GEN_AI_PROVIDER_BY_RUNTIME: Readonly<Record<string, string>> = {
  'claude-code': 'anthropic',
  codex: 'openai',
};

/**
 * The `gen_ai.provider.name` value for a runtime: its pinned provider, or the
 * DorkOS runtime id when it has none.
 *
 * @param runtime - The DorkOS runtime id.
 */
export function genAiProviderName(runtime: string): string {
  return Object.hasOwn(GEN_AI_PROVIDER_BY_RUNTIME, runtime)
    ? (GEN_AI_PROVIDER_BY_RUNTIME[runtime] ?? runtime)
    : runtime;
}

/**
 * Allowlist of attribute keys permitted in an exported span. The file span
 * processor drops any attribute whose key is absent here, so the trace file
 * can never leak content even if instrumentation code is later changed to set
 * an off-list attribute.
 */
export const ALLOWED_ATTRIBUTE_KEYS: ReadonlySet<string> = new Set<string>([
  ...Object.values(ATTR),
  ...Object.values(GEN_AI),
]);

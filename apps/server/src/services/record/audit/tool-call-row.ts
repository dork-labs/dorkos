/**
 * The audit rows of a runtime's tool calls (spec `audit-trail` PR3): who ran
 * the tool, what it acted on, and what the row says.
 *
 * The computer that ran the tool says only what ran
 * (`runtimes/shared/tools/record-tool-use.ts`). On a Mac this file answers it
 * through the turn port's `toolCalls` (`startup/runtimes/space-turn-wiring.ts`).
 * An agent computer sends each call home as a record instead
 * (`core/record-producer/tool-call-records.ts`), and its home writes the row
 * with the same functions (`startup/records/record-ports.ts`).
 *
 * @module services/record/audit/tool-call-row
 */
import path from 'node:path';
import type { AuditActor, AuditOperation, AuditTarget } from '@dorkos/shared/audit-schemas';
import type {
  RuntimeTurnEvent,
  ToolCallPlace,
  ToolCallReport,
  ToolCallReporter,
} from '@dorkos/shared/space-turn-port';
import { homeOf, resolveAgentHome, turnAgentOf } from '../../core/agent-identity/agent-home.js';
import { redactAuditText } from './audit-redaction.js';
import { auditTrail, recordAudit, type RecordAuditInput } from './audit-trail.js';

/** The longest target a row records. */
const MAX_TARGET = 200;

/** Tools that only read: recorded as `access`, everything else as `execute`. */
const READ_ONLY_TOOLS = new Set(
  [
    'Read',
    'Grep',
    'Glob',
    'LS',
    'WebFetch',
    'WebSearch',
    'NotebookRead',
    'TodoRead',
    'read',
    'grep',
    'glob',
    'list',
    'webfetch',
    'websearch',
  ].map((name) => name.toLowerCase())
);

/** Parse a tool's input as JSON, or `undefined` when it is not. */
function parseInput(input: string): Record<string, unknown> | undefined {
  try {
    const parsed: unknown = JSON.parse(input);
    return parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : undefined;
  } catch {
    return undefined;
  }
}

/** The first string among `keys` in `input`. */
function firstString(input: Record<string, unknown>, keys: readonly string[]): string | undefined {
  for (const key of keys) {
    const value = input[key];
    if (typeof value === 'string' && value.length > 0) return value;
    if (Array.isArray(value) && value.every((part) => typeof part === 'string')) {
      return value.join(' ');
    }
  }
  return undefined;
}

/**
 * A web address cut to its host and first path segment: enough to say where a
 * request went, and short of where secrets ride (deeper path segments such as
 * a webhook's key, the query, the fragment).
 *
 * @param url - The address.
 * @internal Exported for testing.
 */
export function addressOf(url: string): string {
  try {
    const parsed = new URL(url);
    const first = parsed.pathname.split('/').filter(Boolean)[0];
    return `${parsed.host}${first ? `/${first}` : ''}`;
  } catch {
    return url.split(/[?#]/)[0]?.split('/').slice(0, 4).join('/') ?? url;
  }
}

/**
 * A target value swept for secrets, then cut to {@link MAX_TARGET}. Swept
 * BEFORE it is cut: cutting first can leave the start of a key too short for
 * the sweep to recognise. The writer sweeps again, which is free.
 */
function clip(value: string): string {
  const swept = redactAuditText(value);
  return swept.length <= MAX_TARGET ? swept : `${swept.slice(0, MAX_TARGET - 1)}…`;
}

/**
 * What a tool call acted on, read off its input: the command it ran, the file
 * it touched, the address it fetched. `null` when nothing recognisable names
 * one. The audit writer redacts both fields before anything is stored.
 *
 * @param name - The tool's name as the runtime reported it.
 * @param input - The tool's input as it streamed in (usually JSON).
 * @internal Exported for testing.
 */
export function toolTarget(name: string, input: string): AuditTarget | null {
  const lower = name.toLowerCase();
  if (lower.startsWith('mcp__')) return { type: 'mcp-tool', id: clip(name), name: clip(name) };
  const parsed = parseInput(input);
  if (lower === 'applypatch') {
    // Codex names a patch's files as `{changes: [{path, kind}]}`; a raw patch
    // names them in its `*** Update File:` lines. The first file is the target,
    // and a patch touching more says how many.
    const changes = parsed?.changes;
    const files = Array.isArray(changes)
      ? changes
          .map((change: unknown) => (change as { path?: unknown })?.path)
          .filter((file): file is string => typeof file === 'string')
      : [...input.matchAll(/\*\*\* (?:Update|Add|Delete) File: (.+)/g)].map((m) => m[1]!.trim());
    if (files.length === 0) return null;
    const first = clip(files[0]!);
    const more = files.length > 1 ? ` and ${files.length - 1} more` : '';
    return { type: 'file', id: first, name: `${clip(path.basename(first))}${more}` };
  }
  if (!parsed) return null;
  const command = firstString(parsed, ['command', 'cmd']);
  if (command && (lower === 'bash' || lower === 'shell')) {
    return { type: 'command', id: clip(command), name: clip(command) };
  }
  const url = firstString(parsed, ['url']);
  if (url) {
    const address = clip(addressOf(url));
    return { type: 'url', id: address, name: address };
  }
  // `filepath` is OpenCode's edit ask (DOR-5023).
  const file = firstString(parsed, ['file_path', 'filePath', 'filepath', 'path', 'notebook_path']);
  if (file) return { type: 'file', id: clip(file), name: clip(path.basename(file)) };
  const query = firstString(parsed, ['query', 'pattern']);
  if (query) return { type: 'search', id: clip(query), name: clip(query) };
  if (command) return { type: 'command', id: clip(command), name: clip(command) };
  return null;
}

/** Whether a tool only reads. */
export function operationOf(name: string): AuditOperation {
  return READ_ONLY_TOOLS.has(name.toLowerCase()) ? 'access' : 'execute';
}

/**
 * Who a turn's tool calls are by: the agent whose home the turn stands in
 * (a worktree or subfolder of a home counts as that home), or the agent the
 * turn was dispatched as, resolved exactly as every other turn-path identity
 * check resolves it (`resolveAgentHome`). A turn standing in no agent's home
 * is an agent DorkOS cannot name.
 *
 * @param runtime - The runtime's type, for the name of an agent it cannot name.
 * @param opts - The turn's options.
 */
export function toolActorOf(
  runtime: string,
  opts: ToolCallPlace | undefined
): AuditActor | undefined {
  const trail = auditTrail();
  if (!trail) return undefined;
  const home = homeOf(resolveAgentHome(opts?.cwd, turnAgentOf(opts)));
  return home
    ? trail.accounts.agentAtHome(home)
    : trail.accounts.unidentified(`A ${runtime} session outside any agent's home`);
}

/** What a call's row says beside who and where: its action, target and sentence. */
function wordsOf(
  report: ToolCallReport
): Pick<RecordAuditInput, 'action' | 'operation' | 'target' | 'summary'> {
  const { name, toolCallId, phase, description, helperId, outcome } = report;
  if (phase === 'helper_started') {
    return {
      action: 'runtime.helper_started',
      operation: 'execute',
      target: { type: 'helper', id: toolCallId, ...(description ? { name: description } : {}) },
      summary: `Started a helper${description ? `: ${description}` : ''}`,
    };
  }
  const target = report.target !== undefined ? report.target : toolTarget(name, report.input);
  const on = target?.name ? `: ${target.name}` : '';
  const operation = operationOf(name);
  if (phase === 'still_running') {
    const summary = `Began ${name}${on}; no result before the reply ended`;
    return { action: 'runtime.tool_started', operation, target, summary };
  }
  const summary = `${outcome === 'ok' ? 'Used' : 'Tried'} ${name}${helperId ? ' (in a helper)' : ''}${on}`;
  return { action: 'runtime.tool_used', operation, target, summary };
}

/** Write one tool call's row. */
function writeToolCall(report: ToolCallReport): boolean {
  const { runtime, sessionId, toolCallId, helperId, error, reason } = report;
  return !!recordAudit({
    actor: report.actor,
    source: { surface: 'runtime-tool', runtime, sessionId, toolCallId, ...report.reportedBy },
    ...wordsOf(report),
    outcome: report.outcome,
    ...(error ? { error } : {}),
    ...(reason ? { reason } : {}),
    ...(helperId ? { links: { causedBy: `helper:${helperId}` } } : {}),
  });
}

/** Write the row of what DorkOS did to a whole turn: a write the database refused answers `false`. */
function writeTurnEvent(event: RuntimeTurnEvent): boolean {
  return !!recordAudit({
    actor: event.actor,
    source: { surface: 'runtime-tool', runtime: event.runtime, sessionId: event.sessionId },
    action: event.action,
    operation: event.operation,
    target: null,
    outcome: event.outcome,
    ...(event.outcome === 'refused' ? { error: event.reason } : { reason: event.reason }),
    summary: event.summary,
  });
}

/** The turn port's `toolCalls` over this server's own audit log. */
export const auditToolCalls: ToolCallReporter = {
  actorOf: toolActorOf,
  targetOf: toolTarget,
  record: writeToolCall,
  recordTurnEvent: writeTurnEvent,
  // The row is written before this answers, so one answer serves both.
  recordApprovedRead: writeTurnEvent,
};

/**
 * The core product events about the work people do with their agents
 * (DOR-5002): agents, rooms and chats, connections, and schedules.
 *
 * Each helper turns what the service knows into the event's closed values —
 * enums, booleans and buckets, never an id, a name, a path or free text — and
 * hands it to the usage sink, which applies consent and the daily cap. The
 * services call these AFTER the thing happened, from the one shared place it
 * happens, so an HTTP route and an MCP tool reaching the same service count it
 * once. Every helper swallows its own errors: telemetry never blocks or fails
 * the action it counts.
 *
 * It lives in `lib/` and imports no service, so every service domain can call
 * it without an import into `services/telemetry`. Startup plugs the usage
 * reporter in with {@link setProductEventSink}; until then, and in a process
 * that never does, every helper sends nothing.
 *
 * @module lib/telemetry-events/product-events
 */
import type { TurnOrigin } from '@dorkos/shared/turn-port';
import { DEFAULT_TEMPLATES } from '@dorkos/shared/template-catalog';
import {
  TELEMETRY_AGENT_TEMPLATES,
  buildTurnUsageRecord,
  isTelemetryRuntime,
  telemetryConnectionApp,
  type TelemetryAgentTemplate,
  type TelemetryChatKind,
  type TelemetryMessageSurface,
  type TelemetryScheduleCadence,
  type TurnUsageHarvest,
} from '@dorkos/shared/telemetry-product-events';
import type { TelemetryEventInput } from '@dorkos/shared/telemetry-events';
import { bucketCount, bucketDuration } from '@dorkos/shared/telemetry-snapshot';

/** Where product events go: the usage reporter's `reportUsageEvent`. */
export type ProductEventSink = (input: TelemetryEventInput) => void;

let sink: ProductEventSink | null = null;

/**
 * Plug in where product events go. Called once at startup with the usage
 * reporter; `null` unplugs it (tests).
 *
 * @param next - The sink, or `null`.
 */
export function setProductEventSink(next: ProductEventSink | null): void {
  sink = next;
}

/** Hand one event to the sink, if one is plugged in. */
function reportUsageEvent(input: TelemetryEventInput): void {
  sink?.(input);
}

/** Run a report; a reporter that throws never reaches the caller. */
function safely(report: () => void): void {
  try {
    report();
  } catch {
    // Telemetry must never fail the action it counts.
  }
}

/**
 * The template an agent started from, as `agent_created` names it: a built-in
 * template's own id (no template is `blank`), and `custom` for anything else.
 *
 * @param source - The template source the agent was created from, if any.
 * @internal Exported for testing.
 */
export function telemetryAgentTemplate(source: string | undefined): TelemetryAgentTemplate {
  const builtIn = DEFAULT_TEMPLATES.find((template) => template.source === (source ?? ''));
  const id = builtIn?.id;
  return id && (TELEMETRY_AGENT_TEMPLATES as readonly string[]).includes(id)
    ? (id as TelemetryAgentTemplate)
    : 'custom';
}

/**
 * Report `agent_created`. An agent from a marketplace package counts as
 * `custom`; a runtime off the fixed list is not reported.
 *
 * @param created - The template source, the runtime, and whether a marketplace install made it.
 */
export function reportAgentCreated(created: {
  templateSource: string | undefined;
  runtime: string;
  fromMarketplace: boolean;
}): void {
  safely(() => {
    if (!isTelemetryRuntime(created.runtime)) return;
    const template = created.fromMarketplace
      ? 'custom'
      : telemetryAgentTemplate(created.templateSource);
    reportUsageEvent({
      event: 'agent_created',
      properties: { template, runtime: created.runtime },
    });
  });
}

/** Report `agent_paused`. */
export function reportAgentPaused(): void {
  safely(() => reportUsageEvent({ event: 'agent_paused', properties: {} }));
}

/**
 * Report `agent_approval_requested`.
 *
 * @param tier - The capability tier of what was asked.
 */
export function reportApprovalRequested(tier: 'observe' | 'act' | 'destructive'): void {
  safely(() => reportUsageEvent({ event: 'agent_approval_requested', properties: { kind: tier } }));
}

/**
 * Report `agent_approval_answered`: a yes, a no, or a request that ran out.
 *
 * @param outcome - How it ended.
 * @param askedAt - When it was asked (ISO-8601), for the rough wait.
 * @param now - Clock override (tests).
 */
export function reportApprovalAnswered(
  outcome: 'granted' | 'denied' | 'expired',
  askedAt: string,
  now: () => number = Date.now
): void {
  safely(() => {
    const waited = now() - Date.parse(askedAt);
    reportUsageEvent({
      event: 'agent_approval_answered',
      properties: {
        outcome: outcome === 'granted' ? 'allow' : outcome === 'denied' ? 'deny' : 'expired',
        latency: bucketDuration(Number.isFinite(waited) ? waited : 0),
      },
    });
  });
}

/**
 * The kind of chat a session's origin starts, or `null` for an origin that is
 * not a new conversation (a resume, an account move, a test, a mini app).
 *
 * @param origin - What started the session.
 * @internal Exported for testing.
 */
export function telemetryChatKind(origin: TurnOrigin): TelemetryChatKind | null {
  switch (origin.kind) {
    case 'interactive':
    case 'chat-message':
    case 'agent-dm':
    case 'relay-binding':
    case 'outside-sender':
      return 'direct';
    case 'room':
      return 'room';
    case 'agent-launch':
      return 'spin-off';
    case 'schedule':
      return 'task';
    default:
      return null;
  }
}

/**
 * Report `chat_opened` for a session that was just bound for the first time.
 *
 * @param origin - What started it.
 */
export function reportChatOpened(origin: TurnOrigin): void {
  safely(() => {
    const kind = telemetryChatKind(origin);
    if (kind) reportUsageEvent({ event: 'chat_opened', properties: { kind } });
  });
}

/**
 * Report `room_created`.
 *
 * @param members - How many members the room starts with.
 */
export function reportRoomCreated(members: number): void {
  safely(() =>
    reportUsageEvent({ event: 'room_created', properties: { members: bucketCount(members) } })
  );
}

/**
 * Report `message_sent`.
 *
 * @param surface - Who posted it: a person in the app, an agent, or a person in a chat app.
 * @param hasAttachment - Whether it carried a file.
 */
export function reportMessageSent(surface: TelemetryMessageSurface, hasAttachment: boolean): void {
  safely(() => reportUsageEvent({ event: 'message_sent', properties: { surface, hasAttachment } }));
}

/**
 * Report `connection_granted`. The app is named only when it is on the fixed
 * list; any other service is `other`.
 *
 * @param service - The connection's service id.
 * @param level - How much the agent may do there.
 */
export function reportConnectionGranted(service: string, level: 'read' | 'read-write'): void {
  safely(() =>
    reportUsageEvent({
      event: 'connection_granted',
      properties: { app: telemetryConnectionApp(service), level },
    })
  );
}

/** Report `connection_removed`. */
export function reportConnectionRemoved(): void {
  safely(() => reportUsageEvent({ event: 'connection_removed', properties: {} }));
}

/**
 * Report `mcp_server_added`.
 *
 * @param scope - `user` for every agent, `project` when imported from a project, `local` for one agent.
 */
export function reportMcpServerAdded(scope: 'user' | 'project' | 'local'): void {
  safely(() => reportUsageEvent({ event: 'mcp_server_added', properties: { scope } }));
}

/**
 * Report `extension_installed`.
 *
 * @param source - `marketplace` for a package install, `local` for one built here.
 */
export function reportExtensionInstalled(source: 'marketplace' | 'local'): void {
  safely(() => reportUsageEvent({ event: 'extension_installed', properties: { source } }));
}

const CRON_ALIASES: Readonly<Record<string, TelemetryScheduleCadence>> = {
  '@hourly': 'hourly',
  '@daily': 'daily',
  '@midnight': 'daily',
  '@weekly': 'weekly',
  '@monthly': 'monthly',
};

/**
 * Roughly how often a cron expression runs. No expression is `manual`; a
 * job on several days of the week (`1-5`, `1,3,5`) is `daily`; a pattern that
 * is none of the plain shapes is `other`.
 *
 * @param cron - The schedule's cron expression, if it has one.
 * @internal Exported for testing.
 */
export function telemetryCadence(cron: string | null | undefined): TelemetryScheduleCadence {
  const expression = cron?.trim();
  if (!expression) return 'manual';
  const alias = CRON_ALIASES[expression.toLowerCase()];
  if (alias) return alias;
  const fields = expression.split(/\s+/);
  if (fields.length !== 5) return 'other';
  const [minute, hour, dayOfMonth, month, dayOfWeek] = fields as [
    string,
    string,
    string,
    string,
    string,
  ];
  const every = (field: string) => field === '*';
  const fixed = (field: string) => /^\d+$/.test(field);
  if (!every(month)) return 'other';
  if (!fixed(minute)) return every(dayOfMonth) && every(dayOfWeek) ? 'minutes' : 'other';
  if (!fixed(hour)) return every(dayOfMonth) && every(dayOfWeek) ? 'hourly' : 'other';
  if (every(dayOfMonth) && every(dayOfWeek)) return 'daily';
  if (every(dayOfMonth)) return fixed(dayOfWeek) ? 'weekly' : 'daily';
  if (fixed(dayOfMonth) && every(dayOfWeek)) return 'monthly';
  return 'other';
}

/**
 * Report `schedule_created`.
 *
 * @param cron - Its cron expression, if it repeats.
 * @param target - `global`, or an agent's id (never sent; only that it is an agent).
 */
export function reportScheduleCreated(cron: string | null | undefined, target: string): void {
  safely(() =>
    reportUsageEvent({
      event: 'schedule_created',
      properties: {
        cadence: telemetryCadence(cron),
        target: target === 'global' ? 'global' : 'agent',
      },
    })
  );
}

/** The run statuses `schedule_run_completed` names; any other status is not reported. */
const RUN_OUTCOMES = new Set(['completed', 'failed', 'cancelled', 'skipped', 'needs_attention']);

/**
 * Report `schedule_run_completed` for a scheduled run that just ended.
 *
 * @param status - The run's final status.
 * @param durationMs - How long it ran, when known.
 */
export function reportScheduleRunCompleted(status: string, durationMs: number | null): void {
  safely(() => {
    if (!RUN_OUTCOMES.has(status)) return;
    reportUsageEvent({
      event: 'schedule_run_completed',
      properties: {
        outcome: status as 'completed' | 'failed' | 'cancelled' | 'skipped' | 'needs_attention',
        duration: bucketDuration(durationMs ?? 0),
      },
    });
  });
}

/**
 * Report `agent_turn_completed` for one turn that just ended (DOR-5004). The
 * record is built by the pure `buildTurnUsageRecord`, so every value is a
 * bucket, a flag or a fixed kind; a runtime off the fixed list is not reported.
 *
 * @param harvest - What the turn reported, already reduced to numbers and kinds.
 */
export function reportAgentTurnCompleted(harvest: TurnUsageHarvest): void {
  safely(() => {
    const record = buildTurnUsageRecord(harvest);
    if (record) reportUsageEvent({ event: 'agent_turn_completed', properties: record });
  });
}

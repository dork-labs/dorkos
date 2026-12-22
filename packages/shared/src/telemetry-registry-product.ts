/**
 * The registry entries for the core product events (DOR-5002): lifecycle,
 * onboarding and reliability; agents, rooms and chats, connections, and
 * schedules. Kept beside `./telemetry-registry`, which lists
 * them in its own order; their schemas live in `./telemetry-product-events`.
 *
 * @module telemetry-registry-product
 */
import type { z } from 'zod';

import { TelemetryEventSchema, type TelemetryEventName } from './telemetry-events.js';
import type { TelemetryRegistryEntry } from './telemetry-registry.js';

/**
 * The wire schema of one usage event, taken from the usage union itself.
 *
 * @param name - The usage event's name.
 */
export function usageEventSchema(name: TelemetryEventName): z.ZodObject {
  const member = TelemetryEventSchema.options.find((option) => option.shape.event.value === name);
  if (!member) throw new Error(`telemetry-registry: no usage event named ${name}`);
  return member;
}

/** A usage-channel entry owned by analytics, sent anonymously. */
function usageEntry(name: TelemetryEventName, when: string, why: string): TelemetryRegistryEntry {
  return {
    name,
    schema: usageEventSchema(name),
    owner: 'DorkOS PM',
    tier: 'anonymous-ok',
    channel: 'usage',
    when,
    why,
  };
}

/** The lifecycle, onboarding and reliability entries, in the order /telemetry lists them. */
export const PRODUCT_LIFECYCLE_ENTRIES: readonly TelemetryRegistryEntry[] = [
  usageEntry(
    'app_updated',
    'The first time DorkOS starts on a new version.',
    'Shows how fast new versions reach people, and through which kind of install.'
  ),
  usageEntry(
    'onboarding_step_completed',
    'When you finish a step of first-run setup.',
    'Shows which setup steps people finish, and where they stop.'
  ),
  usageEntry(
    'onboarding_completed',
    'When you reach the end of first-run setup.',
    'Shows how many people get all the way through setup.'
  ),
  usageEntry(
    'telemetry_choice_made',
    'When you turn sharing on, and only then.',
    'Shows where people turn sharing on: the first-run card, Settings or the command line.'
  ),
  usageEntry(
    'server_restarted',
    'When DorkOS starts after a restart you asked for, or after it stopped unexpectedly.',
    'Shows how often DorkOS stops unexpectedly.'
  ),
];

/** The agents, rooms and chats, connections and schedules entries, in page order. */
export const PRODUCT_WORK_ENTRIES: readonly TelemetryRegistryEntry[] = [
  usageEntry(
    'agent_created',
    'When you or an agent makes a new agent, blank or from a template. Not a marketplace install.',
    'Shows which starting templates and runtimes people pick.'
  ),
  usageEntry('agent_paused', 'When an agent is paused.', 'Shows how often people stop an agent.'),
  usageEntry(
    'agent_approval_requested',
    'When an agent asks you to approve something.',
    'Shows how often agents need a yes, and for how risky a step.'
  ),
  usageEntry(
    'agent_approval_answered',
    'When you answer an approval, or it runs out.',
    'Shows how people answer approvals, and roughly how fast.'
  ),
  usageEntry(
    'chat_opened',
    'When a new chat starts.',
    'Shows which kinds of chat people use: one-on-one, rooms, spin-offs or schedules.'
  ),
  usageEntry(
    'room_created',
    'When a room is created.',
    'Shows how many rooms people make, and roughly how big they start.'
  ),
  usageEntry(
    'message_sent',
    'When a person or an agent posts in a room.',
    'Shows where people talk to their agents: the app or a chat app.'
  ),
  usageEntry(
    'connection_granted',
    'When an agent gets Read, or Read and write, on a connected app. Chosen actions alone do not count.',
    'Shows which popular apps agents use, and whether they can make changes there.'
  ),
  usageEntry(
    'connection_removed',
    'When a connected app is removed.',
    'Shows how often people take a connection away.'
  ),
  usageEntry(
    'mcp_server_added',
    'When an MCP server is added.',
    'Shows whether people add tools for one agent, a project, or every agent.'
  ),
  usageEntry(
    'extension_installed',
    'When a mini app is installed.',
    'Shows whether mini apps come from the marketplace or are built here.'
  ),
  usageEntry(
    'schedule_created',
    'When a schedule is created.',
    'Shows roughly how often people schedule agent work to run.'
  ),
  usageEntry(
    'schedule_run_completed',
    'When a scheduled run ends.',
    'Shows how scheduled runs end, and roughly how long they take.'
  ),
  usageEntry(
    'agent_turn_completed',
    'When an agent finishes a turn, including a command such as /compact: one reply, start to end.',
    'Shows, in rough ranges, how agent turns end, how long and costly they are, and which tools.'
  ),
];

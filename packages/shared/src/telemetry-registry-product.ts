/**
 * The registry entries for the core product events (DOR-5002): lifecycle,
 * onboarding and reliability. Kept beside `./telemetry-registry`, which lists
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
    owner: 'analytics',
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

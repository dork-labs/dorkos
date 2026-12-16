/**
 * How the rest of the server asks for a memory tidy, without holding the tidy
 * service itself.
 *
 * `memory_write` asks when a save crosses the high-water mark or spills into
 * the inbox. Until the tidy service starts (and in tests that never start it)
 * the request is a no-op that says nothing was queued, which is the truth.
 *
 * @module server/services/memory/tidy/tidy-requests
 */
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import { MemoryTidyModeSchema, type MemoryTidyMode } from '@dorkos/shared/memory-tidy';

import { resolveDorkHome } from '../../../lib/dork-home.js';

/** What started a tidy. */
export type MemoryTidyTrigger = 'nightly' | 'high-water' | 'manual';

/** Whatever takes tidy requests: the tidy service, once it has started. */
export interface MemoryTidyRequester {
  /**
   * Queue a tidy of one agent's memory.
   *
   * @param agentPath - The agent's own directory.
   * @param trigger - What asked.
   * @returns Whether a tidy that will change memory is now queued: false for an
   *   agent set to off, and for a dry run, which is queued but writes nothing.
   */
  request(agentPath: string, trigger: MemoryTidyTrigger): boolean;
}

let requester: MemoryTidyRequester = { request: () => false };

/**
 * Install the tidy service as the one that takes requests.
 *
 * @param next - The service, or `null` to go back to the no-op.
 */
export function setMemoryTidyRequester(next: MemoryTidyRequester | null): void {
  requester = next ?? { request: () => false };
}

/**
 * Ask for a tidy of one agent's memory.
 *
 * @param agentPath - The agent's own directory.
 * @param trigger - What asked.
 * @returns Whether a tidy that will change memory is now queued.
 */
export function requestMemoryTidy(agentPath: string, trigger: MemoryTidyTrigger): boolean {
  return requester.request(agentPath, trigger);
}

/**
 * The tidy setting a person chose for one agent, or `undefined` for the default.
 *
 * Kept in the server's own data folder beside the agent's snapshots, never in
 * the agent's files, so only a person's door can change it (Security S4).
 *
 * @param agentPath - The agent's own directory.
 */
export function readTidyMode(agentPath: string): MemoryTidyMode | undefined {
  try {
    const raw = JSON.parse(readFileSync(settingsFile(agentPath), 'utf8')) as { mode?: unknown };
    const parsed = MemoryTidyModeSchema.safeParse(raw.mode);
    return parsed.success ? parsed.data : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Save, or with `null` clear, the tidy setting for one agent.
 *
 * @param agentPath - The agent's own directory.
 * @param mode - The setting, or `null` to go back to the default.
 */
export function writeTidyMode(agentPath: string, mode: MemoryTidyMode | null): void {
  const file = settingsFile(agentPath);
  mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  writeFileSync(file, JSON.stringify(mode ? { mode } : {}), { mode: 0o600 });
}

/** The settings file in an agent's history folder. */
function settingsFile(agentPath: string): string {
  return path.join(memoryHistoryDir(agentPath), 'settings.json');
}

/**
 * Where one agent's memory snapshots live: the server's own data folder, never
 * the agent's, so an agent cannot edit its own history (DOR-4312).
 *
 * @param agentPath - The agent's own directory.
 */
export function memoryHistoryDir(agentPath: string): string {
  const key = createHash('sha256').update(path.resolve(agentPath)).digest('hex').slice(0, 24);
  return path.join(resolveDorkHome(), 'memory-history', key);
}

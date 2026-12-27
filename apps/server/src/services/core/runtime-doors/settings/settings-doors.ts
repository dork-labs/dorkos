/**
 * Doors each served only on a server that has the dependency its hand route was mounted with
 * (DOR-4978): this folder's own (the instructions views, a project's agent-file sharing and a
 * folder's MCP servers), and any the registry adds.
 *
 * The registry (`self-description/dorkos-registry.ts`) composes them on a running server and for
 * the API document alike, so a door is named once.
 *
 * @module services/core/runtime-doors/settings/settings-doors
 */
import type { CapabilityDeps, CapabilityDomain } from '../../capabilities/capability-definition.js';
import { harnessStatusDomain } from '../harness-status-capability.js';
import { harnessWriteDomain } from './harness-write-capabilities.js';
import { instructionsViewDomain } from './instructions-view-capabilities.js';
import { mcpConfigDomain } from '../mcp-config-capability.js';

/** Each domain, by the dependency it waits on. */
type DoorsByDep = Partial<Record<keyof CapabilityDeps, CapabilityDomain>>;

const OWN_DOORS: DoorsByDep = {
  instructionsViewDeps: instructionsViewDomain,
  harnessStatusDeps: harnessStatusDomain,
  harnessWriteDeps: harnessWriteDomain,
  mcpConfigDeps: mcpConfigDomain,
};

/** The doors, as the registry composes them. */
interface SettingsDoors {
  /** Every one of them, for the API document. */
  readonly all: readonly CapabilityDomain[];
  /** Stand-in deps that serve every one, for the API document alone. */
  readonly placeholders: Partial<CapabilityDeps>;
  /** The ones a server with these deps serves. */
  readonly servedWith: (deps: CapabilityDeps) => CapabilityDomain[];
}

/**
 * This folder's doors beside the registry's own.
 *
 * @param others - Doors of other folders, by the dependency each waits on.
 */
export function settingsDoors(others: DoorsByDep): SettingsDoors {
  const doors = Object.entries({ ...OWN_DOORS, ...others }) as [
    keyof CapabilityDeps,
    CapabilityDomain,
  ][];
  return {
    all: doors.map(([, domain]) => domain),
    placeholders: Object.fromEntries(doors.map(([dep]) => [dep, {}])),
    servedWith: (deps) => doors.filter(([dep]) => deps[dep]).map(([, domain]) => domain),
  };
}

/**
 * Boot wiring for the work queue's settings and doors (DOR-3462). Its own runner retired
 * (ADR `261214-165920`, DOR-5702): an agent's queue settings and the install stop now govern its
 * to-do turns, which start through the turn port (`services/todos/todo-turns.ts`). The queued
 * items this table still holds wait until they are moved into to-dos (DOR-5704).
 *
 * @module services/work-queue/work-queue-wiring
 */
import type { Db } from '@dorkos/db';
import type { MeshCore } from '@dorkos/mesh';
import type { WorkQueueHold } from '@dorkos/shared/work-queue-schemas';
import type { CapabilityDeps } from '../core/capabilities/index.js';
import { WorkQueueService } from './work-queue-service.js';
import { WorkQueueStore } from './work-queue-store.js';

/** What the wiring needs from boot. */
export interface WorkQueueWiringDeps {
  /** The DorkOS database. */
  db: Db;
  /** The agent registry, read lazily: Mesh starts later in boot, or not at all. */
  meshCore: () => MeshCore | undefined;
  /** What holds an agent's to-do turns right now (the to-do runner's answer), or undefined. */
  holdOf: (agentId: string) => 'stopped' | 'paused' | 'off' | undefined;
  /** Ask the to-do runner for a pass: settings or the install stop changed. */
  wake: () => void;
}

/** The work queue, as boot holds it. */
export interface WorkQueueWiring {
  /** The `work-queue` capability domain's deps. */
  capabilityDeps: NonNullable<CapabilityDeps['workQueueDeps']>;
  /** The person's `work-queue` doors' deps: a person's queue doors. */
  personDeps: NonNullable<CapabilityDeps['workQueuePersonDeps']>;
}

/**
 * Build the work queue's service over its tables.
 *
 * @param deps - The database, the lazy agent registry and the to-do runner's hooks.
 */
export function wireWorkQueue(deps: WorkQueueWiringDeps): WorkQueueWiring {
  const store = new WorkQueueStore(deps.db);
  const agentOf = (agentId: string) => deps.meshCore()?.get(agentId);
  const holdOf = (agentId: string): WorkQueueHold | null => {
    if (!agentOf(agentId)) return 'agent-missing';
    const hold = deps.holdOf(agentId);
    if (hold === 'stopped') return 'stopped';
    if (hold === 'paused') return 'agent-paused';
    return null;
  };
  const service = new WorkQueueService({ store, holdOf, wake: deps.wake });
  const agentIdForPath = (agentPath: string) => deps.meshCore()?.getByPath(agentPath)?.id;
  return {
    capabilityDeps: {
      service,
      agentIdForPath,
      agentName: (id) => {
        const agent = agentOf(id);
        return agent ? (agent.displayName ?? agent.name) : undefined;
      },
    },
    personDeps: { service, agentExists: (agentId) => agentOf(agentId) !== undefined },
  };
}

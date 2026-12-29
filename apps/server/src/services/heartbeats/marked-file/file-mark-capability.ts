/**
 * `heartbeat.clear_file_mark`: the owner clears the mark an agent's `HEARTBEAT.md` carries, on
 * `POST /api/agents/{agentId}/heartbeat/clear-mark`, after reading the file.
 *
 * **The owner's alone** (`http.callerBar: 'account-owner'`), with no MCP surface: a caller that
 * names itself an agent is refused, whichever agent's file it asks about. It names the version the page showed, so a change that landed
 * since is never cleared unread.
 *
 * @module services/heartbeats/marked-file/file-mark-capability
 */
import { z } from 'zod';
import { ClearHeartbeatMarkSchema } from '@dorkos/shared/heartbeat-schemas';
import {
  CapabilityToolError,
  defineCapability,
} from '../../core/capabilities/capability-definition.js';

/** What the running server hands the capability. */
export interface HeartbeatMarkClearer {
  /** The agent with this id, or undefined. */
  agent(agentId: string): unknown;
  /** Clear the version's mark; false when the file has changed since. */
  clear(agentId: string, version: string): boolean;
}

let clearer: HeartbeatMarkClearer | undefined;

/**
 * Teach `heartbeat.clear_file_mark` what clears a mark.
 *
 * @param next - The clearer, or undefined at shutdown.
 */
export function setHeartbeatMarkClearer(next: HeartbeatMarkClearer | undefined): void {
  clearer = next;
}

/** The capability; in the heartbeat domain. */
export const clearHeartbeatMarkCapability = defineCapability({
  id: 'heartbeat.clear_file_mark',
  title: 'Clear the mark on an agent’s HEARTBEAT.md',
  description:
    'The owner clears the mark an agent’s HEARTBEAT.md carries, after reading the file, so its ' +
    'next heartbeat starts unmarked. Refused when the file changed since the version named.',
  tier: 'act',
  area: null,
  areaNote: 'the owner’s own decision about a file they read; no agent can call it',
  input: z.object({
    id: z.string().min(1).max(200).describe('The agent’s id.'),
    ...ClearHeartbeatMarkSchema.shape,
  }),
  output: z.object({ cleared: z.literal(true) }),
  surfaces: {
    http: {
      method: 'post',
      path: '/api/agents/{agentId}/heartbeat/clear-mark',
      params: { agentId: 'id' },
      audience: 'person',
      callerBar: 'account-owner',
      accountOwnerCopy: {
        personOnly: 'Only a person can clear a file’s mark, in the DorkOS app.',
        ownerOnly: 'Only the owner of this DorkOS can clear a file’s mark.',
      },
    },
  },
  invoke: async (_deps, { id, version }) => {
    if (!clearer) {
      throw new CapabilityToolError({
        code: 'HEARTBEATS_UNAVAILABLE',
        error: 'Heartbeats are not running on this server yet.',
      });
    }
    if (!clearer.agent(id)) {
      throw new CapabilityToolError({
        code: 'HEARTBEAT_AGENT_NOT_FOUND',
        error: 'No agent with that id.',
      });
    }
    if (!clearer.clear(id, version)) {
      throw new CapabilityToolError({
        code: 'HEARTBEAT_FILE_CHANGED',
        error: 'HEARTBEAT.md changed since you opened it. Read it again first.',
      });
    }
    return { cleared: true as const };
  },
});

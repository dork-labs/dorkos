/**
 * How the heartbeat capabilities' own refusals answer over HTTP, by the code each throws.
 *
 * @module services/heartbeats/marked-file/heartbeat-refusals
 */

/** Each code's HTTP problem code and sentence. */
export const HEARTBEAT_TOOL_REFUSALS = {
  HEARTBEAT_AGENT_NOT_FOUND: { code: 'not_found', detail: 'No agent with that id.' },
  HEARTBEATS_UNAVAILABLE: {
    code: 'temporarily_unavailable',
    detail: 'Heartbeats are not running on this server yet.',
  },
  HEARTBEAT_FILE_CHANGED: {
    code: 'conflict',
    detail: 'HEARTBEAT.md changed since you opened it. Read it again first.',
  },
} as const;

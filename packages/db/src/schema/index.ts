/**
 * Consolidated Drizzle ORM schema for the DorkOS database.
 *
 * Re-exports the live runtime tables used by createDb() for query type inference.
 * Historical generator-only declarations are listed directly in drizzle.config.ts
 * and stay outside this barrel.
 *
 * @module db/schema
 */
export * from './activity.js';
export * from './audit/audit-events.js';
export * from './approvals.js';
export * from './agent-identity.js';
export * from './tasks.js';
export * from './relay/index.js';
export * from './relay-delivery-receipts.js';
export * from './mesh.js';
export * from './sessions.js';
export * from './codex.js';
export * from './opencode.js';
export * from './session-events.js';
export * from './session/message-acceptance.js';
export * from './session/session-limits.js';
export * from './session/chat-links.js';
export * from './session/session-limit-history.js';
export * from './session/session-context.js';
export * from './session/session-started-by.js';
export * from './workspace.js';
export * from './auth.js';
export * from './owner/owner-factors.js';
export * from './programs/program-callers.js';
export * from './agents/agent-send-policies.js';
export * from './agents/agent-file-versions.js';
export * from './unclaimed-chats.js';
export * from './connectors/connections.js';
export * from './connectors/connector-events.js';
export * from './connectors/connector-event-app-routes.js';
export * from './connectors/connector-review-requests.js';
export * from './connectors/connector-usage.js';
export * from './connectors/connector-execution-state.js';
export * from './connectors/connector-local-state.js';
export * from './connectors/extension-connection-approvals.js';
export * from './connectors/connection-grant-exclusions.js';
export * from './connectors/connection-agent-allowances.js';
export * from './connectors/connection-grant-changes.js';
export * from './connectors/connector-unasked-writes.js';
export * from './connectors/connector-sync-results.js';
export * from './connectors/spending.js';
export * from './rooms.js';
export * from './room-coordination.js';
export * from './read-cursors.js';
export * from './bridges.js';
export * from './communities/community-mirrors.js';
export * from './search.js';
export * from './notifications.js';
export * from './projects.js';
export * from './extensions/extension-decisions.js';
export * from './extensions/extension-agent-sends.js';
export * from './extensions/extension-person-records.js';
export * from './canvas/channel.js';
export * from './canvas/file-save-intents.js';
export * from './browser/registry.js';
export * from './browser/agent-profiles.js';

export * from './session/session-locations.js';
export * from './session/session-birth-allocations.js';
export * from './session/extension-start-receipts.js';
export * from './session/session-draft-sources.js';
export * from './session/prepared-chat-starts.js';

export * from './session/session-native-bindings.js';
export * from './session/session-touches.js';
export * from './session/session-outside-words.js';
export * from './session/session-switch-reads.js';
export * from './session/session-chain-origins.js';
export * from './session/session-own-room.js';
export * from './session/session-ever-outside.js';
export * from './session/turn-context.js';
export * from './session/chat-messages.js';
export * from './session/work-claims.js';
export * from './session/work-program-claims.js';
export * from './work-graph/work-links.js';
export * from './todos/todos.js';
export * from './todos/todo-turns.js';
export * from './work-queue/work-queue.js';
export * from './heartbeats/heartbeats.js';
export * from './remote/remote-commands.js';
export * from './remote/hub-sessions-end.js';
export * from './runs/turn-runs.js';
export * from './runs/turn-effects.js';
export * from './runs/turn-run-bindings.js';
export * from './runs/turn-usage.js';
export * from './runs/extension-start-intents.js';
export * from './runs/run-background-work.js';
export * from './runs/wake-registrations.js';
export * from './runs/agent-sends.js';
export * from './space-computers/space-computers.js';
export * from './space-computers/agent-moves.js';
export * from './space-computers/wire-receipts.js';
export * from './space-computers/computer-outbox.js';
export * from './space-computers/chat-computer-bindings.js';
export * from './space-computers/remote-chat-queue.js';
export * from './space-computers/wire-pending-answers.js';

export * from './session/room-seat-launch-requirements.js';
export * from './session/room-seat-failures.js';

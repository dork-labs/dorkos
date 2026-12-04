/**
 * Zod schemas for the Relay message bus.
 *
 * Facade module that re-exports all relay schemas from focused sub-modules.
 * Consumers should continue importing from `@dorkos/shared/relay-schemas`.
 *
 * @module shared/relay-schemas
 */
export * from './relay-envelope-schemas.js';
export * from './relay-access-schemas.js';
export * from './relay-adapter-schemas.js';
export * from './relay-adapter-fields.js';
export * from './relay-trace-schemas.js';

/** The registered MCP names for Relay endpoint discovery and user notifications. */
export const RELAY_MESSAGE_TOOL_NAMES = ['relay_list_endpoints', 'relay_notify_user'] as const;

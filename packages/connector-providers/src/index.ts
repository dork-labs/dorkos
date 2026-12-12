/**
 * External connector SDK adapters shared by DorkOS runtimes and hosted services.
 *
 * @module connector-providers
 */
export * from './composio/index.js';
export {
  ConnectorEventPayloadProtector,
  connectorEventBody,
  connectorEventContentFor,
  normalizeConnectorEventContent,
  type ConnectorEventPayloadScope,
  type ConnectorEventPayloadKeys,
} from './event-content.js';
export * from './paid-operations.js';

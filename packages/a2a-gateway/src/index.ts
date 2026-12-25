/**
 * @dorkos/a2a-gateway -- A2A protocol gateway for DorkOS.
 *
 * Exposes DorkOS agents as A2A-compliant endpoints for cross-vendor agent
 * communication. Generates Agent Cards for the agents a caller may send to,
 * and answers every A2A method through DorkOS's direct send: a task is a run
 * (spec `send-to-an-agent` §11).
 *
 * @module a2a-gateway
 */

// Types
export type { A2aRun, A2aSendPort, CardGeneratorConfig } from './types.js';
export { A2aRefusal } from './types.js';

// The endpoints, as fetch-style handlers
export { createA2aGateway } from './http-handlers.js';
export type { A2aGateway, A2aGatewayDeps, A2aRpcOptions } from './http-handlers.js';

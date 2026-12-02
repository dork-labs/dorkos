/**
 * The chat route rows of the Relay contract (`../relay-groups.contract.test.ts`,
 * the login-off server with nothing set up), kept here so that file stays under
 * its line budget: the reads, and since A1 ruling R6 the plain doors and the
 * widening door (`POST /api/relay/bindings/widenings`).
 *
 * @module http/__tests__/contract/fixtures/relay-binding-rows
 */
import { z } from 'zod';
import { problemBody } from '@dorkos/http-kit';
import type { ContractCase } from '../harness.js';
import { BINDINGS } from './relay-shapes.js';

const JSON_TYPE = { 'content-type': /^application\/json\b/ };
const VALIDATION_FAILED = z
  .object({ code: z.literal('invalid_request'), issues: z.unknown() })
  .loose();
const CHAT_ROUTE_WIDENS = z.object({ code: z.literal('chat_route_widens') }).loose();
const BINDING_NOT_FOUND = problemBody('not_found', { detail: 'That chat route doesn’t exist.' });

/** The chat route rows, in the order the contract runs them. */
export const BINDING_ROWS: ContractCase[] = [
  {
    name: 'GET /bindings lists the chat routes',
    path: '/api/relay/bindings',
    expect: { status: 200, headers: JSON_TYPE, schema: BINDINGS },
  },
  {
    name: 'GET an unknown chat route is a 404',
    path: '/api/relay/bindings/contract-nobody',
    expect: { status: 404, body: BINDING_NOT_FOUND },
  },
  {
    name: 'POST /bindings with no adapter is a validation failure',
    method: 'POST',
    path: '/api/relay/bindings',
    body: { agentId: 'someone' },
    expect: { status: 400, schema: VALIDATION_FAILED },
  },
  {
    name: 'POST /bindings onto a connection that does not exist is refused',
    method: 'POST',
    path: '/api/relay/bindings',
    body: { adapterId: 'contract-nobody', agentId: 'someone' },
    expect: {
      status: 400,
      body: problemBody('invalid_request', { detail: 'That connection doesn’t exist.' }),
    },
  },
  {
    name: 'a move with an empty agent is a validation failure',
    method: 'POST',
    path: '/api/relay/bindings/widenings',
    body: { bindingId: 'contract-nobody', agentId: '' },
    expect: { status: 400, schema: VALIDATION_FAILED },
  },
  {
    name: 'a move of an unknown chat route is a 404 before anything is held',
    method: 'POST',
    path: '/api/relay/bindings/widenings',
    body: { bindingId: 'contract-nobody', agentId: 'contract-no-agent' },
    expect: { status: 404, body: BINDING_NOT_FOUND },
  },
  {
    name: 'a move sent to the plain door is refused, naming the widening door',
    method: 'PATCH',
    path: '/api/relay/bindings/contract-nobody',
    body: { agentId: 'contract-no-agent' },
    expect: { status: 403, schema: CHAT_ROUTE_WIDENS },
  },
  {
    name: 'PATCH a chat route with a field of the wrong type is a validation failure',
    method: 'PATCH',
    path: '/api/relay/bindings/contract-nobody',
    body: { canReply: 'yes' },
    expect: { status: 400, schema: VALIDATION_FAILED },
  },
  {
    name: 'PATCH an unknown chat route is a 404',
    method: 'PATCH',
    path: '/api/relay/bindings/contract-nobody',
    body: { label: 'x' },
    expect: { status: 404, body: BINDING_NOT_FOUND },
  },
  {
    name: 'DELETE an unknown chat route is a 404',
    method: 'DELETE',
    path: '/api/relay/bindings/contract-nobody',
    expect: { status: 404, body: BINDING_NOT_FOUND },
  },
];

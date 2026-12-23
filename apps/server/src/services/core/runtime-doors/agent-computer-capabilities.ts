/**
 * The agent computer on the capability mount (DOR-4978): its two reads here, its state on
 * `GET /api/computers` and its screen on `GET /api/computers/frame`, and its writes
 * (`agent-computer-writes.ts`), with the answers and refusals their hand routes had.
 *
 * **Where the hand routes were mounted** (`http.precheck: 'computers'`): while this server holds
 * no agent computer, every door answers the bare `/api` 404 first, as the unmounted routes did.
 *
 * **The install's owner only** (`http.callerBar: 'account-owner'`): the one decision the hand
 * group's guard ran (`refuseUnlessAccountOwner`), `403 person_only` or `403 owner_only` with
 * "Only the owner can use this computer.", on the REST path and on `/invoke` alike. A program's
 * key is `person_only`, login on or off. Below the mount a call has no pass and is refused
 * `person_only`; there is no MCP tool.
 *
 * **From the DorkOS app** (`http.requestFacts: ['clientId']`): then, as the guard did, the
 * window's `X-Client-Id`, read by the mount from the real request on both doors, or
 * `400 invalid_request`, "Open this from the DorkOS app.". The screen, control and input name the
 * window's control lease by the signed-in account and that window, as the hand routes did.
 *
 * Returning control (`DELETE /api/computers/control`) stays a hand route for now: its lease
 * travels in a DELETE body, which the mount reads only for a capability that declares
 * `http.deleteBody`. It has not moved yet.
 *
 * @module services/core/runtime-doors/agent-computer-capabilities
 */
import { ComputerFrameSchema, ComputerStatusSchema } from '@dorkos/shared/computer-schemas';
import { z } from 'zod';

import { defineCapability, type CapabilityDomain } from '../capabilities/capability-definition.js';
import {
  COMPUTER_HTTP_ERRORS,
  COMPUTER_SURFACE,
  onComputer,
  windowOwner,
} from './agent-computer-port.js';
import { computerWrites } from './agent-computer-writes.js';

const getStatus = defineCapability({
  id: 'computers.get_status',
  title: 'Read the agent computer’s state',
  description:
    'Reads the local agent computer’s state: whether this computer can run one, its phase, ' +
    'generation, whether it is ready, and its last error. Only the owner of this DorkOS, from ' +
    'the DorkOS app (`X-Client-Id`).',
  tier: 'observe',
  area: null,
  areaNote: 'the owner’s own agent computer; agents never read it here',
  input: z.object({}),
  output: ComputerStatusSchema,
  surfaces: { http: { method: 'get', path: '/api/computers', ...COMPUTER_SURFACE } },
  httpErrors: COMPUTER_HTTP_ERRORS,
  invoke: () => onComputer(ComputerStatusSchema, (port) => port.status()),
});

const getFrame = defineCapability({
  id: 'computers.get_frame',
  title: 'Read the agent computer’s screen',
  description:
    'Reads the agent computer’s desktop as a PNG frame, with whether this app window holds ' +
    'control, and renews that window’s control while it does. Only the owner of this DorkOS, ' +
    'from the DorkOS app (`X-Client-Id`).',
  tier: 'observe',
  area: null,
  areaNote: 'the owner’s own agent computer; agents never read it here',
  input: z.object({}),
  output: ComputerFrameSchema,
  surfaces: { http: { method: 'get', path: '/api/computers/frame', ...COMPUTER_SURFACE } },
  httpErrors: COMPUTER_HTTP_ERRORS,
  invoke: (_deps, _input, context) => {
    const owner = windowOwner(context);
    return onComputer(ComputerFrameSchema, (port) => port.frame(owner));
  },
});

/** The agent computer's doors, on every server; the `computers` precheck hides them where none is mounted. */
export const computerDoorDomain: CapabilityDomain = {
  name: 'computers',
  capabilities: [getStatus, getFrame, ...computerWrites],
};

/**
 * The agent computer's writes on the capability mount (DOR-4978), each with the answers and
 * refusals its hand route had, behind the doors' shared bar, precheck and window
 * (`agent-computer-port.ts`).
 *
 * **From the network** (`network: 'handler-rules'`, with no rule of its own): the owner signed in
 * on another device reaches them, as the hand routes let them through, behind the account-owner
 * bar (`http/hand-routes/network-reach.baseline.json`).
 *
 * **Audit:** the registry records every call (who, by which sign-in, never the input). Taking
 * and returning control, and a lease's first desktop action, also leave a row naming the
 * computer, written by the port (`routes/computers.ts`); never what was typed or clicked.
 *
 * @module services/core/runtime-doors/agent-computer-writes
 */
import {
  ComputerControlLeaseSchema,
  ComputerInputSchema,
  ComputerSessionSchema,
  ComputerStatusSchema,
  type ComputerInput,
} from '@dorkos/shared/computer-schemas';
import { z } from 'zod';

import {
  defineCapability,
  type CapabilityDefinition,
} from '../capabilities/capability-definition.js';
import {
  COMPUTER_HTTP_ERRORS,
  COMPUTER_SURFACE,
  onComputer,
  windowOwner,
  type ComputerPort,
} from './agent-computer-port.js';

/** What every write shares: the owner's own computer, reached from the network as before. */
const WRITE = {
  tier: 'act',
  area: null,
  areaNote: 'the owner’s own agent computer; agents never drive it here',
  network: 'handler-rules',
  httpErrors: COMPUTER_HTTP_ERRORS,
} as const;

/** What `{ ok: true }` answers, as the control and input routes did. */
const OkSchema = z.object({ ok: z.literal(true) }).strict();

/**
 * The object a desktop action is described as in the API document, which projects an object. It
 * keeps every field, so it only describes: the union before it is the hand route's own check.
 */
const DesktopActionShape = z
  .object({
    leaseId: z.string(),
    generation: z.number(),
    kind: z.enum(['pointer', 'key', 'text']),
  })
  .loose() as unknown as z.ZodType<ComputerInput, ComputerInput>;

/** A desktop action: the hand route's union, then its described shape. */
const DesktopActionSchema = ComputerInputSchema.pipe(DesktopActionShape);

/** One write whose answer is the computer's state. */
function stateWrite(
  id: `computers.${string}`,
  title: string,
  description: string,
  http: { method: 'post' | 'put' | 'delete'; path: string },
  action: (port: ComputerPort) => Promise<unknown>
): CapabilityDefinition {
  return defineCapability({
    id,
    title,
    description: `${description} Only the owner of this DorkOS, from the DorkOS app (\`X-Client-Id\`).`,
    ...WRITE,
    input: z.object({}),
    output: ComputerStatusSchema,
    surfaces: { http: { ...http, ...COMPUTER_SURFACE } },
    invoke: () => onComputer(ComputerStatusSchema, action),
  });
}

/** The agent computer's writes, in the order the mount serves them. */
export const computerWrites: readonly CapabilityDefinition[] = [
  stateWrite(
    'computers.create',
    'Create the agent computer',
    'Creates the local agent computer and answers with its state.',
    { method: 'post', path: '/api/computers' },
    (port) => port.create()
  ),
  // Running is a state of the computer: put it there to start, take it away to stop.
  stateWrite(
    'computers.start',
    'Start the agent computer',
    'Starts the retained agent computer and answers with its state.',
    { method: 'put', path: '/api/computers/running' },
    (port) => port.start()
  ),
  stateWrite(
    'computers.stop',
    'Stop the agent computer',
    'Stops the agent computer and answers with its state. `computer_cleanup_uncertain` does ' +
      'not confirm it shut down.',
    { method: 'delete', path: '/api/computers/running' },
    (port) => port.stop()
  ),
  stateWrite(
    'computers.open_sign_in_window',
    'Open sign-in inside the agent computer',
    'Opens the vendor’s own sign-in inside the agent computer and answers with its state.',
    { method: 'post', path: '/api/computers/sign-in-window' },
    (port) => port.signIn()
  ),
  defineCapability({
    id: 'computers.start_chat',
    title: 'Start a chat on the agent computer',
    description:
      'Creates a chat bound to the agent computer and answers with its id, folder and runtime. ' +
      'Only the owner of this DorkOS, from the DorkOS app (`X-Client-Id`).',
    ...WRITE,
    input: z.object({}),
    output: ComputerSessionSchema,
    surfaces: { http: { method: 'post', path: '/api/computers/sessions', ...COMPUTER_SURFACE } },
    invoke: () => onComputer(ComputerSessionSchema, (port) => port.session()),
  }),
  defineCapability({
    id: 'computers.take_control',
    title: 'Take control of the agent computer',
    description:
      'Interrupts agent work and gives this app window control of the agent computer’s desktop, ' +
      'answering with the control lease. Only the owner of this DorkOS, from the DorkOS app ' +
      '(`X-Client-Id`).',
    ...WRITE,
    input: z.object({}),
    output: ComputerControlLeaseSchema,
    surfaces: { http: { method: 'post', path: '/api/computers/control', ...COMPUTER_SURFACE } },
    invoke: (_deps, _input, context) => {
      const owner = windowOwner(context);
      return onComputer(ComputerControlLeaseSchema, (port) => port.acquire(owner));
    },
  }),
  defineCapability({
    id: 'computers.return_control',
    title: 'Return control of the agent computer',
    description:
      'Returns this app window’s control lease and releases any input it held. The lease travels ' +
      'in the body. Only the owner of this DorkOS, from the DorkOS app (`X-Client-Id`); anyone ' +
      'else is refused `person_only` or `owner_only`.',
    ...WRITE,
    input: z.object({ leaseId: z.string().min(1).max(128) }).strict(),
    output: OkSchema,
    surfaces: {
      http: {
        method: 'delete',
        path: '/api/computers/control',
        deleteBody: true,
        ...COMPUTER_SURFACE,
        inputRefusal: { detail: 'Send the control lease to return.', issues: true },
      },
    },
    invoke: (_deps, { leaseId }, context) => {
      const owner = windowOwner(context);
      return onComputer(OkSchema, async (port) => {
        await port.release(owner, leaseId);
        return { ok: true };
      });
    },
  }),
  defineCapability({
    id: 'computers.send_input',
    title: 'Send one desktop action to the agent computer',
    description:
      'Sends one pointer, key or text action to the agent computer under this window’s control ' +
      'lease and generation. Only the owner of this DorkOS, from the DorkOS app (`X-Client-Id`).',
    ...WRITE,
    input: DesktopActionSchema,
    output: OkSchema,
    surfaces: {
      http: {
        method: 'post',
        path: '/api/computers/input',
        ...COMPUTER_SURFACE,
        inputRefusal: { detail: 'That isn’t a desktop action.', issues: true },
      },
    },
    invoke: (_deps, action, context) => {
      const owner = windowOwner(context);
      return onComputer(OkSchema, async (port) => {
        await port.input(owner, action);
        return { ok: true };
      });
    },
  }),
];

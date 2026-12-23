import { configureComputerMesh } from '../startup/computer-agent.js';
import type { MeshCore } from '@dorkos/mesh';
import { getComputerService, computerSetupFailed } from '../startup/computers.js';
import { Hono, type Context } from 'hono';
import { z } from 'zod';
import { type ComputerService, ComputerRefusal } from '../services/computers/computer-service.js';
import { COMPUTER_PROBLEMS } from '../services/core/runtime-doors/agent-computer-refusals.js';
import {
  computerPort,
  setComputerPort,
  type ComputerPort,
} from '../services/core/runtime-doors/agent-computer-port.js';
import { recordAudit } from '../services/record/audit/audit-trail.js';
import { refuseUnlessAccountOwner } from '../lib/caller-authority.js';
import { honoRequestFacts } from '../http/request-facts.js';
import { problem, problemBody, readJsonBody, validationProblem } from '@dorkos/http-kit';
import { logger, logError } from '../lib/logger.js';
import { env } from '../env.js';
import type { ApiEnv } from '../http/api-chain.js';
import type { CapabilityDoorPorts } from './capability-dispatch.js';
import { API_NOT_FOUND_DETAIL } from '../http/problems/api-not-found.js';

/** Narrow service boundary for the authenticated computer routes and the reads' doors. */
export type ComputerRoutesService = Pick<
  ComputerService,
  | 'status'
  | 'create'
  | 'start'
  | 'stop'
  | 'signIn'
  | 'session'
  | 'frame'
  | 'acquire'
  | 'release'
  | 'input'
>;
const releaseSchema = z.object({ leaseId: z.string().min(1).max(128) }).strict();
const clientSchema = z
  .string()
  .min(1)
  .max(128)
  .regex(/^[A-Za-z0-9_-]+$/);

/**
 * Mount what is left of the owner-only local computer actions under `/api/computers`: returning
 * control, whose lease travels in a DELETE body (the mount reads one only where a capability
 * declares `http.deleteBody`, and this one has not moved yet). Every other
 * computer path is a capability the mount serves
 * (`services/core/runtime-doors/agent-computer-capabilities.ts`), behind the same owner bar and
 * window check, declared (DOR-4978).
 */
export function createComputerRoutes(service: ComputerRoutesService): Hono<ApiEnv> {
  const routes = new Hono<ApiEnv>();
  routes.use('*', async (c, next) => {
    const facts = honoRequestFacts(c);
    const refusal = refuseUnlessAccountOwner(facts);
    if (refusal)
      return problem(c, refusal === 'not-a-person' ? 'person_only' : 'owner_only', {
        detail: 'Only the owner can use this computer.',
      });
    const client = clientSchema.safeParse(c.req.header('X-Client-Id'));
    if (!client.success)
      return problem(c, 'invalid_request', { detail: 'Open this from the DorkOS app.' });
    await next();
  });
  const owner = (c: Context<ApiEnv>) =>
    JSON.stringify([
      honoRequestFacts(c).user?.userId ?? 'local-owner',
      c.req.header('X-Client-Id'),
    ]);
  routes.delete('/control', async (c) => {
    const body = releaseSchema.safeParse(await readJsonBody(c));
    if (!body.success)
      return validationProblem(c, body.error, { detail: 'Send the control lease to return.' });
    try {
      await service.release(owner(c), body.data.leaseId);
      recordComputerControl('computers.control_returned', 'Returned control of the agent computer');
      return c.json({ ok: true });
    } catch (error) {
      if (error instanceof ComputerRefusal) {
        const { code, detail } = COMPUTER_PROBLEMS[error.code];
        return problem(c, code, { detail });
      }
      logger.warn('[Computers] A computer action failed', logError(error));
      const { code, detail } = COMPUTER_PROBLEMS.unavailable;
      return problem(c, code, { detail });
    }
  });
  return routes;
}

/** The audit actions the computer's control leaves (Security, DOR-4978). */
type ComputerControlAction =
  'computers.control_taken' | 'computers.control_returned' | 'computers.input_started';

/**
 * Record a change of control of the agent computer: who (the request's own audit actor), by which
 * sign-in (its hashed credential), and which computer. Never an action's content.
 *
 * @param action - What happened.
 * @param summary - One plain line for the app.
 */
function recordComputerControl(action: ComputerControlAction, summary: string): void {
  recordAudit({
    action,
    operation: 'execute',
    target: { type: 'computer', id: 'local', name: 'Agent computer' },
    outcome: 'ok',
    summary,
  });
}

/** How many leases the input record remembers, so a long-running server holds a bounded set. */
const LEASES_REMEMBERED = 64;

/**
 * The computer as the capability doors reach it, recording control taken and each lease's first
 * desktop action (never a keystroke, never what it was).
 *
 * @param service - The computer the routes hold.
 * @returns The port.
 */
function computerPortFor(service: ComputerRoutesService): ComputerPort {
  const started = new Set<string>();
  return {
    status: () => service.status(),
    frame: (who) => service.frame(who),
    create: () => service.create(),
    start: () => service.start(),
    stop: () => service.stop(),
    signIn: () => service.signIn(),
    session: () => service.session(),
    acquire: async (who) => {
      const lease = await service.acquire(who);
      recordComputerControl('computers.control_taken', 'Took control of the agent computer');
      return lease;
    },
    input: async (who, action) => {
      await service.input(who, action);
      if (started.has(action.leaseId)) return;
      started.add(action.leaseId);
      if (started.size > LEASES_REMEMBERED) started.delete(started.values().next().value!);
      recordComputerControl('computers.input_started', 'Used the agent computer under control');
    },
    refusalOf: (error) => (error instanceof ComputerRefusal ? error.code : undefined),
  };
}

/**
 * A service that holds no computer: status reports setup failed and every
 * action is refused as unavailable. It starts nothing and writes nothing.
 */
function unavailableComputerService(): ComputerRoutesService {
  const unavailable = async () => {
    throw new ComputerRefusal('unavailable');
  };
  return {
    status: async () => ({
      id: 'local',
      name: 'Agent computer',
      supported: process.platform === 'darwin' && process.arch === 'arm64',
      phase: 'failed',
      generation: 0,
      ready: false,
      error: { code: 'setup-failed' },
    }),
    create: unavailable,
    start: unavailable,
    stop: unavailable,
    signIn: unavailable,
    session: unavailable,
    frame: unavailable,
    acquire: unavailable,
    release: unavailable,
    input: unavailable,
  };
}

/**
 * Mount the current startup service, or an explicit route-test service, and hand the same one to
 * the computer's capability doors (`setComputerPort`), which answer the `/api` 404 where
 * these routes are not mounted.
 */
export function mountComputerRoutes(
  app: Hono<ApiEnv>,
  injected?: ComputerRoutesService,
  mesh?: Pick<MeshCore, 'registerByPath'>
): void {
  if (mesh) configureComputerMesh(mesh);
  // The test server never registers the computer runtime, so without the stub
  // the route census could not see these routes (DOR-4978).
  const service =
    injected ??
    getComputerService() ??
    (computerSetupFailed() || env.DORKOS_TEST_RUNTIME ? unavailableComputerService() : undefined);
  setComputerPort(service && computerPortFor(service));
  if (service) app.route('/api/computers', createComputerRoutes(service));
}

/**
 * The doors' ports with the `computers` precheck added (DOR-4978): the bare `/api` 404 while no
 * agent computer is mounted on this server, as a path under `/api/computers` answered unmounted.
 *
 * @param ports - The ports the doors run, if any.
 * @returns The ports the mount and `/invoke` run.
 */
export function withComputerPrecheck(ports: CapabilityDoorPorts): CapabilityDoorPorts {
  const unmounted = () => problemBody('not_found', { detail: API_NOT_FOUND_DETAIL });
  return {
    ...ports,
    prechecks: {
      ...ports.prechecks,
      computers: () => (computerPort() ? undefined : unmounted()),
    },
  };
}

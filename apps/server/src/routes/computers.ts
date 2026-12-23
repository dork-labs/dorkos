import { configureComputerMesh } from '../startup/computer-agent.js';
import type { MeshCore } from '@dorkos/mesh';
import { getComputerService, computerSetupFailed } from '../startup/computers.js';
import { Hono, type Context } from 'hono';
import { z } from 'zod';
import {
  ComputerInputSchema,
  ComputerStatusSchema,
  ComputerControlLeaseSchema,
  ComputerSessionSchema,
} from '@dorkos/shared/computer-schemas';
import { type ComputerService, ComputerRefusal } from '../services/computers/computer-service.js';
import { COMPUTER_PROBLEMS } from '../services/core/runtime-doors/agent-computer-refusals.js';
import {
  computerReadPort,
  setComputerReadPort,
} from '../services/core/runtime-doors/agent-computer-capabilities.js';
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
 * Mount owner-only local computer actions under `/api/computers`. Its two reads, the state and
 * the screen, are capabilities the mount serves (`services/core/runtime-doors/agent-computer-capabilities.ts`), behind the same
 * owner bar and window check, declared (DOR-4978).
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
  const execute = async (
    c: Context<ApiEnv>,
    action: () => Promise<unknown>,
    schema: z.ZodType = z.unknown()
  ) => {
    try {
      return c.json(schema.parse(await action()));
    } catch (error) {
      if (error instanceof ComputerRefusal) {
        const { code, detail } = COMPUTER_PROBLEMS[error.code];
        return problem(c, code, { detail });
      }
      logger.warn('[Computers] A computer action failed', logError(error));
      const { code, detail } = COMPUTER_PROBLEMS.unavailable;
      return problem(c, code, { detail });
    }
  };
  routes.post('/', (c) => execute(c, () => service.create(), ComputerStatusSchema));
  // Running is a state of the computer: put it there to start, take it away to stop.
  routes.put('/running', (c) => execute(c, () => service.start(), ComputerStatusSchema));
  routes.delete('/running', (c) => execute(c, () => service.stop(), ComputerStatusSchema));
  routes.post('/sign-in-window', (c) => execute(c, () => service.signIn(), ComputerStatusSchema));
  routes.post('/sessions', (c) => execute(c, () => service.session(), ComputerSessionSchema));
  routes.post('/control', (c) =>
    execute(c, () => service.acquire(owner(c)), ComputerControlLeaseSchema)
  );
  routes.delete('/control', async (c) => {
    const body = releaseSchema.safeParse(await readJsonBody(c));
    if (!body.success)
      return validationProblem(c, body.error, { detail: 'Send the control lease to return.' });
    return execute(c, async () => {
      await service.release(owner(c), body.data.leaseId);
      return { ok: true };
    });
  });
  routes.post('/input', async (c) => {
    const body = ComputerInputSchema.safeParse(await readJsonBody(c));
    if (!body.success)
      return validationProblem(c, body.error, { detail: 'That isn’t a desktop action.' });
    return execute(c, async () => {
      await service.input(owner(c), body.data);
      return { ok: true };
    });
  });
  return routes;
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
 * the computer's capability doors (`setComputerReadPort`), which answer the `/api` 404 where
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
  setComputerReadPort(
    service && {
      status: () => service.status(),
      frame: (owner) => service.frame(owner),
      refusalOf: (error) => (error instanceof ComputerRefusal ? error.code : undefined),
    }
  );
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
      computers: () => (computerReadPort() ? undefined : unmounted()),
    },
  };
}

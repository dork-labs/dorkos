/**
 * `GET /api/runs/:runId/events`, the run stream over Server-Sent Events (spec
 * `send-to-an-agent` §9.2, D9): one run's status and reply, for a caller that
 * may read it. A hand route on the allowlist, since a capability cannot stream.
 *
 * The caller is named by the one builder (`callerOfRequest`), and meets the gate
 * and the reader check `runs.get` runs (`run-stream-admission.ts`, §9.5): anyone who may not read
 * the run, and a run that does not exist, get the same `404 not_found`. What
 * the stream carries is `services/runs/sends/run-stream.ts`. Comment lines keep
 * an idle connection open; nothing here ends a stream for time.
 *
 * @module routes/run-events
 */
import { Hono } from 'hono';
import { problem, sendProblem } from '@dorkos/http-kit';
import { SSE } from '../config/constants.js';
import type { ApiEnv } from '../http/api-chain.js';
import { streamToNodeResponse } from '../http/raw-node-stream.js';
import { honoRequestFacts } from '../http/request-facts.js';
import { initSSEStream } from '../services/core/streams/stream-adapter.js';
import { CapabilityToolError } from '../services/core/capabilities/capability-definition.js';
import { callerContext } from '../services/core/capabilities/context/caller.js';
import type { CapabilityRegistry } from '../services/core/capabilities/index.js';
import type { TurnRun } from '../services/runs/run-types.js';
import { runStreamHub } from '../services/runs/sends/run-stream.js';
import { callerOfRequest } from './capability-caller.js';
import { gateResponse, toolRefusalProblem } from './capability-refusals.js';
import { admitRunReader } from './run-stream-admission.js';

/** The keepalive: an SSE comment line, which a reader ignores. */
const KEEPALIVE = ': keepalive\n\n';

/**
 * The run stream's route.
 *
 * @param registry - The capability registry boot composed, for the gate `runs.get` runs.
 */
export function createRunEventsRoutes(
  registry: () => CapabilityRegistry | undefined
): Hono<ApiEnv> {
  const router = new Hono<ApiEnv>();

  router.get('/:runId/events', async (c) => {
    const doors = { registry: registry(), hub: runStreamHub() };
    if (!doors.registry || !doors.hub) {
      return problem(c, 'temporarily_unavailable', { detail: 'DorkOS is still starting.' });
    }
    const { hub } = doors;
    const facts = honoRequestFacts(c);
    const { caller } = callerContext({ callerPass: callerOfRequest(facts) });
    if (!caller) return sendProblem(c, toolRefusalProblem({ code: 'SEND_CALLER_UNIDENTIFIED' }));
    const context = {
      caller,
      ...(facts.agentIdentity ? { identity: facts.agentIdentity } : {}),
    };
    let run: TurnRun;
    try {
      const admitted = await admitRunReader(
        { registry: doors.registry, hub },
        context,
        c.req.param('runId')
      );
      if ('refused' in admitted) return gateResponse(c, admitted.refused);
      run = admitted.run;
    } catch (err) {
      if (err instanceof CapabilityToolError) {
        return sendProblem(c, toolRefusalProblem(err.payload));
      }
      throw err;
    }
    // Taken before the headers, so a server at capacity answers a readable 503.
    const release = hub.reserve(caller);
    if (!release) {
      return problem(c, 'temporarily_unavailable', {
        detail: 'Too many live connections are open. Try again soon.',
      });
    }
    const header = facts.headers['last-event-id'];
    const lastEventId = typeof header === 'string' ? header : undefined;

    try {
      return await streamToNodeResponse(c, async (res, { signal }) => {
        initSSEStream(res);
        let done!: () => void;
        const ended = new Promise<void>((resolve) => (done = resolve));
        const leave = await hub.open(
          run,
          {
            write: (frame) => {
              if (res.writableEnded || res.destroyed) return;
              // A reader that stopped reading is dropped, not buffered for without end; it
              // reconnects to a replay or a snapshot.
              if (res.writableLength > SSE.MAX_BUFFERED_BYTES) res.destroy();
              else res.write(frame);
            },
            close: () => {
              res.end();
              done();
            },
            context,
          },
          lastEventId
        );
        const keepalive = setInterval(() => {
          if (res.writableEnded) clearInterval(keepalive);
          else res.write(KEEPALIVE);
        }, SSE.HEARTBEAT_INTERVAL_MS);
        signal.addEventListener('abort', () => done(), { once: true });
        try {
          if (!signal.aborted) await ended;
        } finally {
          clearInterval(keepalive);
          leave();
        }
      });
    } finally {
      release();
    }
  });

  return router;
}

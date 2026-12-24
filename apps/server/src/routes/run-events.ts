/**
 * `GET /api/runs/:runId/events`, the run stream over Server-Sent Events (spec
 * `send-to-an-agent` §9.2, D9): one run's status and reply, for a caller that
 * may read it. A hand route on the allowlist, since a capability cannot stream.
 *
 * The caller is named by the one builder (`callerOfRequest`) and checked by the
 * same function `runs.get` uses (`readableRun`, §9.5): anyone who may not read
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
import { readableRun } from '../services/runs/sends/run-reader.js';
import { runStreamHub } from '../services/runs/sends/run-stream.js';
import { callerOfRequest } from './capability-caller.js';
import { toolRefusalProblem } from './capability-refusals.js';

/** The keepalive: an SSE comment line, which a reader ignores. */
const KEEPALIVE = ': keepalive\n\n';

const router = new Hono<ApiEnv>();

router.get('/:runId/events', async (c) => {
  const hub = runStreamHub();
  if (!hub) {
    return problem(c, 'temporarily_unavailable', { detail: 'DorkOS is still starting.' });
  }
  const facts = honoRequestFacts(c);
  const { caller } = callerContext({ callerPass: callerOfRequest(facts) });
  if (!caller) return sendProblem(c, toolRefusalProblem({ code: 'SEND_CALLER_UNIDENTIFIED' }));
  let run;
  try {
    run = readableRun(hub.deps, caller, c.req.param('runId'));
  } catch (err) {
    if (err instanceof CapabilityToolError) return sendProblem(c, toolRefusalProblem(err.payload));
    throw err;
  }
  const context = {
    caller,
    ...(facts.agentIdentity ? { identity: facts.agentIdentity } : {}),
  };
  const header = facts.headers['last-event-id'];
  const lastEventId = typeof header === 'string' ? header : undefined;

  return streamToNodeResponse(c, async (res, { signal }) => {
    initSSEStream(res);
    let done!: () => void;
    const ended = new Promise<void>((resolve) => (done = resolve));
    const leave = await hub.open(
      run,
      {
        write: (frame) => {
          if (!res.writableEnded) res.write(frame);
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
});

export default router;

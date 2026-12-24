/**
 * `agent.send` over HTTP (spec `send-to-an-agent` §4.1, §4.3, D7): the
 * capability mount serves `POST /api/messages` with a `202` and
 * `Location: /api/runs/{runId}` (P1, the HTTP door), the caller is the one the
 * server named and nothing the request says (P39), and a caller the policy
 * refuses reads exactly what a missing agent reads (P7). Real SQLite and the
 * real run record behind the real mount.
 *
 * @vitest-environment node
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { agentSends } from '@dorkos/db';
import request from '@dorkos/test-utils/supertest';
import { swappableServer } from '@dorkos/test-utils/listening-server';
import { initConfigManager } from '../../services/core/config-manager.js';
import { toolRefusalProblem } from '../capability-refusals.js';
import { capabilityGroup } from '../../http/__tests__/capability-group.js';
import { honoGroupListener } from '../../http/__tests__/hono-group-listener.js';
import type { RequestUser } from '../../services/core/auth/session-gate.js';
import type { AgentIdentity } from '../../services/core/agent-identity/index.js';
import { writeSendPolicy } from '../../services/mesh/send-policy/send-policy-store.js';
import { agentSendDomain } from '../../services/runs/sends/send-capability.js';
import {
  AGENT,
  runRow,
  sendWorld,
  type SendWorld,
} from '../../services/runs/sends/__tests__/send-fixture.js';

const KEY = 'key-build-bot';
const OTHER_KEY = 'key-docs-bot';

let world: SendWorld;
const as: { user?: RequestUser; identity?: AgentIdentity } = {};

const site = swappableServer();
let home: string;

beforeAll(() => {
  home = mkdtempSync(join(tmpdir(), 'dorkos-agent-send-http-'));
  initConfigManager(home);
});
afterAll(() => rmSync(home, { recursive: true, force: true }));

beforeEach(() => {
  world = sendWorld([{ id: KEY }, { id: OTHER_KEY }]);
  as.user = { userId: 'owner-1', credential: 'api-key', credentialId: KEY } as RequestUser;
  delete as.identity;
  site.mount(
    honoGroupListener(capabilityGroup(agentSendDomain, { directSendDeps: world.deps }), {
      before: async (c, next) => {
        if (as.user) c.set('user', as.user);
        if (as.identity) c.set('agentIdentity', as.identity);
        await next();
      },
    })
  );
});

const body = { to: AGENT, words: 'Draft the release notes.' };

describe('POST /api/messages', () => {
  it('answers 202 at acceptance with Location and the run (P1, HTTP)', async () => {
    const res = await request(site.server).post('/api/messages').send(body);
    expect(res.status).toBe(202);
    expect(res.headers.location).toBe(`/api/runs/${res.body.runId}`);
    expect(res.body).toMatchObject({
      run: `dork:turn:${res.body.runId}`,
      agent: `dork:agent:${AGENT}`,
      status: 'queued',
      caller: { kind: 'program', name: `Bot ${KEY}` },
      stream: `/api/runs/${res.body.runId}/events`,
    });
    expect(runRow(world.db, res.body.runId).origin).toMatchObject({ caller: 'program' });
  });

  it('refuses a body that names a caller, and reads no caller off a header (P39)', async () => {
    const named = await request(site.server)
      .post('/api/messages')
      .send({ ...body, caller: { kind: 'person' }, wordsTrusted: true });
    expect(named.status).toBe(400);
    expect(named.body.code).toBe('invalid_request');
    const forged = await request(site.server)
      .post('/api/messages')
      .set('x-dorkos-caller', 'person')
      .send(body);
    expect(forged.status).toBe(202);
    expect(runRow(world.db, forged.body.runId).origin).toMatchObject({
      caller: 'program',
      wordsTrusted: false,
    });
  });

  it('answers a refused caller exactly as a missing agent (P7, HTTP)', async () => {
    writeSendPolicy(
      world.db,
      AGENT,
      {
        programs: { mode: 'listed', ids: [OTHER_KEY] },
        agents: { mode: 'none' },
        outsidePeers: false,
      },
      'owner-1'
    );
    const refused = await request(site.server).post('/api/messages').send(body);
    const missing = await request(site.server)
      .post('/api/messages')
      .send({ ...body, to: '01JZAGENTCCC0000000000000C' });
    expect(refused.status).toBe(404);
    expect(refused.body).toEqual(missing.body);
    expect(refused.body.detail).toBe('No agent you can send to has that name.');
  });

  it('refuses a revoked agent token before the handler, saving nothing', async () => {
    delete as.user;
    as.identity = {
      agentPath: '/agents/gone',
      displayName: 'Gone',
      createdAt: '2026-12-24T00:00:00.000Z',
      inactive: 'revoked',
    } as AgentIdentity;
    const res = await request(site.server).post('/api/messages').send(body);
    expect(res.status).toBe(403);
    expect(world.db.select().from(agentSends).all()).toHaveLength(0);
  });

  it('answers the send’s own refusals with their codes and statuses (§4.4)', () => {
    const problem = (code: string) => toolRefusalProblem({ code, error: '' });
    expect(problem('SEND_CALLER_UNIDENTIFIED')).toMatchObject({
      status: 403,
      code: 'caller_unidentified',
    });
    expect(problem('SEND_KEY_REUSED')).toMatchObject({
      status: 422,
      code: 'idempotency_key_reused',
    });
    expect(toolRefusalProblem({ code: 'SEND_KEY_IN_FLIGHT', retryAfterMs: 1000 })).toMatchObject({
      status: 409,
      code: 'idempotency_key_in_flight',
      retryAfterMs: 1000,
    });
    expect(problem('SEND_AGENT_PAUSED')).toMatchObject({ status: 409, code: 'agent_paused' });
    expect(problem('RUN_NOT_FOUND')).toMatchObject({
      status: 404,
      detail: 'No run you can read has that id.',
    });
  });
});

/**
 * Who reads the request text behind a waiting card (`approvals.get_full_detail`), on
 * `GET /api/approvals/{id}/full-detail` and by id through `/invoke` alike, behind the reach gate
 * the app runs. The list of waiting cards says only where the text is.
 *
 * @vitest-environment node
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { noopLogger } from '@dorkos/shared/logger';
import request from '@dorkos/test-utils/supertest';
import { swappableServer } from '@dorkos/test-utils/listening-server';
import { createTestDb } from '@dorkos/test-utils/db';

import { honoGroupListener } from '../../http/__tests__/hono-group-listener.js';
import { installPrograms, keyUser } from '../../lib/program-reach/__tests__/program-fixture.js';
import { installProgramReach } from '../../lib/program-reach/program-reach.js';
import { programReachGate } from '../../middleware/program-reach-gate.js';
import { ApprovalService, hashApprovalInput } from '../../services/core/approvals/index.js';
import { approvalsDomain } from '../../services/core/approvals/approval-withdraw-capability.js';
import { composeRegistry } from '../../services/core/capabilities/index.js';
import { initConfigManager } from '../../services/core/config-manager.js';
import { createCapabilitiesInvokeRoutes } from '../capabilities-invoke.js';
import { createCapabilityHttpRoutes } from '../capability-http.js';
import { approvalGroups } from './approval-groups.js';

const AGENT = { 'x-dorkos-agent': 'made-up-agent-token' };
const NOTE = 'Remember the made-up garden plan. '.repeat(20);

describe('the request text behind a waiting card', () => {
  const target = swappableServer();
  let approvals: ApprovalService;
  let db: ReturnType<typeof createTestDb>;
  let home: string;

  beforeAll(() => {
    home = fs.mkdtempSync(path.join(os.tmpdir(), 'dorkos-request-text-'));
    initConfigManager(home);
  });
  afterAll(() => fs.rmSync(home, { recursive: true, force: true }));

  beforeEach(() => {
    db = createTestDb();
    approvals = new ApprovalService(db);
    installPrograms([
      { id: 'key-all', row: { reach: 'all' } },
      { id: 'key-own', row: { reach: 'own' } },
    ]);
  });
  afterEach(() => installProgramReach(null));

  /** Raise a card whose sentence leaves the note off. */
  const askToSave = () =>
    approvals.request({
      capabilityId: 'files.write',
      inputHash: hashApprovalInput({ note: NOTE }),
      summary: 'Save a note',
      wholeRequest: { arguments: { note: NOTE, token: 'made-up-token' } },
    }).approvalId;

  /** The answer on both doors, which must be the same one. */
  async function read(id: string, caller: { keyId?: string; agent?: boolean } = {}) {
    const registry = composeRegistry([approvalsDomain], {
      logger: noopLogger,
      approvalWithdrawDeps: { db },
    });
    const app = target.mount(
      honoGroupListener(
        [
          // First, so the card's detail is read from this registry, which has the database.
          {
            path: '/',
            routes: createCapabilityHttpRoutes({
              registry: () => registry,
              capabilities: registry.capabilities,
            }),
          },
          ...approvalGroups(approvals),
          { path: '/api/capabilities', routes: createCapabilitiesInvokeRoutes(registry) },
        ],
        {
          before: async (c, next) => {
            if (!caller.keyId) return next();
            c.set('user', keyUser(caller.keyId));
            return programReachGate(c, next);
          },
        }
      )
    );
    const headers = caller.agent ? AGENT : {};
    const rest = await request(app).get(`/api/approvals/${id}/full-detail`).set(headers);
    const invoked = await request(app)
      .post('/api/capabilities/approvals.get_full_detail/invoke')
      .set(headers)
      .send({ id });
    expect([invoked.status, invoked.body]).toEqual([rest.status, rest.body]);
    const list = await request(app).get('/api/approvals/pending').set(headers);
    return { rest, list };
  }

  it('shows the request text on an action card', async () => {
    const { rest } = await read(askToSave());
    expect([rest.status, rest.body]).toEqual([
      200,
      {
        kind: 'fields',
        fields: [
          { name: 'note', value: NOTE },
          { name: 'token', value: '(hidden)' },
        ],
      },
    ]);
  });

  it('answers a key that reaches every chat, as a card’s people-only detail does', async () => {
    const { rest } = await read(askToSave(), { keyId: 'key-all' });
    expect([rest.status, rest.body.kind]).toEqual([200, 'fields']);
  });

  it.each([
    ['an agent', { agent: true }, 404, 'not_found'],
    ['an agent holding a key', { agent: true, keyId: 'key-all' }, 404, 'not_found'],
    ['a key that reaches its own chats only', { keyId: 'key-own' }, 403, 'person_only'],
  ])('keeps the request text for the person: %s', async (_who, caller, status, code) => {
    const { rest } = await read(askToSave(), caller);
    expect([rest.status, rest.body.code]).toEqual([status, code]);
    expect(rest.text).not.toContain('garden plan');
  });

  it('says in the waiting list only where the text is', async () => {
    const id = askToSave();
    for (const caller of [{}, { agent: true }]) {
      const { list } = await read(id, caller);
      expect(list.body.approvals[0]).toMatchObject({ approvalId: id, requestText: 'stored' });
      expect(list.text).not.toContain('garden plan');
    }
  });

  it('answers 404 once the card is answered', async () => {
    const id = askToSave();
    approvals.grant(id);
    const { rest } = await read(id);
    expect([rest.status, rest.body.code]).toEqual([404, 'not_found']);
  });
});

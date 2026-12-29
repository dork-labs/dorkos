/**
 * What a mini app sends for the person (DOR-4978): from the network, and from a caller who has not
 * proven they own this DorkOS, a forward and a reply are held to the runtime default or refused, and
 * they answer on their own paths alone. A kept comment is read again when the person confirms it.
 * The network reach census names tests here as its proofs (`http/__tests__/network-reach-proofs.ts`).
 *
 * @vitest-environment node
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { auditEvents } from '@dorkos/db';

import { configManager } from '../../services/core/config-manager.js';
import { readOwnerAccount } from '../../services/core/auth/index.js';
import { resetHeldStepUpsForTests } from '../../services/core/auth/step-up/step-up-holds.js';
import { extensionDoorRoutes } from '../../services/extensions/http-capabilities/__tests__/extension-doors-fixture.js';
import { extensionForwardCapabilities } from '../../services/extensions/http-capabilities/extension-forward-capabilities.js';
import {
  forwardAgentsOf,
  setForwardAgents,
} from '../../services/extensions/forward/person-forward.js';
import { AccountIds } from '../../services/record/audit/account-ids.js';
import { AuditLog } from '../../services/record/audit/audit-log.js';
import { initAuditTrail, resetAuditTrail } from '../../services/record/audit/audit-trail.js';
import { recordingRunner } from '../../services/rooms/__tests__/room-test-harness.js';
import { createRoomSubsystem, setRoomService } from '../../services/rooms/index.js';
import { auditForward, auditReply } from '../mini-app-call-audit.js';
import { frontDoorStepUpHarness } from './front-door-step-up-harness.js';

const APP = 'northwind-desk';
const FORWARD = `/api/extensions/${APP}/forward`;
const AGENTS = `/api/extensions/${APP}/forward-agents`;
const REPLIES = `/api/extensions/${APP}/rooms/room-1/threads/entry-1/replies`;
const WORDS = 'Made-up private words';
const TITLE = 'Made-up item title';
const COMMENT = { text: WORDS, itemId: 'item-1', itemTitle: TITLE };
const AGENT = { id: 'agent-ana', name: 'Ana', handle: 'ana' };
const RECEIPT = { id: 'forward-1', agent: AGENT, sentAt: '2026-12-27T10:00:00.000Z' };
const POSTED = {
  id: 'reply-1',
  seq: 2,
  author: { id: 'person', name: 'You', kind: 'person', isYou: true },
  createdAt: '2026-12-27T10:00:00.000Z',
  text: WORDS,
};

const forwards = {
  forward: vi.fn(() => RECEIPT),
  pendingGrant: vi.fn(),
  allow: vi.fn(() => ({ ...RECEIPT, itemId: 'item-1' })),
  registered: vi.fn(() => AGENT),
  agents: vi.fn(() => ({ agents: [AGENT], missing: [] })),
};
const reply = vi.fn((..._args: unknown[]) => POSTED);
const calls = {
  forwards,
  threads: { reply },
  isIn: () => true,
  audit: { forward: auditForward, reply: auditReply },
} as never;

const manager = {
  get: () => ({
    id: APP,
    status: 'compiled',
    manifest: {
      id: APP,
      name: 'Northwind Desk',
      version: '1.0.0',
      capabilities: { forward: true, rooms: true },
    },
  }),
};

const owner = frontDoorStepUpHarness(
  () => [{ path: '/', routes: extensionDoorRoutes(manager as never, { calls }) }],
  { headers: () => ({ 'X-Client-Id': 'web-test' }) }
);

beforeAll(() => {
  const db = owner.db();
  const subsystem = createRoomSubsystem({ db, turns: recordingRunner([]) });
  setRoomService(subsystem.service);
  subsystem.authors.bindOwner(readOwnerAccount()!.id);
  initAuditTrail({
    log: new AuditLog(db),
    accounts: new AccountIds({ db, installId: 'inst-1', readOwnerAccount: () => null }),
  });
  return () => resetAuditTrail();
});
beforeEach(() => {
  vi.clearAllMocks();
  resetHeldStepUpsForTests();
  forwards.pendingGrant.mockReturnValue({ ...COMMENT, agentId: AGENT.id });
  setForwardAgents(APP, []);
});
afterEach(() => configManager.set('auth', { enabled: true }));

describe('from the network', () => {
  it('holds a forward on its own path from the network to the runtime default', async () => {
    expect((await owner.call('post', FORWARD, 'lan').send(COMMENT)).status).toBe(201);
    expect(forwards.forward).toHaveBeenCalledWith(
      expect.objectContaining({ bound: 'runtime-default' }),
      expect.anything()
    );
  });

  it('answers a forward by id from the network as an id nobody has, and sends nothing', async () => {
    const res = await owner
      .call('post', '/api/capabilities/extensions.forward/invoke', 'lan')
      .send({ id: APP, comment: COMMENT });
    expect(res.status).toBe(404);
    expect(forwards.forward).not.toHaveBeenCalled();
  });

  it('holds a reply on its own path from the network to the runtime default', async () => {
    expect((await owner.call('post', REPLIES, 'lan').send({ text: WORDS })).status).toBe(201);
    expect(reply.mock.calls[0]!.at(-1)).toBe(true);
  });

  it('answers a reply by id from the network as an id nobody has, and posts nothing', async () => {
    const res = await owner
      .call('post', '/api/capabilities/extensions.reply_in_room/invoke', 'lan')
      .send({ id: APP, roomId: 'room-1', entryId: 'entry-1', reply: { text: WORDS } });
    expect(res.status).toBe(404);
    expect(reply).not.toHaveBeenCalled();
  });
});

describe('a caller who has not proven they own this DorkOS', () => {
  it('sends no forward with login off, an owner account and no session', async () => {
    configManager.set('auth', { enabled: false });
    const res = await owner.call('post', FORWARD).set('Cookie', '').send(COMMENT);
    // The bar's refusal, sent as a 401 so the app can offer to sign in.
    expect(res.status).toBe(401);
    expect(forwards.forward).not.toHaveBeenCalled();
  });

  it.each([
    ['held', { turnHeld: true }, 'runtime-default'],
    ['not told either way', {}, 'runtime-default'],
    ['proven', { turnHeld: false }, undefined],
  ])('runs a forward whose turn is %s at the bound it earned', async (_name, held, bound) => {
    const miniApp = {
      appName: 'Northwind Desk',
      author: { id: 'person' },
      viewer: () => ({}),
      clientId: 'web-test',
      ...held,
    };
    await extensionForwardCapabilities[0].invoke(
      { extensionCallDeps: calls } as never,
      { id: APP, comment: COMMENT },
      { miniApp } as never
    );
    const [sent] = forwards.forward.mock.calls[0] as unknown as [{ bound?: string }];
    expect(sent.bound).toBe(bound);
  });
});

describe('allowing an agent', () => {
  const ALLOW = `${FORWARD}/pending/kept-1/allow`;

  it('waits for the owner to confirm, then sends the kept comment', async () => {
    const held = await owner.call('post', ALLOW, 'own-tunnel').send({});
    expect(held.status).toBe(428);
    expect(JSON.stringify(held.body)).not.toContain(WORDS);
    expect(forwards.allow).not.toHaveBeenCalled();
    const confirmed = await owner.confirm(held.body.heldActionId, 'own-tunnel');
    expect(confirmed.body).toMatchObject({ ok: true, status: 201 });
    expect(forwards.allow).toHaveBeenCalledOnce();
  });

  it.each([
    ['gone', undefined],
    ['a different one', { ...COMMENT, text: 'Other words', agentId: AGENT.id }],
  ])('sends nothing when the kept comment is %s by the confirm', async (_name, now) => {
    const held = await owner.call('post', ALLOW, 'own-tunnel').send({});
    expect(held.status).toBe(428);
    forwards.pendingGrant.mockReturnValue(now);
    const confirmed = await owner.confirm(held.body.heldActionId, 'own-tunnel');
    expect(confirmed.body.ok).not.toBe(true);
    expect(forwards.allow).not.toHaveBeenCalled();
  });
});

describe('the agent list', () => {
  it('waits for the owner to confirm only when it grows', async () => {
    const held = await owner.call('put', AGENTS, 'own-tunnel').send({ agentIds: [AGENT.id] });
    expect(held.status).toBe(428);
    expect(forwardAgentsOf(APP)).toEqual([]);
    await owner.confirm(held.body.heldActionId, 'own-tunnel');
    expect(forwardAgentsOf(APP)).toEqual([AGENT.id]);

    const same = await owner.call('put', AGENTS, 'own-tunnel').send({ agentIds: [AGENT.id] });
    expect(same.status).toBe(200);
    const fewer = await owner.call('put', AGENTS, 'own-tunnel').send({ agentIds: [] });
    expect(fewer.status).toBe(200);
    expect(forwardAgentsOf(APP)).toEqual([]);
  });
});

it('records a sent and a refused forward, never the comment’s words or the item’s title', async () => {
  const rows = () =>
    owner
      .db()
      .select()
      .from(auditEvents)
      .all()
      .filter((row) => row.action === 'extension.person_forward');
  const before = rows().length;
  await owner.call('post', FORWARD).send(COMMENT);
  await owner.call('post', FORWARD).set('X-DorkOS-Agent', 'made-up-agent').send(COMMENT);
  await owner.call('post', FORWARD).send({ ...COMMENT, attachments: ['made-up'] });
  const added = rows().slice(before);
  expect(added.map((row) => row.outcome).sort()).toEqual(['ok', 'refused', 'refused']);
  const everyRow = JSON.stringify(owner.db().select().from(auditEvents).all());
  expect(everyRow).not.toContain(WORDS);
  expect(everyRow).not.toContain(TITLE);
});

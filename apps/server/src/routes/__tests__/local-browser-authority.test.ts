/** Browser controls must apply real caller facts before reaching the browser service. */
import type { RequestListener } from 'node:http';
import { createTestDb } from '@dorkos/test-utils/db';
import { AuditLog } from '../../services/record/audit/audit-log.js';
import { AccountIds } from '../../services/record/audit/account-ids.js';
import { initAuditTrail, resetAuditTrail } from '../../services/record/audit/audit-trail.js';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import request from '@dorkos/test-utils/supertest';
import { listeningServer } from '@dorkos/test-utils/listening-server';

vi.mock('../../services/core/auth/session-gate.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../services/core/auth/session-gate.js')>()),
  decideSessionGate: vi.fn(async () => ({ allowed: true })),
}));
// Login is on unless a test turns it off (DOR-4450: the one case only the route's own
// person check can refuse).
const login = vi.hoisted(() => ({ on: true }));
vi.mock('../../services/core/config-manager.js', () => ({
  configManager: {
    get: (key: string) => (key === 'auth' ? { enabled: login.on } : undefined),
    onChange: () => () => {},
  },
}));
vi.mock('../../services/core/auth/index.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../services/core/auth/index.js')>()),
  readOwnerAccount: () => ({ id: 'user_owner', name: 'Owner' }),
}));

import '../../__tests__/wire-computer-owner.js';
import { createLocalBrowserRoutes } from '../local-browser.js';
import type { LocalBrowserService } from '../../services/session/local-browser/service.js';
import { markIngress } from '../../services/core/remote/ingress-mark.js';
import { honoGroupListener } from '../../http/__tests__/hono-group-listener.js';

const spies = {
  forgetProfile: vi.fn(async () => undefined),
  deleteProfile: vi.fn(async () => undefined),
  capabilities: vi.fn(() => ({})),
  state: vi.fn(async () => ({})),
  open: vi.fn(async () => ({})),
  selectTab: vi.fn(async () => ({})),
  navigate: vi.fn(async () => ({})),
  takeOver: vi.fn(async () => ({})),
  stepHistory: vi.fn(async () => ({})),
  pause: vi.fn(async () => ({})),
  resume: vi.fn(async () => ({})),
  disconnect: vi.fn(async () => ({})),
  signIn: vi.fn(async () => ({})),
  finishSignIn: vi.fn(async () => ({})),
  handBack: vi.fn(async () => ({})),
  stop: vi.fn(async () => ({})),
};
function controlsFor(sessionId: string | null) {
  return {
    ...spies,
    state: vi.fn(async () => ({ sessionId })),
    takeOver: vi.fn(async () => ({ sessionId })),
    pause: vi.fn(async () => ({ sessionId })),
    finishSignIn: vi.fn(async () => undefined),
  };
}
const selectedControls = new Map<string | null, ReturnType<typeof controlsFor>>();
// Everything a person does that can move, close or open the browser goes through the handoff.
const service = {
  personState: vi.fn((id: string | null) => (selectedControls.get(id) ?? spies).state()),
  personSession: vi.fn((id: string | null) => ({ handover: selectedControls.get(id) ?? spies })),
  profileRemoval: {
    forget: spies.forgetProfile,
    delete: spies.deleteProfile,
  },
  capabilities: spies.capabilities,
  handover: {
    pause: spies.pause,
    state: spies.state,
    open: spies.open,
    selectTab: spies.selectTab,
    navigate: spies.navigate,
    takeOver: spies.takeOver,
    stepHistory: spies.stepHistory,
    disconnect: spies.disconnect,
    resume: spies.resume,
    signIn: spies.signIn,
    finishSignIn: spies.finishSignIn,
    handBack: spies.handBack,
    stop: spies.stop,
  },
};
let user = { userId: 'user_owner', credential: 'cookie' as 'cookie' | 'api-key' };
let managed = false;
let network = false;
const listener = honoGroupListener(
  {
    path: '/api/local-browser',
    routes: createLocalBrowserRoutes(service as unknown as LocalBrowserService, {
      profiles: {
        get: vi.fn(() => ({
          id: '11111111-1111-4111-8111-111111111111',
          label: 'Example',
          createdAt: 'now',
          agentIds: [],
        })),
        list: vi.fn(() => []),
        create: vi.fn(),
        ensure: vi.fn(),
        isBound: vi.fn(),
        bind: vi.fn(),
        unbind: vi.fn(),
        remove: vi.fn(),
      },
      agent: vi.fn(),
    }),
  },
  {
    before: async (c, next) => {
      c.set('user', user);
      await next();
    },
  }
);
const markedListener: RequestListener = (incoming, response) => {
  if (managed) markIngress(incoming, 'managed');
  else if (network) markIngress(incoming, 'lan');
  listener(incoming, response);
};
const server = listeningServer(markedListener);
const endpoints = [
  ['post', '/profiles/default/forget-sign-ins', undefined, 'forgetProfile'],
  [
    'post',
    '/profiles/11111111-1111-4111-8111-111111111111/forget-sign-ins',
    undefined,
    'forgetProfile',
  ],
  ['delete', '/profiles/11111111-1111-4111-8111-111111111111', undefined, 'deleteProfile'],
  ['get', '/capabilities', undefined, 'capabilities'],
  ['get', '/state', undefined, 'state'],
  ['get', '/handoff/state', undefined, 'state'],
  ['post', '/windows', { mode: 'new-window' }, 'open'],
  ['post', '/tabs/tab-1/select', undefined, 'selectTab'],
  ['post', '/navigate', { url: 'https://example.test/' }, 'navigate'],
  ['post', '/take-over', undefined, 'takeOver'],
  ['post', '/history', { direction: 'back' }, 'stepHistory'],
  ['post', '/pause', undefined, 'pause'],
  ['post', '/resume', undefined, 'resume'],
  ['post', '/disconnect', undefined, 'disconnect'],
  ['post', '/sign-in-window', { url: 'https://example.test/' }, 'signIn'],
  ['delete', '/sign-in-window', { handoffId: 'h1' }, 'finishSignIn'],
  ['post', '/handoff/hand-back', { handoffId: 'h1' }, 'handBack'],
  ['delete', '/handoff', { handoffId: 'h1' }, 'stop'],
] as const;

beforeEach(() => {
  vi.clearAllMocks();
  selectedControls.clear();
  user = { userId: 'user_owner', credential: 'cookie' };
  managed = false;
  network = false;
});

describe('person page selection', () => {
  it('reads the explicitly selected chat instead of the globally last opened browser', async () => {
    const a = controlsFor('chat-a');
    const b = controlsFor('chat-b');
    selectedControls.set('chat-a', a);
    selectedControls.set('chat-b', b);
    const response = await request(server)
      .get('/api/local-browser/state?sessionId=chat-a')
      .set('Host', 'localhost');
    expect(response.status).toBe(200);
    expect(response.body.sessionId).toBe('chat-a');
    expect(a.state).toHaveBeenCalledTimes(1);
    expect(b.state).not.toHaveBeenCalled();
    expect(spies.state).not.toHaveBeenCalled();
  });

  it('takes and pauses only the selected chat page', async () => {
    const a = controlsFor('chat-a');
    const b = controlsFor('chat-b');
    selectedControls.set('chat-a', a);
    selectedControls.set('chat-b', b);
    await request(server)
      .post('/api/local-browser/take-over?sessionId=chat-a')
      .set('Host', 'localhost')
      .expect(200);
    await request(server)
      .post('/api/local-browser/pause?sessionId=chat-b')
      .set('Host', 'localhost')
      .expect(200);
    expect(a.takeOver).toHaveBeenCalledTimes(1);
    expect(a.pause).not.toHaveBeenCalled();
    expect(b.pause).toHaveBeenCalledTimes(1);
    expect(b.takeOver).not.toHaveBeenCalled();
    expect(spies.takeOver).not.toHaveBeenCalled();
    expect(spies.pause).not.toHaveBeenCalled();
  });

  it('an omitted selector reads Your browser, never an agent chat', async () => {
    const person = controlsFor(null);
    selectedControls.set(null, person);
    const response = await request(server).get('/api/local-browser/state').set('Host', 'localhost');
    expect(response.status).toBe(200);
    expect(response.body.sessionId).toBeNull();
    expect(person.state).toHaveBeenCalledTimes(1);
    expect(spies.state).not.toHaveBeenCalled();
  });
});

describe.each(endpoints)('%s %s authority', (method, path, body, effect) => {
  it.each(['owner', 'managed', 'lan', 'non-owner', 'api-key', 'agent'] as const)(
    '%s caller',
    async (caller) => {
      managed = caller === 'managed';
      network = caller === 'lan';
      if (caller === 'non-owner') user.userId = 'user_guest';
      if (caller === 'api-key') user.credential = 'api-key';
      const call = request(server)
        [method]('/api/local-browser' + path)
        .set('Host', 'localhost');
      if (caller === 'agent') call.set('X-DorkOS-Agent', '');
      if (body) call.send(body);
      const response = await call;
      if (caller === 'owner') {
        // Done signing in answers at once; the card follows the save on the state stream.
        expect(response.status).toBe(effect === 'finishSignIn' ? 202 : 200);
        expect(spies[effect]).toHaveBeenCalledOnce();
      } else {
        expect(response.status).toBe(403);
        expect(response.headers['content-type']).toContain('application/problem+json');
        expect(response.body.code).toBe(
          caller === 'managed' || caller === 'lan' ? 'operator_only' : 'owner_only'
        );
        for (const spy of Object.values(spies)) expect(spy).not.toHaveBeenCalled();
      }
    }
  );
});

describe.each([
  ['post', '/profiles/default/forget-sign-ins', undefined],
  ['post', '/profiles/11111111-1111-4111-8111-111111111111/forget-sign-ins', undefined],
  ['post', '/windows', { mode: 'new-window' }],
  ['post', '/tabs/tab-1/select', undefined],
  ['post', '/navigate', { url: 'https://example.test/' }],
  ['post', '/take-over', undefined],
  ['post', '/history', { direction: 'forward' }],
  ['post', '/resume', undefined],
  ['post', '/disconnect', undefined],
  ['post', '/sign-in-window', { url: 'https://example.test/' }],
  ['delete', '/sign-in-window', { handoffId: 'h1' }],
  ['post', '/handoff/hand-back', { handoffId: 'h1' }],
  ['delete', '/handoff', { handoffId: 'h1' }],
] as const)('%s %s takes a person', (method, path, body) => {
  it('refuses an approval token, even from the owner', async () => {
    const call = request(server)
      [method]('/api/local-browser' + path)
      .set('Host', 'localhost')
      .set('X-DorkOS-Approval', 'anything');
    if (body) call.send(body);
    const response = await call;
    expect(response.status).toBe(403);
    for (const spy of Object.values(spies)) expect(spy).not.toHaveBeenCalled();
  });
});

it('refuses an approval token for profile deletion', async () => {
  const response = await request(server)
    .delete('/api/local-browser/profiles/11111111-1111-4111-8111-111111111111')
    .set('Host', 'localhost')
    .set('X-DorkOS-Approval', 'anything');
  expect(response.status).toBe(403);
  expect(spies.deleteProfile).not.toHaveBeenCalled();
});

it('refuses a one-site option instead of silently forgetting every site', async () => {
  const response = await request(server)
    .post('/api/local-browser/profiles/default/forget-sign-ins')
    .set('Host', 'localhost')
    .send({ site: 'example.test' });
  expect(response.status).toBe(400);
  expect(spies.forgetProfile).not.toHaveBeenCalled();
});

it('refuses a force-delete option before removing a profile', async () => {
  const response = await request(server)
    .delete('/api/local-browser/profiles/11111111-1111-4111-8111-111111111111')
    .set('Host', 'localhost')
    .send({ force: true });
  expect(response.status).toBe(400);
  expect(spies.deleteProfile).not.toHaveBeenCalled();
});

it.each([{ direction: 'sideways' }, { direction: 'back', steps: -5 }, {}])(
  'refuses a history step it does not know: %j',
  async (body) => {
    const response = await request(server)
      .post('/api/local-browser/history')
      .set('Host', 'localhost')
      .send(body);
    expect(response.status).toBe(400);
    expect(spies.stepHistory).not.toHaveBeenCalled();
  }
);

it.each(['forget', 'delete'] as const)(
  'records a person-only profile %s in Activity',
  async (operation) => {
    const db = createTestDb();
    const log = new AuditLog(db);
    initAuditTrail({
      log,
      accounts: new AccountIds({ db, installId: 'test', readOwnerAccount: () => null }),
    });
    try {
      const base = '/api/local-browser/profiles/11111111-1111-4111-8111-111111111111';
      const response =
        operation === 'forget'
          ? await request(server)
              .post(base + '/forget-sign-ins')
              .set('Host', 'localhost')
          : await request(server).delete(base).set('Host', 'localhost');
      expect(response.status).toBe(200);
      const action =
        operation === 'forget' ? 'local_browser.sign_ins.forget' : 'local_browser.profile.delete';
      expect(log.query({ action, limit: 10 }, { kind: 'owner' }).events).toMatchObject([
        {
          outcome: 'ok',
          source: { surface: 'app' },
          target: { type: 'browser-profile', id: '11111111-1111-4111-8111-111111111111' },
        },
      ]);
    } finally {
      resetAuditTrail();
    }
  }
);

// Taking the browser from another chat is the person's open, aimed at their chat
// (DOR-4265). An agent may never take it, for itself or for any other chat.
it('refuses an agent that tries to take the browser for a chat', async () => {
  const response = await request(server)
    .post('/api/local-browser/windows')
    .set('Host', 'localhost')
    .set('X-DorkOS-Agent', '')
    .send({ mode: 'new-window', sessionId: 'chat-agent-wants' });
  expect(response.status).toBe(403);
  expect(response.body.code).toBe('owner_only');
  for (const spy of Object.values(spies)) expect(spy).not.toHaveBeenCalled();
});

// DOR-3207: `/pause` skips the person check on purpose, because a stop should be
// easy to press. That is safe only while it stays a stop: it may never end or
// answer a handoff, move the page or tab, open or close anything, or lift a pause.
it('POST /pause is stop-only: it reaches the stop and nothing else', async () => {
  const response = await request(server).post('/api/local-browser/pause').set('Host', 'localhost');
  expect(response.status).toBe(200);
  expect(spies.pause).toHaveBeenCalledOnce();
  for (const [name, spy] of Object.entries(spies))
    if (name !== 'pause') expect(spy, name).not.toHaveBeenCalled();
});

it('POST /pause ignores a body that names a handoff, a page or a tab', async () => {
  const response = await request(server)
    .post('/api/local-browser/pause')
    .set('Host', 'localhost')
    .send({ handoffId: 'h1', url: 'https://example.test/', tabId: 'tab-1', resume: true });
  expect(response.status).toBe(200);
  expect(spies.pause).toHaveBeenCalledWith();
  for (const [name, spy] of Object.entries(spies))
    if (name !== 'pause') expect(spy, name).not.toHaveBeenCalled();
});

// DOR-4450: the address bar asks for the one http:// fallback; the server decides if it runs.
it('POST /navigate passes the http fallback ask through, and nothing else', async () => {
  const asked = await request(server)
    .post('/api/local-browser/navigate')
    .set('Host', 'localhost')
    .send({ url: 'https://shop.example/', httpFallback: true });
  expect(asked.status).toBe(200);
  expect(spies.navigate).toHaveBeenLastCalledWith('https://shop.example/', { httpFallback: true });
  const plain = await request(server)
    .post('/api/local-browser/navigate')
    .set('Host', 'localhost')
    .send({ url: 'https://shop.example/' });
  expect(plain.status).toBe(200);
  expect(spies.navigate).toHaveBeenLastCalledWith('https://shop.example/', { httpFallback: false });
  const stray = await request(server)
    .post('/api/local-browser/navigate')
    .set('Host', 'localhost')
    .send({ url: 'https://shop.example/', httpFallback: 'http://elsewhere.example/' });
  expect(stray.status).toBe(400);
  expect(spies.navigate).toHaveBeenCalledTimes(2);
});

// The owner check answers an agent or an API key first, so the route's own person
// check is proved by the one caller only it refuses: with login off, a program
// credential and no signed-in person. Each code names the gate that answered.
it.each([
  ['an agent', 'owner_only'],
  ['an API key', 'owner_only'],
  ['a program credential with login off', 'person_only'],
] as const)('POST /navigate refuses the http fallback ask from %s', async (caller, code) => {
  if (caller === 'an API key') user.credential = 'api-key';
  const call = request(server)
    .post('/api/local-browser/navigate')
    .set('Host', 'localhost')
    .send({ url: 'https://shop.example/', httpFallback: true });
  if (caller === 'an agent') call.set('X-DorkOS-Agent', '');
  if (caller === 'a program credential with login off') {
    login.on = false;
    user = undefined as unknown as typeof user;
    call.set('Authorization', 'Bearer made-up');
  }
  try {
    const response = await call;
    expect(response.status).toBe(403);
    expect(response.body.code).toBe(code);
    expect(spies.navigate).not.toHaveBeenCalled();
  } finally {
    login.on = true;
  }
});

// Grants never accept an agent header, approval token or API-key caller, even with login off.
const PERSON_ONLY_GRANTS = ['/profiles/11111111-1111-4111-8111-111111111111/agents'] as const;
it.each(PERSON_ONLY_GRANTS)(
  'keeps %s person-only without raising a confirmation card',
  async (path) => {
    login.on = false;
    try {
      for (const headers of [{ 'X-DorkOS-Agent': '' }, { 'X-DorkOS-Approval': 'example' }]) {
        const response = await request(server)
          .post('/api/local-browser' + path)
          .set('Host', 'localhost')
          .set(headers)
          .send({ agentId: 'atlas' });
        expect(response.status).toBe(403);
        expect(response.body).not.toHaveProperty('heldActionId');
      }
    } finally {
      login.on = true;
    }
  }
);
it('keeps unsharing person-only for agent, approval-token and API-key callers', async () => {
  login.on = false;
  try {
    for (const headers of [{ 'X-DorkOS-Agent': '' }, { 'X-DorkOS-Approval': 'example' }]) {
      const response = await request(server)
        .delete('/api/local-browser/profiles/default/agents/atlas?sessionId=chat-atlas')
        .set('Host', 'localhost')
        .set(headers);
      expect(response.status).toBe(403);
      expect(response.body).not.toHaveProperty('heldActionId');
    }
    user.credential = 'api-key';
    const response = await request(server)
      .delete('/api/local-browser/profiles/default/agents/atlas?sessionId=chat-atlas')
      .set('Host', 'localhost');
    expect(response.status).toBe(403);
    expect(response.body).not.toHaveProperty('heldActionId');
  } finally {
    login.on = true;
  }
});
// DOR-4731: Done signing in quits only the sign-in window DorkOS opened. It names the
// handoff it answers and nothing else: never a window, a process or a page.
describe('DELETE /sign-in-window', () => {
  it('passes the handoff it answers, and nothing else', async () => {
    const response = await request(server)
      .delete('/api/local-browser/sign-in-window')
      .set('Host', 'localhost')
      .send({ handoffId: 'h1' });
    expect(response.status).toBe(202);
    expect(spies.finishSignIn).toHaveBeenCalledWith('h1');
  });

  it('takes no handoff for a window a stopped task left open', async () => {
    const response = await request(server)
      .delete('/api/local-browser/sign-in-window')
      .set('Host', 'localhost')
      .send({});
    expect(response.status).toBe(202);
    expect(spies.finishSignIn).toHaveBeenCalledWith(undefined);
  });

  it('finishes only the selected chat or Your browser, and handoffs keep their own identity', async () => {
    const a = controlsFor('chat-a');
    const b = controlsFor('chat-b');
    const person = controlsFor(null);
    selectedControls.set('chat-a', a);
    selectedControls.set('chat-b', b);
    selectedControls.set(null, person);
    for (const suffix of ['?sessionId=chat-a', '']) {
      const response = await request(server)
        .delete(`/api/local-browser/sign-in-window${suffix}`)
        .set('Host', 'localhost')
        .send({});
      expect(response.status).toBe(202);
    }
    expect(a.finishSignIn).toHaveBeenCalledExactlyOnceWith(undefined);
    expect(person.finishSignIn).toHaveBeenCalledExactlyOnceWith(undefined);
    expect(b.finishSignIn).not.toHaveBeenCalled();
    const response = await request(server)
      .delete('/api/local-browser/sign-in-window?sessionId=chat-b')
      .set('Host', 'localhost')
      .send({ handoffId: 'h1' });
    expect(response.status).toBe(202);
    expect(spies.finishSignIn).toHaveBeenCalledExactlyOnceWith('h1');
    expect(b.finishSignIn).not.toHaveBeenCalled();
  });

  it('refuses an agent, even naming no handoff', async () => {
    const response = await request(server)
      .delete('/api/local-browser/sign-in-window')
      .set('Host', 'localhost')
      .set('X-DorkOS-Agent', '')
      .send({});
    expect(response.status).toBe(403);
    expect(spies.finishSignIn).not.toHaveBeenCalled();
  });

  it.each([{ handoffId: 'h1', pid: 4242 }, { url: 'https://example.test/' }, { handoffId: 7 }])(
    'refuses anything else in the body: %j',
    async (body) => {
      const response = await request(server)
        .delete('/api/local-browser/sign-in-window')
        .set('Host', 'localhost')
        .send(body);
      expect(response.status).toBe(400);
      expect(spies.finishSignIn).not.toHaveBeenCalled();
    }
  );
});

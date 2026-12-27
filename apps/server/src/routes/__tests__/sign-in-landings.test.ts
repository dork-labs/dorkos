/**
 * What the app's sign-in landing page reads: a record, and Try again.
 *
 * @vitest-environment node
 */
import { describe, it, expect, vi } from 'vitest';
import request from '@dorkos/test-utils/supertest';
import { swappableServer } from '@dorkos/test-utils/listening-server';
import { noopLogger } from '@dorkos/shared/logger';
import { capabilityGroup } from '../../http/__tests__/capability-group.js';
import { honoGroupListener } from '../../http/__tests__/hono-group-listener.js';
import { composeRegistry } from '../../services/core/capabilities/index.js';
import { createSignInLandingDomain } from '../../services/core/sign-in-landing/sign-in-landing-capabilities.js';
import { SignInLandingStore } from '../../services/core/sign-in-landing/sign-in-landings.js';
import { markIngress } from '../../services/core/remote/ingress-mark.js';
import { createCapabilitiesInvokeRoutes } from '../capabilities-invoke.js';
import { honoPath, mountedCapabilities } from '../capability-http.js';
import { SKIPPABLE_MIDDLEWARE } from '../capability-mount-skips.js';
import { createSignInLandingRoutes } from '../sign-in-landings.js';

// The `/api` chain reads config (login, the host allowlist); nothing is set.
vi.mock('../../services/core/config-manager.js', () => ({
  configManager: { get: vi.fn().mockReturnValue(null), set: vi.fn() },
}));

/** A browser session the session gate can verify, as in `mcp-oauth.test.ts`. */
const PERSON_SESSION = 'dorkos-test-session=person';

// Stood in at the gate's verifier step only: a request carrying the test
// session is the owner's browser session; everything else is the real gate.
vi.mock('../../services/core/auth/session-gate.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../services/core/auth/session-gate.js')>();
  return {
    ...actual,
    decideSessionGate: async (...args: Parameters<typeof actual.decideSessionGate>) => {
      const [, , facts, access] = args;
      const cookie = facts.headers.cookie ?? '';
      if (access !== 'refused' && cookie.includes(PERSON_SESSION)) {
        return { allowed: true, user: { userId: 'user_owner', credential: 'cookie' } };
      }
      return actual.decideSessionGate(...args);
    },
  };
});

const fixtureTarget = swappableServer();

/** Both doors, the page's own paths and `/invoke` by id, then the group's own check. */
function doors(store: SignInLandingStore) {
  const domain = createSignInLandingDomain(store);
  const registry = composeRegistry([domain], { logger: noopLogger });
  return honoGroupListener([
    capabilityGroup(domain),
    { path: '/api/capabilities', routes: createCapabilitiesInvokeRoutes(registry) },
    { path: '/api/sign-in-landings', routes: createSignInLandingRoutes() },
  ]);
}

function serve(store: SignInLandingStore) {
  return fixtureTarget.mount(doors(store));
}

describe('/api/sign-in-landings', () => {
  it('answers a record as the server wrote it, uncached', async () => {
    const store = new SignInLandingStore();
    const id = store.record({ service: 'mcp', serviceName: 'Linear', connected: true });
    const res = await request(serve(store)).get(`/api/sign-in-landings/${id}`);
    expect(res.status).toBe(200);
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.body).toMatchObject({ id, serviceName: 'Linear', status: 'connected' });
  });

  it('answers 404 for a record it does not hold', async () => {
    const res = await request(serve(new SignInLandingStore())).get('/api/sign-in-landings/nope');
    expect(res.status).toBe(404);
    expect(res.body).toMatchObject({ code: 'expired', detail: 'This sign-in page expired.' });
  });

  it('restarts a failed sign-in through its retry', async () => {
    const store = new SignInLandingStore();
    const retry = vi.fn(async () => ({
      kind: 'authorize' as const,
      authorizeUrl: 'https://auth.test/again',
    }));
    const id = store.record({ service: 'mcp', serviceName: 'Linear', connected: false, retry });
    const res = await request(serve(store)).post(`/api/sign-in-landings/${id}/retries`).send({});
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ kind: 'authorize', authorizeUrl: 'https://auth.test/again' });
    expect(retry).toHaveBeenCalledOnce();
  });

  it('refuses Try again on a sign-in that cannot start again', async () => {
    const store = new SignInLandingStore();
    const id = store.record({ service: 'mcp', serviceName: 'Linear', connected: false });
    const res = await request(serve(store)).post(`/api/sign-in-landings/${id}/retries`).send({});
    expect(res.status).toBe(409);
    expect(res.body.code).toBe('signin_no_retry');
  });

  it('answers a failed restart with a fixed sentence, never the cause', async () => {
    const store = new SignInLandingStore();
    const id = store.record({
      service: 'mcp',
      serviceName: 'Linear',
      connected: false,
      retry: async () => {
        throw new Error('<b>raw upstream detail</b>');
      },
    });
    const res = await request(serve(store)).post(`/api/sign-in-landings/${id}/retries`).send({});
    expect(res.status).toBe(502);
    expect(res.headers['content-type']).toContain('application/problem+json');
    expect(res.body).toMatchObject({
      code: 'upstream_unavailable',
      detail: 'Couldn’t start the sign-in again.',
    });
    expect(JSON.stringify(res.body)).not.toContain('raw upstream detail');
  });

  it('answers the same by id: the record, Try again, and a record that is gone', async () => {
    const store = new SignInLandingStore();
    const retry = vi.fn(async () => ({ kind: 'connected' as const }));
    const id = store.record({ service: 'mcp', serviceName: 'Linear', connected: false, retry });
    const server = serve(store);
    const invoke = (capability: string, input: object) =>
      request(server).post(`/api/capabilities/${capability}/invoke`).send(input);
    expect((await invoke('sign-in-landings.get', { id })).body).toMatchObject({ id });
    expect((await invoke('sign-in-landings.retry', { id })).body).toEqual({
      kind: 'connected',
    });
    const none = await invoke('sign-in-landings.get', { id: 'nope' });
    expect(none.status).toBe(404);
    expect(none.body).toMatchObject({ code: 'expired', detail: 'This sign-in page expired.' });
  });

  it('refuses managed remote access even with a session, on the routes themselves', async () => {
    // Every chain step passes (a loopback peer, a local Host, a person session);
    // the request is only marked as having come through the managed ingress, so
    // the 403 can come from nowhere but the routes' own this-computer check.
    const store = new SignInLandingStore();
    const retry = vi.fn(async () => ({ kind: 'connected' as const }));
    const id = store.record({ service: 'mcp', serviceName: 'Linear', connected: false, retry });
    const listener = doors(store);
    const server = fixtureTarget.mount((req, res) => {
      markIngress(req, 'managed');
      listener(req, res);
    });
    const read = await request(server)
      .get(`/api/sign-in-landings/${id}`)
      .set('Cookie', PERSON_SESSION);
    const again = await request(server)
      .post(`/api/sign-in-landings/${id}/retries`)
      .set('Cookie', PERSON_SESSION)
      .send({});
    const byId = await request(server)
      .post('/api/capabilities/sign-in-landings.retry/invoke')
      .set('Cookie', PERSON_SESSION)
      .send({ id });
    // A path the group does not serve is refused too, not named as missing.
    const unserved = await request(server)
      .post(`/api/sign-in-landings/${id}/retry`)
      .set('Cookie', PERSON_SESSION)
      .send({});
    for (const refused of [read, again, byId, unserved]) {
      expect(refused.status).toBe(403);
      expect(refused.body).toMatchObject({
        code: 'operator_only',
        detail: 'Open this on the computer DorkOS runs on.',
      });
    }
    expect(retry).not.toHaveBeenCalled();
  });

  it('has each door that skips the group’s check run the same one as its bar', () => {
    const skips = Object.keys(SKIPPABLE_MIDDLEWARE)
      .map((key) => key.split(' skips ALL ') as [string, string])
      .filter(([, pattern]) => pattern.startsWith('/api/sign-in-landings'))
      .map(([door]) => door);
    const barred = mountedCapabilities()
      .map((capability) => capability.surfaces.http!)
      .filter((http) => http.path.startsWith('/api/sign-in-landings/'))
      .map((http) => [
        `${http.method.toUpperCase()} ${honoPath(http.path)}`,
        http.callerBar,
        http.placeSentence,
      ]);
    expect(barred).toEqual(
      skips.map((door) => [door, 'place', 'Open this on the computer DorkOS runs on.'])
    );
    expect(skips).toHaveLength(2);
  });
});

/**
 * `http.spanningParams`: a named path segment may hold slashes, two such paths that could match
 * one request are refused at build, and any other segment stops at the next slash as before.
 */
import { describe, expect, it } from 'vitest';
import { Hono } from 'hono';
import {
  assertNoCapabilityRouteCollisions,
  createCapabilityHttpRoutes,
} from '../capability-http.js';
import { mountPieceHarness, probe } from './mount-piece-harness.js';

const serve = mountPieceHarness();
const echo = (name: string) => (input: unknown) => ({ name, input });
const one = probe(
  'probe.one',
  { method: 'get', path: '/api/probe-items/{subject}', spanningParams: ['subject'] },
  echo('one')
);
const inbox = probe(
  'probe.inbox',
  { method: 'post', path: '/api/probe-items/{subject}/inbox', spanningParams: ['subject'] },
  echo('inbox')
);
const short = probe('probe.short', { method: 'get', path: '/api/probe-short/{id}' }, echo('short'));

describe('http.spanningParams', () => {
  it('fills the field with the whole rest of the path, decoded', async () => {
    const { call } = serve([one, inbox]);
    const res = await call('get', '/api/probe-items/relay.agent/a%2Fb/c%20d');
    expect(res.body).toEqual({ name: 'one', input: { subject: 'relay.agent/a/b/c d' } });
  });

  it('stops at a fixed word that follows it', async () => {
    const res = await serve([one, inbox]).call('post', '/api/probe-items/a/b/inbox');
    expect(res.body).toEqual({ name: 'inbox', input: { subject: 'a/b' } });
  });

  it('leaves a more specific path of the same method to its own capability', async () => {
    const at = (name: string, path: string) =>
      probe(`probe.${name}`, { method: 'get', path: `/api/probe-items/${path}` }, echo(name));
    const { call } = serve([one, at('fixed', 'fixed'), at('deep', '{id}/deep')]);
    const named = async (path: string) =>
      (await call('get', `/api/probe-items/${path}`)).body.name as string;
    expect(await named('fixed')).toBe('fixed');
    expect(await named('a/deep')).toBe('deep');
    expect(await named('a/b/deep')).toBe('one');
    expect(await named('fixed/more')).toBe('one');
  });

  it('refuses two of one method that could match one request, since the router cannot tell them apart', () => {
    const readsInbox = probe('probe.reads', { ...inbox.surfaces.http!, method: 'get' });
    expect(() => serve([one, readsInbox])).toThrow(/both let a segment hold slashes/);
    const app = new Hono();
    app.route(
      '/',
      createCapabilityHttpRoutes({ registry: () => undefined, capabilities: [readsInbox] }) as never
    );
    app.get('/api/probe-items/:subject{.+}', (c) => c.text('hand'));
    expect(() => assertNoCapabilityRouteCollisions(app, [readsInbox])).toThrow(
      /both let a segment hold slashes/
    );
  });

  it('still stops an undeclared segment at the next slash', async () => {
    const { call } = serve([short]);
    expect((await call('get', '/api/probe-short/a')).body.input).toEqual({ id: 'a' });
    expect((await call('get', '/api/probe-short/a/b')).status).toBe(404);
  });

  it('refuses an app whose hand route it would take, however deep', () => {
    const app = new Hono();
    app.route(
      '/',
      createCapabilityHttpRoutes({ registry: () => undefined, capabilities: [one] }) as never
    );
    app.get('/api/probe-items/:subject/deep/hand', (c) => c.text('hand'));
    expect(() => assertNoCapabilityRouteCollisions(app, [one])).toThrow(/shadows GET/);
  });

  it('refuses to build a mount for a segment the path does not have', () => {
    const http = {
      method: 'get',
      path: '/api/probe-bad/{id}',
      spanningParams: ['subject'],
    } as const;
    expect(() => serve([probe('probe.bad', http)])).toThrow(/has that segment/);
  });
});

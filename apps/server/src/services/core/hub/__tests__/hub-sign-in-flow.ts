/**
 * Drive "Continue with DorkOS" on a hub as a browser would, through real
 * Better Auth and the fake public issuer, for the hub's integration tests.
 */
import { withRegistrationCaller } from '../../auth/registration-policy.js';
import type { Auth } from '../../auth/index.js';

/** One request to Better Auth on the hub, as the front door hands it on. */
export function callHubAuth(
  auth: Auth,
  address: string,
  route: string,
  init: { method?: string; cookie?: string; body?: unknown; userAgent?: string } = {}
): Promise<Response> {
  return auth.handler(
    new Request(`${address}/api/auth/${route}`, {
      method: init.method ?? 'GET',
      redirect: 'manual',
      headers: {
        origin: address,
        ...(init.cookie ? { cookie: init.cookie } : {}),
        ...(init.userAgent ? { 'user-agent': init.userAgent } : {}),
        ...(init.body ? { 'content-type': 'application/json' } : {}),
      },
      ...(init.body ? { body: JSON.stringify(init.body) } : {}),
    })
  );
}

/** The cookies a browser keeps from a response: the last one set under each name wins. */
export function cookiesOf(response: Response): string {
  const kept = new Map<string, string>();
  for (const value of response.headers.getSetCookie()) {
    const pair = value.split(';')[0]!;
    const name = pair.slice(0, pair.indexOf('='));
    if (pair.endsWith('=')) kept.delete(name);
    else kept.set(name, pair);
  }
  return [...kept.values()].join('; ');
}

/**
 * Drive a whole sign-in as a browser would; returns the callback's answer and
 * the cookies it left.
 */
export async function hubSignIn(
  auth: Auth,
  address: string,
  opts: { extraCookie?: string; userAgent?: string } = {}
): Promise<{ start: Response; back?: Response; cookie: string }> {
  const start = await callHubAuth(auth, address, 'sign-in/social', {
    method: 'POST',
    userAgent: opts.userAgent,
    body: { provider: 'dorkos', callbackURL: '/', errorCallbackURL: '/signed-out' },
  });
  if (start.status !== 200) return { start, cookie: '' };
  const { url } = (await start.json()) as { url: string };
  const authorize = await fetch(url, { redirect: 'manual' });
  const location = new URL(authorize.headers.get('location')!);
  const sent = [cookiesOf(start), opts.extraCookie ?? ''].filter(Boolean).join('; ');
  // Inside the request's class, as `http/better-auth.ts` runs the handler.
  const back = await withRegistrationCaller({ kind: 'hub', route: 'hub' }, () =>
    auth.handler(
      new Request(location.href, {
        redirect: 'manual',
        headers: { cookie: sent, ...(opts.userAgent ? { 'user-agent': opts.userAgent } : {}) },
      })
    )
  );
  return { start, back, cookie: cookiesOf(back) };
}

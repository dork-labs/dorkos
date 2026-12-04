/**
 * @vitest-environment node
 *
 * A stored sign-in route is `lan` for your network (DOR-5598). Any value this
 * version does not know, the one before it included, works nowhere: it never
 * reads as another route, the devices list leaves it out, and the log says so
 * once, with nothing about who.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SignedInDeviceRouteSchema } from '@dorkos/shared/signed-in-devices';
import { ServerConfigSchema } from '@dorkos/shared/schemas';

import { classifyRequest } from '../../../../../lib/request-classifier.js';
import { logger } from '../../../../../lib/logger.js';
import type { ServerRole } from '../../../../../lib/server-role.js';
import type { Auth } from '../../index.js';
import { resetUnknownRouteNoteForTests, SESSION_ROUTES, sessionWorksOn } from '../session-route.js';
import { listSignedInDevices } from '../signed-in-devices.js';

const NOW = Date.now();
const inUse = { createdAt: new Date(NOW - 1000), lastActiveAt: new Date(NOW - 1000) };
const UNKNOWN = ['wifi', 'WIFI', 'lan ', '', 'somewhere'];

beforeEach(() => resetUnknownRouteNoteForTests());
afterEach(() => vi.restoreAllMocks());

describe('a stored route', () => {
  it('works on every route or none: one this version does not know works nowhere, told once', () => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    for (const route of UNKNOWN) {
      for (const on of [...SESSION_ROUTES, null]) {
        expect(sessionWorksOn({ route, ...inUse }, on, NOW), `${route} on ${on}`).toBe(false);
      }
    }
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0]).toEqual([expect.stringContaining('works nowhere')]);
    expect(String(warn.mock.calls[0])).not.toMatch(/wifi|somewhere/i);
    expect(sessionWorksOn({ route: 'lan', ...inUse }, 'lan', NOW)).toBe(true);
  });

  it('keeps lan and network two routes', () => {
    expect(sessionWorksOn({ route: 'lan', ...inUse }, 'network', NOW)).toBe(false);
    expect(sessionWorksOn({ route: 'network', ...inUse }, 'lan', NOW)).toBe(false);
  });

  it('leaves a sign-in on a route this version does not know out of the devices list', async () => {
    vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    const later = new Date(NOW + 60_000);
    const row = (id: string, route: string | null) => ({
      id,
      token: `tok-${id}`,
      userId: 'u',
      route,
      expiresAt: later,
      createdAt: new Date(NOW - 1000),
      updatedAt: new Date(NOW - 1000),
      lastActiveAt: new Date(NOW - 1000),
    });
    const rows = [row('old', 'wifi'), row('phone', 'lan'), row('desk', null)];
    const auth = {
      $context: Promise.resolve({ internalAdapter: { listSessions: async () => rows } }),
    } as unknown as Auth;
    const listed = await listSignedInDevices(auth, 'u', undefined);
    expect(listed.map((device) => device.route).sort()).toEqual(['lan', 'local']);
  });
});

describe('the route across versions', () => {
  it('is refused by the shared readers when it is the one before', () => {
    expect(SignedInDeviceRouteSchema.safeParse('wifi').success).toBe(false);
    expect(SignedInDeviceRouteSchema.safeParse('lan').success).toBe(true);
    expect(ServerConfigSchema.shape.callerRoute.safeParse('wifi').success).toBe(false);
    expect(ServerConfigSchema.shape.callerRoute.safeParse('lan').success).toBe(true);
  });

  it('is never what a hub or an agent computer says about a request', () => {
    for (const role of ['hub', 'agent-computer'] satisfies ServerRole[]) {
      for (const ingress of ['direct', 'lan', 'relay', 'managed'] as const) {
        const { route } = classifyRequest({ headers: {}, peerAddress: '10.0.0.9', ingress }, role);
        expect(route, `${role} ${ingress}`).toBe(role === 'hub' ? 'hub' : 'network');
      }
    }
  });
});

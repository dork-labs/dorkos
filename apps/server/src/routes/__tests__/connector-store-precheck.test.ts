/**
 * Every capability that skips a connector group's migration gate (`migrationHealthGate`,
 * `routes/connector-owner-boundary.ts`) answers that gate's `503` itself, first, on its REST path
 * and on `/invoke`: it declares `http.precheck: 'connector-store'` (DOR-4978).
 *
 * @vitest-environment node
 */
import { describe, expect, it } from 'vitest';

import { honoPath, mountedCapabilities } from '../capability-http.js';
import { SKIPPABLE_MIDDLEWARE } from '../capability-mount-skips.js';

/** The capability's route as a skip entry names it: `METHOD /hono/path`. */
const doorOf = (method: string, path: string) => `${method.toUpperCase()} ${honoPath(path)}`;

const byDoor = new Map(
  mountedCapabilities().map((capability) => {
    const http = capability.surfaces.http!;
    return [doorOf(http.method, http.path), capability] as const;
  })
);

/** Each skip of a connector group's middleware, by the door that skips it. */
const connectorSkips = Object.keys(SKIPPABLE_MIDDLEWARE)
  .map((key) => key.split(' skips ALL ') as [string, string])
  .filter(([, pattern]) => pattern.startsWith('/api/connectors'));

describe('the connector store precheck', () => {
  it('has doors that skip the connector gate', () => {
    expect(connectorSkips.length).toBeGreaterThan(0);
  });

  it.each(connectorSkips)('%s declares it, as the gate it skips', (door) => {
    const capability = byDoor.get(door);
    expect(capability, `${door} is not a mounted capability`).toBeDefined();
    expect(capability!.surfaces.http!.precheck).toBe('connector-store');
  });
});

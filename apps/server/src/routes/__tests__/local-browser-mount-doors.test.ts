/**
 * Every door that passes by the Agent browser group's own middleware
 * (`LOCAL_BROWSER_MOUNT_DOORS`) is a mounted capability behind the `local-browser` bar, which
 * runs the same check first (DOR-4978).
 *
 * @vitest-environment node
 */
import { describe, expect, it } from 'vitest';

import { honoPath, mountedCapabilities } from '../capability-http.js';
import { LOCAL_BROWSER_MOUNT_DOORS } from '../local-browser-mount-doors.js';

const byDoor = new Map<string, ReturnType<typeof mountedCapabilities>[number]>(
  mountedCapabilities().map((capability) => {
    const http = capability.surfaces.http!;
    return [`${http.method.toUpperCase()} ${honoPath(http.path)}`, capability] as const;
  })
);

describe('the Agent browser doors that skip the hand group’s check', () => {
  it('has doors', () => {
    expect(LOCAL_BROWSER_MOUNT_DOORS.length).toBeGreaterThan(0);
  });

  it.each(LOCAL_BROWSER_MOUNT_DOORS)('%s declares the bar that replaces it', (door) => {
    const capability = byDoor.get(door);
    expect(capability, `${door} is not a mounted capability`).toBeDefined();
    expect(capability!.surfaces.http!.callerBar).toBe('local-browser');
  });
});

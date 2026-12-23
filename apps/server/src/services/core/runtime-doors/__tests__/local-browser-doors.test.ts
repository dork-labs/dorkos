/**
 * The Agent browser's human controls on the mount (DOR-4978): what each answers once the
 * `local-browser` bar let the caller through, run with the mount's own pass over a real profile
 * store. Who the bar refuses is pinned in `routes/__tests__/local-browser-bar.test.ts`.
 */
import { randomBytes } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { createTestDb } from '@dorkos/test-utils/db';
import { noopLogger } from '@dorkos/shared/logger';

import { composeRegistry } from '../../capabilities/index.js';
import type { CapabilityDeps } from '../../capabilities/capability-definition.js';
import { localBrowserPassed } from '../../capabilities/context/owner-authority.js';
import { createLocalBrowserProfileStore } from '../../../session/local-browser/profile-store.js';
import { profileLeaseFixture } from '../../../session/local-browser/__tests__/agent-profile-fixture.js';
import { localBrowserDoorDomain } from '../local-browser-doors.js';

/** What the doors read from the composition root. */
type LocalBrowserDoorDeps = NonNullable<CapabilityDeps['localBrowserDoorDeps']>;

/** The mount's pass, as the bar mints it for the app. */
const PASS = { personBar: localBrowserPassed('person') };

/** A registry over these doors and the given profiles. */
function doors(
  profiles: LocalBrowserDoorDeps['profiles'],
  modes: LocalBrowserDoorDeps['modes'] = () => {
    throw new Error('no modes here');
  }
) {
  return composeRegistry([localBrowserDoorDomain], {
    logger: noopLogger,
    localBrowserDoorDeps: { modes, profiles },
  });
}

/** A real profile store over a fresh database. */
function store() {
  const key = randomBytes(32);
  return createLocalBrowserProfileStore(createTestDb(), () => key);
}

describe('local-browser.list_profiles', () => {
  it('lists the profiles a page at a time, oldest first as the store keeps them', async () => {
    const profiles = store();
    vi.useFakeTimers({ toFake: ['Date'] });
    for (const minute of [1, 2, 3]) {
      vi.setSystemTime(new Date(Date.UTC(2026, 0, 1, 0, minute)));
      profiles.ensure(minute === 1 ? 'default' : `agent-${minute}`, `Browser ${minute}`);
    }
    vi.useRealTimers();
    const registry = doors(profiles);
    const ids: string[] = [];
    let cursor: string | undefined;
    do {
      const page = (await registry.invoke(
        'local-browser.list_profiles',
        { limit: '1', ...(cursor && { cursor }) },
        PASS
      )) as { profiles: { id: string }[]; nextCursor: string | null };
      ids.push(...page.profiles.map((profile) => profile.id));
      cursor = page.nextCursor ?? undefined;
    } while (cursor);
    expect(ids).toEqual(['default', 'agent-2', 'agent-3']);
    expect(ids).toEqual(profiles.list().map((profile) => profile.id));
  });

  it('refuses a cursor the list did not give, and a query field it does not read', async () => {
    const registry = doors(store());
    await expect(
      registry.invoke('local-browser.list_profiles', { cursor: 'nope' }, PASS)
    ).rejects.toMatchObject({ payload: { code: 'INVALID_CURSOR' } });
    await expect(
      registry.invoke('local-browser.list_profiles', { sessionId: 'chat-a' }, PASS)
    ).rejects.toThrow();
  });
});

describe('where the Agent browser did not start', () => {
  it('answers every door with the mount’s own not-on-this-computer refusal', async () => {
    const registry = composeRegistry([localBrowserDoorDomain], { logger: noopLogger });
    const inputs: Record<string, unknown> = {
      'local-browser.get_modes': {},
      'local-browser.list_profiles': {},
      'local-browser.stop_profile_share': { id: 'default', agentId: 'atlas' },
    };
    for (const id of localBrowserDoorDomain.capabilities.map((capability) => capability.id)) {
      await expect(registry.invoke(id, inputs[id], PASS)).rejects.toMatchObject({
        payload: { code: 'LOCAL_BROWSER_OFF' },
      });
    }
  });
});

describe('local-browser.get_modes', () => {
  it('answers the service’s modes, and a failure in the hand route’s one sentence', async () => {
    const modes = { platform: 'darwin', embedded: true } as never;
    expect(await doors(store(), () => modes).invoke('local-browser.get_modes', {}, PASS)).toBe(
      modes
    );
    await expect(doors(store()).invoke('local-browser.get_modes', {}, PASS)).rejects.toMatchObject({
      payload: { code: 'LOCAL_BROWSER_FAILED' },
    });
  });
});

describe('local-browser.stop_profile_share', () => {
  it('removes an agent with no step-up, and answers the profile', async () => {
    const profiles = store();
    const profile = profiles.create('Work');
    profiles.bind(profile.id, 'atlas', '/agents/atlas');
    const answer = await doors(profiles).invoke(
      'local-browser.stop_profile_share',
      { id: profile.id, agentId: 'atlas' },
      PASS
    );
    expect(answer).toEqual(profiles.get(profile.id));
    expect(profiles.isBound(profile.id, 'atlas', '/agents/atlas')).toBe(false);
  });

  it('answers a profile that is gone with its own refusal, changing nothing', async () => {
    const profiles = store();
    const unbind = vi.spyOn(profiles, 'unbind');
    await expect(
      doors(profiles).invoke(
        'local-browser.stop_profile_share',
        { id: '00000000-0000-4000-8000-000000000000', agentId: 'atlas' },
        PASS
      )
    ).rejects.toMatchObject({ payload: { code: 'PROFILE_NOT_FOUND' } });
    expect(unbind).not.toHaveBeenCalled();
  });

  it('unshares with no share check, and revokes the captured lease synchronously', async () => {
    const f = await profileLeaseFixture();
    try {
      await f.personOpen('atlas');
      f.profiles.bind('default', 'atlas', '/agents/atlas');
      await f.personOpen('atlas', 'default');
      const lease = f.service.leaseFor('atlas');
      await doors(f.profiles).invoke(
        'local-browser.stop_profile_share',
        { id: 'default', agentId: 'atlas' },
        PASS
      );
      expect(f.profiles.isBound('default', 'atlas', '/agents/atlas')).toBe(false);
      expect(() => lease.assertCurrent()).toThrow();
    } finally {
      await f.cleanup();
    }
  });
});

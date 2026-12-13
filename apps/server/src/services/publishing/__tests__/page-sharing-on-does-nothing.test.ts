/**
 * Turning Published pages on does nothing by itself (DOR-5302, PM guard 2 for
 * 0.153.2): the `0.153.2` key turns a stored `false` on at start, and nothing
 * is published, shared or asked of DorkOS Publish or DorkOS Cloud until a
 * person or an agent acts on one page.
 *
 * A real `ConfigManager` over a config from 0.153.1 runs the migration; the
 * page capabilities read `sharingOn` from it, as the startup wiring does. Every
 * way out is counted: the test service, Cloud's key source and the global fetch.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

vi.hoisted(() => {
  process.env.DORKOS_VERSION_OVERRIDE = '0.153.2';
});

import { ConfigManager } from '../../core/config-manager.js';
import { AS_JUNIPER, AS_MAYA, DECK, deckPort, refused, usePageHarness } from './page-fixtures.js';

/** The config the capabilities read, made fresh by each test. */
let config: ConfigManager | undefined;
/** Calls that reached the test service, and asks of Cloud for a key. */
let serviceCalls = 0;
let cloudAsks = 0;

const homes: string[] = [];
afterEach(() => {
  config = undefined;
  for (const home of homes.splice(0)) rmSync(home, { recursive: true, force: true });
});

const h = usePageHarness({
  copy: deckPort(() => ({ 'index.html': '<h1>Q3 deck</h1>' }), []),
  deps: (harness) => {
    serviceCalls = 0;
    cloudAsks = 0;
    return {
      // As `startup/steps/capability-wiring/publishing-deps.ts` reads it.
      sharingOn: () => config?.getDot('publishedPages.enabled') === true,
      fetch: async (input, init) => {
        serviceCalls += 1;
        return harness.service.fetch(new Request(input, init));
      },
      cloudKey: {
        fetch: async () => {
          cloudAsks += 1;
          return undefined;
        },
      },
    };
  },
});

/** A data directory holding a 0.153.1 config with published pages off, as shipped. */
function upgradedHome(): string {
  const home = mkdtempSync(join(tmpdir(), 'published-pages-on-'));
  homes.push(home);
  writeFileSync(
    join(home, 'config.json'),
    JSON.stringify({
      version: 1,
      publishedPages: { enabled: false },
      __internal__: { migrations: { version: '0.153.1' } },
    })
  );
  return home;
}

describe('turning Published pages on does nothing by itself', () => {
  it('publishes, shares and asks nothing across a start and a read of the setting', async () => {
    // Purpose: fails if the migration or the setting itself reached DorkOS Publish or Cloud.
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    const home = upgradedHome();

    config = new ConfigManager(home);
    expect(config.getDot('publishedPages.enabled')).toBe(true);
    expect(h.registry).toBeDefined();
    // Nothing reads the setting until a share call; reading it is all a share call adds.
    expect(config.getDot('publishedPages.enabled')).toBe(true);

    expect(serviceCalls).toBe(0);
    expect(cloudAsks).toBe(0);
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(h.audits).toEqual([]);
    // The only change on disk is the one setting.
    const onDisk = JSON.parse(readFileSync(join(home, 'config.json'), 'utf8'));
    expect(onDisk.publishedPages).toEqual({ enabled: true });
  });

  it('shares a page only when someone asks, and that is the first call to reach the service', async () => {
    // Purpose: fails if being on shared anything without a person or an agent acting.
    config = new ConfigManager(upgradedHome());
    expect(serviceCalls).toBe(0);
    const { pageId } = await h.publish(AS_JUNIPER, DECK);
    const afterPublish = serviceCalls;
    expect(afterPublish).toBeGreaterThan(0);
    const page = await h.call('page.get', { pageId }, AS_MAYA);
    expect(page).toMatchObject({ ok: true, value: { page: { waysIn: { password: false } } } });
    expect(h.audits.map((a) => a.input.action)).toEqual(['page.published']);
  });

  it('still refuses to share once a person turns it off again', async () => {
    // Purpose: fails if the on default overrode a person's later off.
    config = new ConfigManager(upgradedHome());
    const { pageId } = await h.publish(AS_JUNIPER, DECK);
    config.set('publishedPages', { enabled: false });
    expect(
      refused(await h.call('page.share_password', { pageId: String(pageId) }, AS_MAYA))
    ).toMatchObject({ code: 'PAGE_SHARING_OFF' });
  });
});

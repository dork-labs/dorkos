/**
 * Linking again never renames this computer on the account (DOR-4991): a link
 * started with no name sends the name it was last linked under when a person
 * chose it or it is a plain default, and never a host name an older version
 * kept there.
 */
import os from 'node:os';
import { describe, expect, it } from 'vitest';
import { configManager } from '../../../config-manager.js';
import { CloudLinkManager } from '../../cloud-link.js';
import {
  CODES,
  noSleep,
  routerFetch,
  setCloud,
  useCloudLinkSandbox,
} from './cloud-link.fixtures.js';

/** The default name for a computer of any kind. */
const DEFAULT_NAME = /^(Mac|Windows PC|Linux|Computer) [0-9A-F]{3}$/;

/** A fetch whose cloud answers a link with a code and never decides it. */
const linkFetch = () =>
  routerFetch({
    code: () => CODES,
    token: () => ({ status: 400, body: { error: 'authorization_pending' } }),
    revoke: () => ({ status: 200, body: {} }),
  });

/** The name the first device-code request asked the account to use. */
function sentName(fetchImpl: ReturnType<typeof routerFetch>): string {
  const call = fetchImpl.mock.calls.find((c) => (c[0] as string).endsWith('/device/code'));
  const body = JSON.parse(((call as unknown[])[1] as RequestInit).body as string);
  return (JSON.parse(body.scope) as { name: string }).name;
}

describe('the name a link sends when none is chosen', () => {
  let manager: CloudLinkManager;
  useCloudLinkSandbox('dorkos-relink-name-', () => manager?.stop());

  /** A manager over a cloud that answers with a code and never decides it. */
  function start(cloud: Parameters<typeof setCloud>[0] = {}) {
    setCloud({ linkedAccountLabel: null, ...cloud });
    const fetchImpl = linkFetch();
    manager = new CloudLinkManager({ fetchImpl, sleep: noSleep });
    return fetchImpl;
  }

  it('keeps a name a person chose, and says which name it is linking as', async () => {
    const fetchImpl = start({
      instanceToken: 'dork_inst_live',
      instanceName: 'Studio Mac',
      instanceNameChosen: true,
    });

    const started = await manager.startLink();

    expect(sentName(fetchImpl)).toBe('Studio Mac');
    expect(started.deviceName).toBe('Studio Mac');
    expect(manager.getStatus().pending?.deviceName).toBe('Studio Mac');
  });

  it('keeps the name and its choice through an unlink, and suggests it before linking again', async () => {
    const fetchImpl = start({
      instanceToken: 'dork_inst_live',
      instanceName: 'Studio Mac',
      instanceNameChosen: true,
    });

    await manager.unlink();
    expect(configManager.getDot('cloud.instanceToken')).toBeNull();
    expect(manager.suggestedDeviceName()).toBe('Studio Mac');
    await manager.startLink();

    expect(sentName(fetchImpl)).toBe('Studio Mac');
  });

  it('keeps a plain default it linked under before', async () => {
    const fetchImpl = start({ instanceName: 'Linux C31' });

    await manager.startLink();

    expect(sentName(fetchImpl)).toBe('Linux C31');
  });

  it('never keeps a name an older version stored, even once the host name has changed', async () => {
    // Older versions kept the host name here, and the host name may differ now.
    const fetchImpl = start({ instanceName: 'jordans-old-laptop' });

    await manager.startLink();

    expect(sentName(fetchImpl)).toMatch(DEFAULT_NAME);
  });

  it.each([
    ['the host name', os.hostname()],
    ['its first label, in capitals', (os.hostname().split('.')[0] ?? '').toUpperCase()],
  ])('replaces a chosen name that is %s with a plain default', async (_case, kept) => {
    const fetchImpl = start({ instanceName: kept, instanceNameChosen: true });

    await manager.startLink();

    expect(sentName(fetchImpl)).toMatch(DEFAULT_NAME);
    expect(JSON.stringify(fetchImpl.mock.calls)).not.toContain(os.hostname());
  });

  it('sends the default it suggested, on a first link with nothing kept', async () => {
    const fetchImpl = start();
    const suggested = manager.suggestedDeviceName();

    await manager.startLink();

    expect(suggested).toMatch(DEFAULT_NAME);
    expect(sentName(fetchImpl)).toBe(suggested);
  });

  it('sends the name the person chose over a kept one', async () => {
    const fetchImpl = start({ instanceName: 'Studio Mac', instanceNameChosen: true });

    await manager.startLink({ deviceName: 'Front desk' });

    expect(sentName(fetchImpl)).toBe('Front desk');
  });
});

describe('what an approved link keeps about its name', () => {
  let manager: CloudLinkManager;
  useCloudLinkSandbox('dorkos-link-name-kept-', () => manager?.stop());

  it.each([
    ['a name the person typed', { deviceName: 'Front desk' }, 'Front desk', true],
    ['no name', {}, DEFAULT_NAME, false],
  ])(
    'links under %s and records whether a person chose it',
    async (_case, options, name, chosen) => {
      manager = new CloudLinkManager({
        fetchImpl: routerFetch({
          code: () => CODES,
          token: () => ({ status: 200, body: { access_token: 'dork_inst_live' } }),
          heartbeat: () => ({
            status: 200,
            body: { ok: true, instanceId: 'inst-1', lastSeenAt: '2026-07-03T00:00:00Z' },
          }),
        }),
        sleep: noSleep,
      });

      await manager.startLink(options);
      await manager.pendingLink;

      expect(configManager.getDot('cloud.instanceName')).toEqual(
        typeof name === 'string' ? name : expect.stringMatching(name)
      );
      expect(configManager.getDot('cloud.instanceNameChosen')).toBe(chosen);
    }
  );
});

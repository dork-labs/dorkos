import { describe, it, expect, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  completeAccountLink,
  isAnalyticsLinkedToAccount,
  resolveLinkTelemetryInstanceId,
} from '../link-telemetry.js';
import {
  getOrCreateTelemetryId,
  telemetryIdLinkedAs,
  telemetryIdWasLinked,
} from '../../../../lib/identity/telemetry-id.js';
// On-disk file name; part of the contract, so spelled out here.
const TELEMETRY_ID_FILENAME = 'telemetry-id';

/** A throwaway dorkHome so the per-install id file is written in isolation. */
function makeDorkHome(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'dork-link-telemetry-'));
}

const created: string[] = [];
afterEach(() => {
  while (created.length) {
    fs.rmSync(created.pop()!, { recursive: true, force: true });
  }
});

describe('resolveLinkTelemetryInstanceId', () => {
  it('returns the per-install id when opted in and no env kill switch is set', async () => {
    const dorkHome = makeDorkHome();
    created.push(dorkHome);
    const id = await resolveLinkTelemetryInstanceId({
      linkAnalyticsToAccount: true,
      dorkHome,
      env: {},
    });
    expect(id).toBeTruthy();
    // The resolved id is the usage-data id on disk (DOR-5010), not the install id.
    const onDisk = fs.readFileSync(path.join(dorkHome, TELEMETRY_ID_FILENAME), 'utf8').trim();
    expect(id).toBe(onDisk);
  });

  it('returns undefined when the operator has not opted in', async () => {
    const dorkHome = makeDorkHome();
    created.push(dorkHome);
    const id = await resolveLinkTelemetryInstanceId({
      linkAnalyticsToAccount: false,
      dorkHome,
      env: {},
    });
    expect(id).toBeUndefined();
    // No opt-in means the usage-data id file is never even created here.
    expect(fs.existsSync(path.join(dorkHome, TELEMETRY_ID_FILENAME))).toBe(false);
  });

  it('DO_NOT_TRACK suppresses the id even when opted in', async () => {
    const dorkHome = makeDorkHome();
    created.push(dorkHome);
    const id = await resolveLinkTelemetryInstanceId({
      linkAnalyticsToAccount: true,
      dorkHome,
      env: { DO_NOT_TRACK: '1' },
    });
    expect(id).toBeUndefined();
  });

  it('DORKOS_TELEMETRY_DISABLED suppresses the id even when opted in', async () => {
    const dorkHome = makeDorkHome();
    created.push(dorkHome);
    const id = await resolveLinkTelemetryInstanceId({
      linkAnalyticsToAccount: true,
      dorkHome,
      env: { DORKOS_TELEMETRY_DISABLED: 'true' },
    });
    expect(id).toBeUndefined();
  });
});

describe('the linked marker waits for the key save (DOR-5745)', () => {
  const startLink = (dorkHome: string, linkAnalyticsToAccount = true) =>
    resolveLinkTelemetryInstanceId({ linkAnalyticsToAccount, dorkHome, env: {} });

  it('a link started and cancelled marks nothing; one that completes marks its id', async () => {
    const dorkHome = makeDorkHome();
    created.push(dorkHome);
    const id = (await startLink(dorkHome))!;
    // Cancelled: the key is never saved. Fails if the marker is written at the start.
    expect(await telemetryIdLinkedAs(dorkHome, id)).toBe(false);
    expect(fs.existsSync(path.join(dorkHome, 'telemetry-id.linked'))).toBe(false);

    const again = await startLink(dorkHome);
    await completeAccountLink(dorkHome, again);
    expect(await telemetryIdLinkedAs(dorkHome, id)).toBe(true);
  });

  it('marks only the id the saved link itself carried, not one a later start sent', async () => {
    const dorkHome = makeDorkHome();
    created.push(dorkHome);
    // Link A sends no id; a restart as link B sends one; A's key arrives first.
    const sentByA = await startLink(dorkHome, false);
    const id = (await startLink(dorkHome))!;
    await completeAccountLink(dorkHome, sentByA);
    // Fails if completion reads what the last start noted instead of the saved link's own id.
    expect(await telemetryIdLinkedAs(dorkHome, id)).toBe(false);
  });

  it('a completed link that sent no id ends the older marker, and Forget stays off for it', async () => {
    const dorkHome = makeDorkHome();
    created.push(dorkHome);
    const id = (await startLink(dorkHome))!;
    await completeAccountLink(dorkHome, id);
    // Relinked, maybe to another account, with no id: the new account never got this one.
    await completeAccountLink(dorkHome, await startLink(dorkHome, false));
    expect(await telemetryIdLinkedAs(dorkHome, id)).toBe(false);
    expect(await telemetryIdWasLinked(dorkHome)).toBe(true);
  });

  it('does not count a marker an older version wrote at link start, but Forget stays off', async () => {
    const dorkHome = makeDorkHome();
    created.push(dorkHome);
    const id = await getOrCreateTelemetryId(dorkHome);
    // What an older version left: the marker, and no list of the ids links sent.
    fs.writeFileSync(path.join(dorkHome, 'telemetry-id.linked'), id);
    expect(await telemetryIdLinkedAs(dorkHome, id)).toBe(false);
    expect(await telemetryIdWasLinked(dorkHome)).toBe(true);
  });

  it('keeps "Forget this install" off for an id a started link sent', async () => {
    const dorkHome = makeDorkHome();
    created.push(dorkHome);
    await startLink(dorkHome);
    // dorkos.ai may merge it on approval even if the key never arrives here.
    expect(await telemetryIdWasLinked(dorkHome)).toBe(true);
  });
});

describe('isAnalyticsLinkedToAccount (DOR-4989)', () => {
  const manager = (linked: boolean) => () => ({ isLinked: () => linked });

  it.each([
    [true, true, true],
    [true, false, false],
    [false, true, false],
    [false, false, false],
  ])('opted in %s, linked %s: %s', (optedIn, linked, expected) => {
    expect(
      isAnalyticsLinkedToAccount({
        linkAnalyticsToAccount: optedIn,
        env: {},
        getLinkManager: manager(linked),
      })
    ).toBe(expected);
  });

  it('is false under an env kill switch even when opted in and linked', () => {
    for (const env of [{ DO_NOT_TRACK: '1' }, { DORKOS_TELEMETRY_DISABLED: 'true' }]) {
      expect(
        isAnalyticsLinkedToAccount({
          linkAnalyticsToAccount: true,
          env,
          getLinkManager: manager(true),
        })
      ).toBe(false);
    }
  });

  it('is false when the link manager is not set up yet', () => {
    expect(
      isAnalyticsLinkedToAccount({
        linkAnalyticsToAccount: true,
        env: {},
        getLinkManager: () => {
          throw new Error('CloudLinkManager not initialized');
        },
      })
    ).toBe(false);
  });
});

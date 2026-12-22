/**
 * The account link follows usage sharing, end to end on this side of the wire
 * (DOR-5008): the consent rule, the id it puts in the device-code `scope`, and
 * the person mark on usage events once the computer is unlinked. The site's
 * half (that `scope` parsed and aliased) is in `apps/site/src/lib/__tests__/
 * posthog-server.test.ts`, which reads the same `scope` shape.
 */
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  resolveAccountLinkConsent,
  type Tier1ConsentConfig,
} from '@dorkos/shared/telemetry-consent';
import { CloudLinkManager } from '../cloud-link.js';
import { isAnalyticsLinkedToAccount, resolveLinkTelemetryInstanceId } from '../link-telemetry.js';
import {
  flushUsageEvents,
  registerUsageReporter,
  reportUsageEvent,
  shutdownUsageReporter,
} from '../../../telemetry/reporters/usage-reporter.js';
import type { DeliverTelemetry } from '../../../telemetry/sink/telemetry-kinds.js';
import {
  CODES,
  noSleep,
  routerFetch,
  useCloudLinkSandbox,
} from './cloud-link/cloud-link.fixtures.js';

/** A person who answered the card and shares usage, nothing stored for the link. */
const SHARING = { userHasDecided: true, install: true, heartbeat: true, usage: true };

/** The parsed `scope` of the device-code request a fetch double saw. */
function scopeOf(fetchImpl: ReturnType<typeof routerFetch>): Record<string, unknown> {
  const calls = fetchImpl.mock.calls as unknown as [string, RequestInit][];
  const call = calls.find(([url]) => url.endsWith('/device/code'));
  const body = JSON.parse(call?.[1].body as string) as { scope: string };
  return JSON.parse(body.scope) as Record<string, unknown>;
}

describe('the account link follows usage sharing (DOR-5008)', () => {
  let manager: CloudLinkManager | undefined;
  const sandbox = useCloudLinkSandbox('dorkos-account-link-', () => manager?.stop());
  afterEach(() => shutdownUsageReporter());
  afterEach(() => vi.unstubAllEnvs());

  /** Start a link on an official build with this stored telemetry block. */
  async function linkWith(
    telemetry: Tier1ConsentConfig,
    token: () => { status: number; body: unknown } = () => ({
      status: 200,
      body: { access_token: 'dork_inst_test' },
    })
  ) {
    // The key save finishes the link in the data folder, the same one the start wrote to.
    vi.stubEnv('DORK_HOME', sandbox.dir);
    const fetchImpl = routerFetch({
      code: () => CODES,
      token,
      heartbeat: () => ({ status: 200, body: { ok: true, instanceId: 'inst-1' } }),
      revoke: () => ({ status: 200, body: { ok: true } }),
    });
    manager = new CloudLinkManager({
      fetchImpl,
      sleep: noSleep,
      resolveTelemetryInstanceId: () =>
        resolveLinkTelemetryInstanceId({
          linkAnalyticsToAccount: resolveAccountLinkConsent(telemetry, {}, 'inform'),
          dorkHome: sandbox.dir,
          env: {},
        }),
    });
    await manager.startLink();
    await manager.pendingLink;
    return { manager, scope: scopeOf(fetchImpl) };
  }

  it.each([
    ['usage on, nothing stored', SHARING, true],
    ['a stored no, usage on', { ...SHARING, linkAnalyticsToAccount: false }, false],
    [
      'an old stored yes, usage off',
      { ...SHARING, usage: false, linkAnalyticsToAccount: true },
      false,
    ],
  ] as const)('with %s, the scope carries the id: %s', async (_label, telemetry, carried) => {
    const { scope } = await linkWith(telemetry);
    expect(typeof scope.telemetryInstanceId === 'string').toBe(carried);
  });

  it('writes no linked marker for a link that never saves its key (DOR-5745)', async () => {
    // The person cancels on dorkos.ai: the id went out, but no key comes back.
    // Fails if the marker is written when the link starts.
    const { manager: unfinished } = await linkWith(SHARING, () => ({
      status: 400,
      body: { error: 'access_denied' },
    }));
    expect(unfinished.isLinked()).toBe(false);
    expect(fs.existsSync(path.join(sandbox.dir, 'telemetry-id.linked'))).toBe(false);
  });

  it('marks usage events anonymous again once the computer is unlinked', async () => {
    const { manager: linked } = await linkWith(SHARING);
    expect(linked.isLinked()).toBe(true);
    // The key save writes the linked marker; events join only once it is there.
    await vi.waitFor(() =>
      expect(fs.existsSync(path.join(sandbox.dir, 'telemetry-id.linked'))).toBe(true)
    );

    const deliver = vi.fn<DeliverTelemetry>().mockResolvedValue(undefined);
    registerUsageReporter({
      enabled: true,
      isConsentLive: () => true,
      isAnalyticsLinkedToAccount: () =>
        isAnalyticsLinkedToAccount({
          linkAnalyticsToAccount: resolveAccountLinkConsent(SHARING, {}, 'inform'),
          env: {},
          getLinkManager: () => linked,
        }),
      dorkHome: sandbox.dir,
      dorkosVersion: '9.9.9-account-link',
      deliver,
    });
    const send = async () => {
      reportUsageEvent({ event: 'session_created', properties: { runtime: 'codex' } });
      await flushUsageEvents();
      const events = deliver.mock.calls.at(-1)![1] as { properties: Record<string, unknown> }[];
      return events[0].properties;
    };

    expect(await send()).not.toHaveProperty('$process_person_profile');
    await linked.unlink();
    expect(await send()).toMatchObject({ $process_person_profile: false });
  });
});

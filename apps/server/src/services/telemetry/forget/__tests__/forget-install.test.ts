/**
 * "Forget this install" (DOR-5010) on a real temp dorkHome, with only the
 * request to dorkos.ai faked: the id rotates only when dorkos.ai accepts, one
 * request carries the old id and nothing else, and a refusal changes nothing.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { V1_ROUTES } from '@dork-labs/cloud-api';
import { createCloudApiClient } from '@dork-labs/cloud-api/client';
import { LINKED_FORGET_ENABLED } from '@dorkos/shared/telemetry-forget';

import { INSTANCE_ID_FILENAME } from '../../../../lib/instance-id.js';
import {
  accountLinkHeldUntilNextLink,
  completeAccountLink,
  getOrCreateTelemetryId,
  noteLinkCarriesTelemetryId,
  resetTelemetryIdForTests,
  sendUnderTelemetryId,
  telemetryIdLinkedAs,
} from '../../../../lib/identity/telemetry-id.js';
import { resolveLinkTelemetryInstanceId } from '../../../core/auth/link-telemetry.js';
import { askAccountToForget } from '../../../core/cloud/analytics-forget.js';
import { forgetInstall, forgetInstallStatus, type ForgetInstallDeps } from '../forget-install.js';

const INSTALL_ID = '11111111-2222-4333-8444-555555555555';
const FORGOTTEN_AT_FILENAME = 'telemetry-id.forgotten-at';

let dorkHome: string;

/** A dorkos.ai double answering with one status and body. */
function answering(status: number, body: unknown) {
  return vi.fn(async () => Response.json(body, { status }));
}

function depsWith(overrides: Partial<ForgetInstallDeps> = {}): ForgetInstallDeps {
  return {
    dorkHome,
    linkState: () => 'none',
    hasLinkHistory: () => false,
    askAccount: vi.fn(async () => 'unreachable' as const),
    linkSendsId: () => true,
    audit: vi.fn(),
    available: true,
    // On, for the account path's own tests; off has its own block below.
    linkedAvailable: true,
    fetchImpl: answering(202, { accepted: true }),
    now: () => new Date('2026-12-18T15:00:00.000Z'),
    ...overrides,
  };
}

beforeEach(async () => {
  resetTelemetryIdForTests();
  dorkHome = await fs.mkdtemp(path.join(os.tmpdir(), 'forget-install-'));
  await fs.writeFile(path.join(dorkHome, INSTANCE_ID_FILENAME), INSTALL_ID, 'utf8');
});

afterEach(async () => {
  await fs.rm(dorkHome, { recursive: true, force: true });
});

describe('forgetInstall', () => {
  it('rotates the id and sends one request naming only the old id', async () => {
    const before = await getOrCreateTelemetryId(dorkHome);
    const deps = depsWith();

    const result = await forgetInstall(deps);

    expect(result).toEqual({ ok: true, forgottenAt: '2026-12-18T15:00:00.000Z' });
    const after = await getOrCreateTelemetryId(dorkHome);
    expect(after).not.toBe(before);
    expect(deps.fetchImpl).toHaveBeenCalledTimes(1);
    const [url, init] = vi.mocked(deps.fetchImpl!).mock.calls[0]!;
    expect(String(url)).toMatch(/\/api\/telemetry\/forget$/);
    expect(JSON.parse(String((init as RequestInit).body))).toEqual({ distinctId: before });
    // The install id is never what is forgotten, and never changes.
    expect(await fs.readFile(path.join(dorkHome, INSTANCE_ID_FILENAME), 'utf8')).toBe(INSTALL_ID);
    expect(await forgetInstallStatus(deps)).toMatchObject({
      forgottenAt: '2026-12-18T15:00:00.000Z',
    });
  });

  it('audits who and when with a hash, never the id', async () => {
    const before = await getOrCreateTelemetryId(dorkHome);
    const deps = depsWith();
    await forgetInstall(deps);
    const audited = JSON.stringify(vi.mocked(deps.audit).mock.calls);
    expect(audited).toContain('telemetry.install-forgotten');
    expect(audited).not.toContain(before);
  });

  it.each([
    ['offline', vi.fn(async () => Promise.reject(new TypeError('fetch failed'))), 'unreachable'],
    [
      'not available yet',
      answering(503, { accepted: false, reason: 'unavailable' }),
      'unavailable',
    ],
    ['an unexpected answer', answering(500, { error: 'boom' }), 'unreachable'],
  ] as const)('changes nothing when dorkos.ai is %s', async (_label, fetchImpl, reason) => {
    const before = await getOrCreateTelemetryId(dorkHome);

    const result = await forgetInstall(depsWith({ fetchImpl }));

    expect(result).toEqual({ ok: false, reason });
    resetTelemetryIdForTests();
    expect(await getOrCreateTelemetryId(dorkHome)).toBe(before);
    expect((await forgetInstallStatus(depsWith())).forgottenAt).toBeNull();
  });

  it('sends nothing while the build does not offer it', async () => {
    const deps = depsWith({ available: false });
    expect(await forgetInstall(deps)).toEqual({ ok: false, reason: 'unavailable' });
    expect(deps.fetchImpl).not.toHaveBeenCalled();
  });

  it('sends nothing while a link waits for approval', async () => {
    const deps = depsWith({ linkState: () => 'linking' });
    expect(await forgetInstall(deps)).toEqual({ ok: false, reason: 'linking' });
    expect(deps.fetchImpl).not.toHaveBeenCalled();
    expect(deps.askAccount).not.toHaveBeenCalled();
  });

  it('counts a link it cannot read yet as linked, so dorkos.ai is never asked', async () => {
    const deps = depsWith({
      linkState: () => {
        throw new Error('not set up');
      },
    });
    expect(await forgetInstall(deps)).toEqual({ ok: false, reason: 'unreachable' });
    expect(deps.fetchImpl).not.toHaveBeenCalled();
  });

  it('sends nothing for an id that went into a completed link, even after unlinking', async () => {
    await completeAccountLink(dorkHome, await getOrCreateTelemetryId(dorkHome));
    const deps = depsWith({ hasLinkHistory: () => true });
    expect(await forgetInstall(deps)).toEqual({ ok: false, reason: 'was_linked' });
    expect(deps.fetchImpl).not.toHaveBeenCalled();
    expect((await forgetInstallStatus(deps)).account).toBe('was_linked');
  });

  it('sends nothing for a once-linked computer still on the install id it was seeded from', async () => {
    // Linked before this id existed: that link carried the install id.
    const deps = depsWith({ hasLinkHistory: () => true });
    expect(await getOrCreateTelemetryId(dorkHome)).toBe(INSTALL_ID);
    expect(await forgetInstall(deps)).toEqual({ ok: false, reason: 'was_linked' });
    expect(deps.fetchImpl).not.toHaveBeenCalled();
  });

  describe('once the linked marker waits for the key save (DOR-5745)', () => {
    /** Forget once, so the id in use is no longer the seeded install id and only markers count. */
    async function freshId(): Promise<string> {
      expect((await forgetInstall(depsWith())).ok).toBe(true);
      const id = await getOrCreateTelemetryId(dorkHome);
      expect(id).not.toBe(INSTALL_ID);
      return id;
    }

    it('refuses an id a link carried once the link completes', async () => {
      const id = await freshId();
      await noteLinkCarriesTelemetryId(dorkHome, id);
      await completeAccountLink(dorkHome, id);
      // Only the completed link's marker is left. Fails if completion does not write it.
      await fs.rm(path.join(dorkHome, 'telemetry-id.sent'), { force: true });
      const deps = depsWith({ hasLinkHistory: () => true });
      expect(await forgetInstall(deps)).toEqual({ ok: false, reason: 'was_linked' });
      expect(deps.fetchImpl).not.toHaveBeenCalled();
    });

    it('refuses an id a started link sent, even though the key never came back', async () => {
      const id = await freshId();
      // dorkos.ai may have merged it on approval. Fails if only a completed link counts here.
      await noteLinkCarriesTelemetryId(dorkHome, id);
      const deps = depsWith({ hasLinkHistory: () => true });
      expect(await forgetInstall(deps)).toEqual({ ok: false, reason: 'was_linked' });
      expect(deps.fetchImpl).not.toHaveBeenCalled();
    });
  });

  it('still forgets after a link that never completed', async () => {
    await noteLinkCarriesTelemetryId(dorkHome, await getOrCreateTelemetryId(dorkHome));
    expect((await forgetInstall(depsWith())).ok).toBe(true);
  });

  it('waits for a send already under way before asking dorkos.ai', async () => {
    let finishSend!: () => void;
    const id = await getOrCreateTelemetryId(dorkHome);
    void sendUnderTelemetryId(id, () => new Promise<void>((resolve) => (finishSend = resolve)));
    const deps = depsWith();

    const forgetting = forgetInstall(deps);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(deps.fetchImpl).not.toHaveBeenCalled();

    finishSend();
    expect((await forgetting).ok).toBe(true);
    expect(deps.fetchImpl).toHaveBeenCalledTimes(1);
  });

  it('still answers done when dorkos.ai accepted but the date cannot be written', async () => {
    await fs.mkdir(path.join(dorkHome, FORGOTTEN_AT_FILENAME));
    expect((await forgetInstall(depsWith())).ok).toBe(true);
  });

  it('runs one forget at a time', async () => {
    const deps = depsWith();
    const [a, b] = await Promise.all([forgetInstall(deps), forgetInstall(deps)]);
    expect(a).toEqual(b);
    expect(deps.fetchImpl).toHaveBeenCalledTimes(1);
  });
});

describe('forgetInstall while linked computers can’t be forgotten (DOR-5797)', () => {
  const off = { linkedAvailable: false };

  it('follows the build’s switch when nothing overrides it', async () => {
    const status = await forgetInstallStatus(depsWith({ linkedAvailable: undefined }));
    expect(status.linkedAvailable).toBe(LINKED_FORGET_ENABLED);
  });

  it.each([
    ['linked', 'linked'],
    ['linked once, not now', 'none'],
    ['waiting for approval', 'linking'],
  ] as const)(
    'refuses a computer that is %s, keeps its id and asks nobody',
    async (_label, state) => {
      const before = await getOrCreateTelemetryId(dorkHome);
      await noteLinkCarriesTelemetryId(dorkHome, before);
      await completeAccountLink(dorkHome, before);
      const deps = depsWith({ ...off, linkState: () => state, hasLinkHistory: () => true });

      expect(await forgetInstall(deps)).toEqual({ ok: false, reason: 'linked' });

      expect(deps.askAccount).not.toHaveBeenCalled();
      expect(deps.fetchImpl).not.toHaveBeenCalled();
      expect(deps.audit).not.toHaveBeenCalled();
      expect(await forgetInstallStatus(deps)).toMatchObject({
        linkedAvailable: false,
        forgottenAt: null,
      });
      resetTelemetryIdForTests();
      expect(await getOrCreateTelemetryId(dorkHome)).toBe(before);
    }
  );

  it('still forgets a computer that was never linked', async () => {
    const before = await getOrCreateTelemetryId(dorkHome);
    const deps = depsWith(off);
    expect((await forgetInstall(deps)).ok).toBe(true);
    expect(deps.fetchImpl).toHaveBeenCalledTimes(1);
    expect(await getOrCreateTelemetryId(dorkHome)).not.toBe(before);
  });
});

describe('forgetInstall on a computer linked to an account (DOR-5797)', () => {
  const KEY = 'made-up-link-key';
  const PROBLEM = { type: 'about:blank', title: 'No', status: 0, code: 'internal' };

  /** Deps whose account side answers over the real contract client, on a faked network. */
  function linkedDeps(fetchAccount: (input: string, init?: RequestInit) => Promise<Response>) {
    const client = createCloudApiClient({
      baseUrl: 'https://account.example',
      token: KEY,
      fetch: fetchAccount,
    });
    return depsWith({
      linkState: () => 'linked',
      hasLinkHistory: () => true,
      askAccount: (id, signal) => askAccountToForget({ client, isCurrent: () => true }, id, signal),
    });
  }

  const taken = (status: 'requested' | 'not_linked') =>
    answering(202, { status, requestedAt: '2026-12-25T10:00:00.000Z' });

  /** The id in use, joined to the account by a completed link. */
  async function linkedId(): Promise<string> {
    const id = await getOrCreateTelemetryId(dorkHome);
    await noteLinkCarriesTelemetryId(dorkHome, id);
    await completeAccountLink(dorkHome, id);
    return id;
  }

  /** The id a fresh start would read from disk. */
  async function idAfterRestart(): Promise<string> {
    resetTelemetryIdForTests();
    return getOrCreateTelemetryId(dorkHome);
  }

  it('changes the id once the request is taken, asking only the account, with this computer’s key', async () => {
    const before = await linkedId();
    const account = vi.fn(taken('requested'));
    const deps = linkedDeps(account);

    expect(await forgetInstall(deps)).toEqual({
      ok: true,
      forgottenAt: '2026-12-18T15:00:00.000Z',
    });

    expect(deps.fetchImpl).not.toHaveBeenCalled();
    expect(account).toHaveBeenCalledTimes(1);
    const [url, init] = account.mock.calls[0] as unknown as [string, RequestInit];
    expect(new URL(url).pathname).toBe(V1_ROUTES.instancesAnalyticsForget);
    expect(new Headers(init.headers).get('authorization')).toBe(`Bearer ${KEY}`);
    expect(JSON.parse(String(init.body))).toEqual({ telemetryInstanceId: before });
    const audited = JSON.stringify(vi.mocked(deps.audit).mock.calls);
    expect(audited).toContain('telemetry.install-forgotten');
    expect(audited).not.toContain(before);

    // The new id joined no account, and the app says the tie waits for the next link.
    const after = await idAfterRestart();
    expect(after).not.toBe(before);
    expect(await telemetryIdLinkedAs(dorkHome, after)).toBe(false);
    expect(await accountLinkHeldUntilNextLink(dorkHome)).toBe(true);
  });

  it.each([
    ['not_linked', taken('not_linked'), 'not_linked'],
    ['404', answering(404, { error: 'no such route' }), 'unavailable'],
    [
      '429',
      answering(429, { ...PROBLEM, status: 429, code: 'rate_limited', retryAfterMs: 60_000 }),
      'rate_limited',
    ],
    ['400', answering(400, { ...PROBLEM, status: 400, code: 'malformed_request' }), 'unreachable'],
    ['401', answering(401, { ...PROBLEM, status: 401, code: 'unauthenticated' }), 'key_refused'],
    ['500', answering(500, 'boom'), 'unreachable'],
    ['a body off the contract', answering(202, { status: 'maybe' }), 'unreachable'],
    ['offline', vi.fn(async () => Promise.reject(new TypeError('fetch failed'))), 'unreachable'],
  ] as const)(
    'keeps the id on %s, and never asks dorkos.ai instead',
    async (_label, fetchAccount, reason) => {
      const before = await linkedId();
      const deps = linkedDeps(fetchAccount);

      expect(await forgetInstall(deps)).toEqual({ ok: false, reason });

      expect(fetchAccount).toHaveBeenCalledTimes(1);
      expect(deps.fetchImpl).not.toHaveBeenCalled();
      expect(deps.audit).not.toHaveBeenCalled();
      expect(await idAfterRestart()).toBe(before);
      expect((await forgetInstallStatus(deps)).forgottenAt).toBeNull();
      expect(await accountLinkHeldUntilNextLink(dorkHome)).toBe(false);
      // Nothing staged is left behind.
      const left = await fs.readdir(dorkHome);
      expect(left.filter((name) => /\.(next|tmp)$/.test(name))).toEqual([]);
    }
  );

  it('keeps the old id, and can still forget, when the app stops before the answer', async () => {
    const before = await linkedId();
    // The app that stops runs on its own copy of the modules, so its unfinished forget ends with it.
    vi.resetModules();
    const stopped = await import('../forget-install.js');
    let asked!: () => void;
    const asking = new Promise<void>((resolve) => (asked = resolve));
    const askAccount = () => {
      asked();
      return new Promise<never>(() => {});
    };
    void stopped.forgetInstall({ ...linkedDeps(taken('requested')), askAccount });
    await asking;

    // The next start knows only what is on disk.
    expect(await idAfterRestart()).toBe(before);
    const account = vi.fn(taken('requested'));
    expect((await forgetInstall(linkedDeps(account))).ok).toBe(true);
    const [, init] = account.mock.calls[0] as unknown as [string, RequestInit];
    expect(JSON.parse(String(init.body))).toEqual({ telemetryInstanceId: before });
    expect(await idAfterRestart()).not.toBe(before);
  });

  it('asks nobody about an id that joined no account, as right after a forget', async () => {
    await linkedId();
    const account = vi.fn(taken('requested'));
    const deps = linkedDeps(account);
    expect((await forgetInstall(deps)).ok).toBe(true);
    const after = await getOrCreateTelemetryId(dorkHome);

    expect(await forgetInstall(deps)).toEqual({ ok: false, reason: 'not_tied' });
    expect(account).toHaveBeenCalledTimes(1);
    expect(deps.fetchImpl).not.toHaveBeenCalled();
    expect(await getOrCreateTelemetryId(dorkHome)).toBe(after);
  });

  it('gives a link started while it asks the new id, never the forgotten one', async () => {
    const before = await linkedId();
    let linking!: Promise<string | undefined>;
    const deps = linkedDeps(async () => {
      linking = resolveLinkTelemetryInstanceId({ linkAnalyticsToAccount: true, dorkHome, env: {} });
      await new Promise((resolve) => setTimeout(resolve, 20));
      return taken('requested')();
    });
    expect((await forgetInstall(deps)).ok).toBe(true);

    const carried = await linking;
    expect(carried).not.toBe(before);
    expect(carried).toBe(await getOrCreateTelemetryId(dorkHome));
    // That link lifts the hold the forget left.
    await completeAccountLink(dorkHome, carried);
    expect(await accountLinkHeldUntilNextLink(dorkHome)).toBe(false);
  });

  it('waits for a send under way, and asks nothing if a link started meanwhile', async () => {
    const before = await linkedId();
    let finishSend!: () => void;
    void sendUnderTelemetryId(before, () => new Promise<void>((resolve) => (finishSend = resolve)));
    const account = vi.fn(taken('requested'));
    let state: 'linked' | 'linking' = 'linked';
    const forgetting = forgetInstall({ ...linkedDeps(account), linkState: () => state });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(account).not.toHaveBeenCalled();

    state = 'linking';
    finishSend();
    expect(await forgetting).toEqual({ ok: false, reason: 'linking' });
    expect(account).not.toHaveBeenCalled();
    expect(await idAfterRestart()).toBe(before);
  });

  it('says it was linked once when the refused key is already gone', async () => {
    const before = await linkedId();
    let state: 'linked' | 'none' = 'linked';
    const deps = linkedDeps(async () => {
      state = 'none';
      return answering(401, { ...PROBLEM, status: 401, code: 'unauthenticated' })();
    });
    expect(await forgetInstall({ ...deps, linkState: () => state })).toEqual({
      ok: false,
      reason: 'was_linked',
    });
    expect(await idAfterRestart()).toBe(before);
  });

  it('says to turn sharing on first when linking again would send no id', async () => {
    await linkedId();
    const deps = { ...linkedDeps(taken('not_linked')), linkSendsId: () => false };
    expect(await forgetInstall(deps)).toEqual({ ok: false, reason: 'not_linked_sharing_off' });
  });

  it.each([
    ['drops', 'requested', 0],
    ['delivers', 'not_linked', 1],
  ] as const)(
    '%s a send started while it asks, once the answer is %s',
    async (_verb, status, sends) => {
      const before = await linkedId();
      const send = vi.fn(async () => undefined);
      let waiting!: Promise<void>;
      const deps = linkedDeps(async () => {
        waiting = sendUnderTelemetryId(before, send);
        await new Promise((resolve) => setTimeout(resolve, 20));
        // Nothing leaves under the old id while the account side is deciding.
        expect(send).not.toHaveBeenCalled();
        return taken(status)();
      });

      await forgetInstall(deps);
      await waiting;

      expect(send).toHaveBeenCalledTimes(sends);
    }
  );
});

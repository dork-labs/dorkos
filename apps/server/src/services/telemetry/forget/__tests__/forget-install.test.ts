/**
 * "Forget this install" (DOR-5010) on a real temp dorkHome, with only the
 * request to dorkos.ai faked: the id rotates only when dorkos.ai accepts, one
 * request carries the old id and nothing else, and a refusal changes nothing.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { INSTANCE_ID_FILENAME } from '../../../../lib/instance-id.js';
import {
  completeAccountLink,
  getOrCreateTelemetryId,
  noteLinkCarriesTelemetryId,
  resetTelemetryIdForTests,
  trackTelemetrySend,
} from '../../../../lib/identity/telemetry-id.js';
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
    isLinked: () => false,
    hasLinkHistory: () => false,
    audit: vi.fn(),
    available: true,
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

  it('sends nothing for a computer linked now', async () => {
    const deps = depsWith({ isLinked: () => true });
    expect(await forgetInstall(deps)).toEqual({ ok: false, reason: 'linked' });
    expect(deps.fetchImpl).not.toHaveBeenCalled();
  });

  it('counts a link it cannot read yet as linked', async () => {
    const deps = depsWith({
      isLinked: () => {
        throw new Error('not set up');
      },
    });
    expect(await forgetInstall(deps)).toEqual({ ok: false, reason: 'linked' });
    expect(deps.fetchImpl).not.toHaveBeenCalled();
  });

  it('sends nothing for an id that went into a completed link, even after unlinking', async () => {
    await completeAccountLink(dorkHome, await getOrCreateTelemetryId(dorkHome));
    const deps = depsWith({ hasLinkHistory: () => true });
    expect(await forgetInstall(deps)).toEqual({ ok: false, reason: 'linked' });
    expect(deps.fetchImpl).not.toHaveBeenCalled();
    expect((await forgetInstallStatus(deps)).linked).toBe(true);
  });

  it('sends nothing for a once-linked computer still on the install id it was seeded from', async () => {
    // Linked before this id existed: that link carried the install id.
    const deps = depsWith({ hasLinkHistory: () => true });
    expect(await getOrCreateTelemetryId(dorkHome)).toBe(INSTALL_ID);
    expect(await forgetInstall(deps)).toEqual({ ok: false, reason: 'linked' });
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
      expect(await forgetInstall(deps)).toEqual({ ok: false, reason: 'linked' });
      expect(deps.fetchImpl).not.toHaveBeenCalled();
    });

    it('refuses an id a started link sent, even though the key never came back', async () => {
      const id = await freshId();
      // dorkos.ai may have merged it on approval. Fails if only a completed link counts here.
      await noteLinkCarriesTelemetryId(dorkHome, id);
      const deps = depsWith({ hasLinkHistory: () => true });
      expect(await forgetInstall(deps)).toEqual({ ok: false, reason: 'linked' });
      expect(deps.fetchImpl).not.toHaveBeenCalled();
    });
  });

  it('still forgets after a link that never completed', async () => {
    await noteLinkCarriesTelemetryId(dorkHome, await getOrCreateTelemetryId(dorkHome));
    expect((await forgetInstall(depsWith())).ok).toBe(true);
  });

  it('waits for a send already under way before asking dorkos.ai', async () => {
    let finishSend!: () => void;
    trackTelemetrySend(new Promise<void>((resolve) => (finishSend = resolve)));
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

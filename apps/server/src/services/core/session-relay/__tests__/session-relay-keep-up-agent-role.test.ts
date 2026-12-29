/**
 * @vitest-environment node
 *
 * On a server whose role is `agent-computer`, an agent-computer pin dials its
 * home on a fact of its own (spec `space-computer-contract` §16, the W6 row;
 * Security's C1): with the experiment absent, Remote Access off and no owner
 * account, since an agent computer has no owner of its own. W4 pinned the
 * closed state; W6 opens it on purpose. A paused pin, and a `computer` pin,
 * still dial nothing there. Its refusal run's audit row has no owner to read
 * it there, so it is written for the machine's admins, and its home hears of
 * the run in its next status.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';

// Before any server module loads: this process is an agent computer, with no owner of its own.
vi.stubEnv('DORKOS_SERVER_ROLE', 'agent-computer');
const { auditAfterRefusal, dialsWith, helloFeaturesWith, isTurnRequest } =
  await import('./keep-up-live-rig.js');
const { pinAs } = await import('./keep-up-rig.js');
const { watchSessionRelaySwitch } = await import('../index.js');
const { readRelayPin, withRelayPinLock, writeRelayPin } = await import('../pin-store.js');

describe('an agent computer with no owner of its own', () => {
  it('dials its home at boot with the experiment absent, Remote Access off and no owner', async () => {
    const off = ['experiment absent', 'Remote Access off', 'no owner'] as const;
    expect((await dialsWith(off)).keepUp).toBe(1);
  });

  it('dials nothing for a paused pin, or a pin that is not its own link to its home', async () => {
    expect(await dialsWith(['paused pin', 'no owner'])).toEqual({ keepUp: 0, viewerOpen: 0 });
    expect(await dialsWith(['computer pin', 'no owner'])).toEqual({ keepUp: 0, viewerOpen: 0 });
  });

  it('the full server’s hello lists no turn requests', async () => {
    const features = await helloFeaturesWith(['no owner']);
    expect(features).toContain('rules.copy');
    expect(features.filter(isTurnRequest)).toEqual([]);
  });

  it('writes its refusal run for whoever runs the machine, with no owner to read it there', async () => {
    const { events, refusalsKept } = await auditAfterRefusal();
    expect(refusalsKept).toBe(true);
    expect(events).toMatchObject([
      { action: 'relay.home.refused', error: 'unrecognised', visibility: 'admins' },
    ]);
  });

  it('is neither paused nor closed when either switch is turned off: it does not read them', async () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'dorkos-agent-switch-'));
    try {
      await writeRelayPin(pinAs('agent-computer'), home);
      let listener: ((change: { paths: readonly string[] }) => void) | undefined;
      watchSessionRelaySwitch(
        ((fn: typeof listener) => {
          listener = fn;
          return () => undefined;
        }) as never,
        home
      );
      listener!({ paths: ['sessionRelay.enabled', 'remoteAccess.enabled'] });
      await withRelayPinLock(() => undefined);
      expect(readRelayPin(home)?.paused).toBe(false);
    } finally {
      fs.rmSync(home, { recursive: true, force: true });
    }
  });
});

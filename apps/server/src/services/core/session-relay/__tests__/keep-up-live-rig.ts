/**
 * The relay dialer on its live facts (step W4), over a throwaway data folder:
 * the real config file, the real pin file, a real auth store with or without
 * an owner, the real person gate and the real Remote Access switch. Only the
 * socket is a stand-in, so a test sees each dial and no network is touched.
 * Load it after setting `DORKOS_SERVER_ROLE`, which the role checks read once.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { vi } from 'vitest';
import { user } from '@dorkos/db';
import { createTestDb } from '@dorkos/test-utils/db';
import { Wire } from '@dorkos/test-utils/relay-socket-pair';
import { remoteAccessOn } from '../../../../middleware/remote-access-switch.js';
import { createPersonGate } from '../../../../startup/person-gate.js';
import { initAuth } from '../../auth/index.js';
import { configManager, initConfigManager } from '../../config-manager.js';
import { setPersonGate } from '../../person-gate/person-gate.js';
import { createSessionRelayDialer, wireSessionRelay } from '../index.js';
import { writeRelayPin, type RelayPin } from '../pin-store.js';
import { pinAs } from './keep-up-rig.js';

/** A date far enough ahead that a `viewer_open` never expires in a test. */
const LATER = '2099-01-01T00:00:00.000Z';

/** One fact that keeps a dial from happening, or none. */
export type GateFact =
  'none' | 'experiment absent' | 'Remote Access off' | 'paused pin' | 'no owner' | 'computer pin';

/**
 * Set up a data folder where every fact allows a dial of an agent-computer
 * pin, except `fact`, and build the live dialer over it. Returns the dial
 * count after boot's `keepUp()` and after a `viewer_open`, each on a fresh
 * dialer, and removes the folder.
 *
 * @param fact - The one fact to turn off.
 */
export async function dialsWith(fact: GateFact): Promise<{ keepUp: number; viewerOpen: number }> {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'dorkos-keep-up-'));
  vi.stubEnv('DORK_HOME', home);
  try {
    initConfigManager(home);
    if (fact !== 'experiment absent') configManager.set('sessionRelay', { enabled: true });
    if (fact === 'Remote Access off') {
      configManager.set('remoteAccess', { ...configManager.get('remoteAccess'), enabled: false });
    }
    const db = createTestDb();
    initAuth(db, home);
    if (fact !== 'no owner') {
      db.insert(user)
        .values({
          id: 'owner-1',
          name: 'Owner',
          email: 'owner@keep-up.test',
          createdAt: new Date(1),
          updatedAt: new Date(1),
        })
        .run();
    }
    setPersonGate(createPersonGate({ auth: () => undefined, db: () => db }));
    wireSessionRelay({
      meshCore: () => undefined,
      origins: {},
      handOverTurn: () => undefined,
      remoteAccessOn,
    });
    const pin: RelayPin = pinAs(
      fact === 'computer pin' ? 'computer' : 'agent-computer',
      fact === 'paused pin'
    );
    await writeRelayPin(pin, home);

    const count = (door: (dialer: ReturnType<typeof createSessionRelayDialer>) => void) => {
      let dials = 0;
      const dialer = createSessionRelayDialer(() => {
        dials += 1;
        return new Wire().computer;
      });
      door(dialer);
      dialer.close();
      return dials;
    };
    return {
      keepUp: count((dialer) => dialer.keepUp()),
      viewerOpen: count((dialer) => void dialer.onViewerOpen(LATER)),
    };
  } finally {
    setPersonGate(undefined);
    vi.unstubAllEnvs();
    fs.rmSync(home, { recursive: true, force: true });
  }
}

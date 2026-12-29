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
import { auditEvents, user, type Db } from '@dorkos/db';
import { createTestDb } from '@dorkos/test-utils/db';
import { Wire } from '@dorkos/test-utils/relay-socket-pair';
import { remoteAccessOn } from '../../../../middleware/remote-access-switch.js';
import { createPersonGate } from '../../../../startup/person-gate.js';
import { AccountIds } from '../../../record/audit/account-ids.js';
import { AuditLog } from '../../../record/audit/audit-log.js';
import { initAuditTrail, resetAuditTrail } from '../../../record/audit/audit-trail.js';
import { initAuth } from '../../auth/index.js';
import { configManager, initConfigManager } from '../../config-manager.js';
import { setPersonGate } from '../../person-gate/person-gate.js';
import { createSessionRelayDialer, wireSessionRelay } from '../index.js';
import { writeRelayPin, type RelayPin } from '../pin-store.js';
import { pinAs } from './keep-up-rig.js';
import { setRelayAuditWriter } from '../relay-audit.js';
import { relayAuditWriterOnTrail } from '../../../../startup/records/relay-audit-writer.js';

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
export async function dialsWith(
  fact: GateFact | readonly GateFact[]
): Promise<{ keepUp: number; viewerOpen: number }> {
  return inWorld(fact, () => {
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
  });
}

/**
 * The features the full server's own dialer names in its `hello`, on a pin of
 * either role.
 *
 * @param facts - `computer pin` for a pin that is not an agent computer's.
 */
export async function helloFeaturesWith(facts: readonly GateFact[]): Promise<string[]> {
  return inWorld(facts, () => {
    const wire = new Wire();
    const dialer = createSessionRelayDialer(() => wire.computer);
    dialer.onViewerOpen(LATER);
    wire.computer.fire('open');
    dialer.close();
    return (JSON.parse(wire.computer.sent[0]!) as { features: string[] }).features;
  });
}

/** The requests that start, stop, answer or end turns (`wire/turns.ts`). */
export const isTurnRequest = (feature: string): boolean =>
  feature.startsWith('turn.') || feature === 'sessions.end';

/**
 * With every fact allowing a dial, let the home answer an agent-computer
 * pin's dial with 401 and return what the audit log holds afterwards, and
 * whether a run of refusals was kept for the home to hear of (W6).
 */
export async function auditAfterRefusal(): Promise<{
  events: (typeof auditEvents.$inferSelect)[];
  refusalsKept: boolean;
}> {
  return inWorld('none', async (db, home) => {
    initAuditTrail({
      log: new AuditLog(db),
      accounts: new AccountIds({ db, installId: 'inst-1', readOwnerAccount: () => null }),
    });
    // As this Mac's boot does (C6): the relay writes its own rows through the space's trail.
    setRelayAuditWriter(relayAuditWriterOnTrail);
    try {
      const dialer = createSessionRelayDialer(() => {
        const wire = new Wire();
        // After the dialer has its listeners, as a real socket answers later.
        setImmediate(() => {
          wire.computer.fire('refused', 401);
          wire.computer.fire('error', new Error('Unexpected server response: 401'));
          wire.computer.lose();
        });
        return wire.computer;
      });
      dialer.keepUp();
      await new Promise((resolve) => setImmediate(resolve));
      dialer.close();
      return {
        events: db.select().from(auditEvents).all(),
        refusalsKept: fs.existsSync(path.join(home, 'session-relay', 'home-refusals.json')),
      };
    } finally {
      setRelayAuditWriter(undefined);
      resetAuditTrail();
    }
  });
}

/** Run `body` over a throwaway data folder set up as {@link dialsWith} says. */
async function inWorld<T>(
  facts: GateFact | readonly GateFact[],
  body: (db: Db, home: string) => T | Promise<T>
): Promise<T> {
  const off = new Set<GateFact>(typeof facts === 'string' ? [facts] : facts);
  const fact = (name: GateFact): boolean => off.has(name);
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'dorkos-keep-up-'));
  vi.stubEnv('DORK_HOME', home);
  try {
    initConfigManager(home);
    if (!fact('experiment absent')) configManager.set('sessionRelay', { enabled: true });
    if (fact('Remote Access off')) {
      configManager.set('remoteAccess', { ...configManager.get('remoteAccess'), enabled: false });
    }
    const db = createTestDb();
    initAuth(db, home);
    if (!fact('no owner')) {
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
      stopTurn: async () => ({ outcome: 'not-running' as const, runtime: 'claude-code' }),
      answerTurn: () => false,
      remoteAccessOn,
    });
    const pin: RelayPin = pinAs(
      fact('computer pin') ? 'computer' : 'agent-computer',
      fact('paused pin')
    );
    await writeRelayPin(pin, home);
    return await body(db, home);
  } finally {
    setPersonGate(undefined);
    vi.unstubAllEnvs();
    fs.rmSync(home, { recursive: true, force: true });
  }
}

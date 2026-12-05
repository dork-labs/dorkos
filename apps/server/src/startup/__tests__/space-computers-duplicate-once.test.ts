/**
 * @vitest-environment node
 *
 * A second copy of a computer, refused twice in one run, through the home's
 * registry and the channel's real record writer (spec `space-computer-contract`
 * §4.4, step W7; Security's sweep, S-A): exactly one record event, one
 * `hub.relay.computer.duplicate` audit entry and one `computer.duplicate`
 * notification, on the real store, audit log and notification service.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { auditEvents, notifications, type Db } from '@dorkos/db';
import { createTestDb } from '@dorkos/test-utils/db';
import { AccountIds } from '../../services/record/audit/account-ids.js';
import { AuditLog } from '../../services/record/audit/audit-log.js';
import { initAuditTrail, resetAuditTrail } from '../../services/record/audit/audit-trail.js';
import { HomeComputers } from '../../services/core/hub-relay/computer-status/home-computers.js';
import {
  HubRelayRegistry,
  type ChannelEnd,
  type ChannelEndLink,
} from '../../services/core/hub-relay/hub-relay-registry.js';
import {
  NotificationService,
  setNotificationService,
} from '../../services/notifications/notification-service.js';
import { NotificationStore } from '../../services/notifications/notification-store.js';
import { SpaceComputerStore } from '../../services/space-computers/record-store.js';
import { inRecordQueue } from '../../services/space-computers/records.js';
import {
  PERSON,
  link,
  redeemed,
  row,
} from '../../services/space-computers/__tests__/record-fixtures.js';
import { channelRecordPort } from '../space-computers.js';

/** Boots of `box-1`: one per process. */
const BOOTS = ['A', 'B', 'C'].map((b) => `01KJXYKJYW4N8QGQ5W4GB6YB0${b}`);

let db: Db;
let store: SpaceComputerStore;
let home: string;

beforeEach(() => {
  db = createTestDb();
  store = new SpaceComputerStore(db);
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'dorkos-duplicate-once-'));
  initAuditTrail({
    log: new AuditLog(db),
    accounts: new AccountIds({ db, installId: 'inst-1', readOwnerAccount: () => null }),
  });
  setNotificationService(new NotificationService(new NotificationStore(db)));
});
afterEach(() => {
  setNotificationService(null);
  resetAuditTrail();
  fs.rmSync(home, { recursive: true, force: true });
});

/** One connection of `box-1`, noted and pending, with the link the registry reads. */
function dial(registry: HubRelayRegistry) {
  const connection: ChannelEnd = {
    computerId: 'box-1',
    connected: true,
    close: () => registry.forget(connection),
  };
  const link: { -readonly [K in keyof ChannelEndLink]: ChannelEndLink[K] } = {
    reportsRuns: true,
    bootId: null,
    bootKeyDigest: null,
    statusAt: null,
  };
  registry.noteLink(connection, link);
  registry.notePending(connection);
  return { connection, link };
}

/** Prove a dial and give it its first status, as the home does. */
function claim(registry: HubRelayRegistry, bootId: string) {
  const one = dial(registry);
  registry.proved(one.connection);
  return registry.claim(one.connection, { bootId, bootKeyDigest: `digest-${bootId}` });
}

describe('a second copy refused twice in one run', () => {
  it('is one record event, one audit entry and one notification', async () => {
    const record = await link(store, home, redeemed({ kind: 'added' }, PERSON), row('box-1'));
    const registry = new HubRelayRegistry(() => Date.now());
    const computers = new HomeComputers(registry, { steady: Date.now, wall: Date.now });
    computers.setRecord(channelRecordPort(store, home));
    expect(claim(registry, BOOTS[0]!)).toBe('live');
    computers.presence.renew('box-1');

    expect(claim(registry, BOOTS[1]!)).toBe('refused');
    expect(claim(registry, BOOTS[2]!)).toBe('refused');
    await inRecordQueue(async () => undefined);
    await new Promise((resolve) => setImmediate(resolve));

    const events = store.get(record.id)!.events.filter((event) => event.code === 'duplicate');
    expect(events).toHaveLength(1);
    const audited = db
      .select()
      .from(auditEvents)
      .all()
      .filter((entry) => entry.action === 'hub.relay.computer.duplicate');
    expect(audited).toHaveLength(1);
    const told = db
      .select()
      .from(notifications)
      .all()
      .filter((entry) => entry.kind === 'computer.duplicate');
    expect(told).toHaveLength(1);
  });
});

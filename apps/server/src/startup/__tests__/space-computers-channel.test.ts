/**
 * @vitest-environment node
 *
 * What the home's channel writes to the computer records (spec
 * `space-computer-contract` §4.4, §4.5, step W7), on the real store and the
 * relay's real file of linked computers: each write finds its record by the
 * join rule, so a channel id no linked record names writes nothing; the last
 * time a computer was seen never moves back; and a second copy turned away is
 * one event on its record.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createTestDb } from '@dorkos/test-utils/db';
import { SpaceComputerStore } from '../../services/space-computers/record-store.js';
import { inRecordQueue } from '../../services/space-computers/records.js';
import {
  PERSON,
  link,
  redeemed,
  row,
} from '../../services/space-computers/__tests__/record-fixtures.js';
import { channelRecordPort } from '../space-computers.js';

let store: SpaceComputerStore;
let home: string;

beforeEach(() => {
  store = new SpaceComputerStore(createTestDb());
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'dorkos-channel-port-'));
});
afterEach(() => fs.rmSync(home, { recursive: true, force: true }));

/** Wait until every write queued so far has run. */
const written = () => inRecordQueue(async () => undefined);

describe('the channel’s record writer', () => {
  it('writes presence, the hello and a refused copy to the record the channel names', async () => {
    const record = await link(store, home, redeemed({ kind: 'added' }, PERSON), row('box-1'));
    const port = channelRecordPort(store, home);

    port.seen('box-1', '2026-12-01T10:00:30.000Z');
    port.seen('box-1', '2026-12-01T10:00:00.000Z');
    port.hello('box-1', { features: ['computer.status', 'tools.call'], appVersion: '0.150.0' });
    port.duplicate('box-1');
    await written();

    const now = store.get(record.id)!;
    expect(now.lastSeenAt).toBe('2026-12-01T10:00:30.000Z');
    expect(now.features).toEqual(['computer.status', 'tools.call']);
    expect(now.appVersion).toBe('0.150.0');
    expect(now.events.map((event) => event.code)).toEqual(['duplicate', 'linked']);
  });

  it('keeps one refusal event per record, so a computer cannot push its history out', async () => {
    const record = await link(store, home, redeemed({ kind: 'added' }, PERSON), row('box-1'));
    const port = channelRecordPort(store, home);
    for (let n = 0; n < 60; n += 1) {
      const since = `2026-12-01T10:${String(59 - n).padStart(2, '0')}:00.000Z`;
      port.refused('box-1', { count: 2, since });
    }
    await written();
    const events = store.get(record.id)!.events;
    expect(events.map((event) => event.code)).toEqual(['home-refused', 'linked']);
    expect(events[0]).toEqual({ code: 'home-refused', at: '2026-12-01T10:00:00.000Z', count: 120 });
  });

  it('writes nothing for a channel id no linked record names', async () => {
    const record = await link(store, home, redeemed({ kind: 'added' }, PERSON), row('box-1'));
    const port = channelRecordPort(store, home);
    port.seen('box-2', '2026-12-01T10:00:00.000Z');
    port.duplicate('box-2');
    await written();
    expect(store.all().filter((one) => one.lastSeenAt !== null)).toEqual([]);
    expect(store.get(record.id)!.events.map((event) => event.code)).toEqual(['linked']);
  });

  it('leaves a hello it cannot read out, never trimmed', async () => {
    const record = await link(store, home, redeemed({ kind: 'added' }, PERSON), row('box-1'));
    const port = channelRecordPort(store, home);
    port.hello('box-1', { features: ['Not A Feature'], appVersion: 'v 1' });
    await written();
    expect(store.get(record.id)).toMatchObject({ features: null, appVersion: null });
  });
});

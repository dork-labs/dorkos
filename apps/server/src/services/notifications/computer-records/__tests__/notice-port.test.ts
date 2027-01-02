/**
 * The `notice` port (step C13-3): a computer's notice is raised with the space
 * side's own words, and the one text field a computer reports, a new device's
 * label, is capped, cleaned and kept as the computer's (Security S-D, S12).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { notifications, type Db } from '@dorkos/db';
import { createTestDb } from '@dorkos/test-utils/db';
import type { ComputerRecordOf } from '@dorkos/shared/computer-records';
import { eventFanOut } from '../../../core/event-fan-out.js';
import { NotificationStore } from '../../notification-store.js';
import { NotificationService, setNotificationService } from '../../notification-service.js';
import { DEVICE_LABEL_MAX, deviceLabel, writeComputerNotice } from '../notice-port.js';

let db: Db;
let service: NotificationService;

/** A notice record the claim check passed. */
const record = (notice: ComputerRecordOf<'notice'>['notice']): ComputerRecordOf<'notice'> => ({
  kind: 'notice',
  actor: { kind: 'runtime', runtime: 'dorkos' },
  at: Date.parse('2026-12-11T12:00:00.000Z'),
  notice,
});

async function flush(): Promise<void> {
  for (let i = 0; i < 10; i += 1) await Promise.resolve();
}

const rows = () => service.list({ limit: 50, unread: false }).notifications;

beforeEach(() => {
  db = createTestDb();
  service = new NotificationService(new NotificationStore(db));
  setNotificationService(service);
  vi.spyOn(eventFanOut, 'broadcast').mockImplementation(() => {});
});

afterEach(() => {
  setNotificationService(null);
  vi.restoreAllMocks();
});

describe('a new device’s label, as a computer reports it (S-D)', () => {
  it('passes a normal label unchanged', () => {
    expect(deviceLabel('Safari on iPhone')).toBe('Safari on iPhone');
  });

  it('drops control and direction characters, then caps it', () => {
    expect(deviceLabel('Safari\u202E on\u0007 iPhone')).toBe('Safari on iPhone');
    expect([...deviceLabel('x'.repeat(200))]).toHaveLength(DEVICE_LABEL_MAX);
    expect(deviceLabel('\u200F\u0000')).toBe('A browser');
    expect(deviceLabel('Safari\u200B\u2028 on iPhone\uFEFF')).toBe('Safari on iPhone');
  });

  it('keeps the row’s label as the computer’s', async () => {
    writeComputerNotice(
      record({ notificationKind: 'web.new_device', deviceRef: 'ref-1', label: 'Safari\u202E' }),
      undefined
    );
    await flush();
    const [stored] = db.select().from(notifications).all();
    expect(JSON.parse(stored!.dataJson!)).toEqual({
      deviceRef: 'ref-1',
      label: 'Safari',
      labelFrom: 'computer',
    });
    expect(rows()[0]!.body).toBe('Safari. Not you? Pause it in Settings now.');
  });
});

describe('a Claude sign-in on a linked computer', () => {
  const signin = record({
    notificationKind: 'account.signin_review',
    accountId: 'work',
    change: 'new',
    fingerprint: '0123456789abcdef',
  });

  it('is said once for each computer that holds it, in the space’s own words', async () => {
    for (const name of ['Tide box', 'Tide box', 'Cedar box']) {
      writeComputerNotice(signin, undefined, { hostId: `dork:host:${name[0]}`, name });
      await flush();
    }
    expect(rows().map(({ title }) => title)).toEqual([
      'New Claude sign-in on Cedar box',
      'New Claude sign-in on Tide box',
    ]);
    expect(rows()[0]!.body).toBe(
      'Check it on that computer. DorkOS won’t pick it on its own until then.'
    );
  });
});

describe('a notice names an agent from the space’s directory (M4)', () => {
  it('raises the folder-rules notice with the directory’s name for the agent', async () => {
    writeComputerNotice(
      record({
        notificationKind: 'agent.folder_rules_too_long',
        agentId: '01HZY8X3K7Q4M2N6P9R5T1V0WB',
        hash: 'ab12',
      }),
      { name: 'Demo agent', path: '/agents/demo' }
    );
    await flush();
    expect(JSON.stringify(rows()[0])).toContain('Demo agent');
  });
});

describe('the shell check’s notice', () => {
  it('tells the person the check is down, and closes it when it is back', async () => {
    const since = Date.parse('2026-12-11T11:00:00.000Z');
    writeComputerNotice(
      record({ notificationKind: 'shell.check_down', phase: 'down', since, full: false }),
      undefined
    );
    writeComputerNotice(
      record({ notificationKind: 'shell.check_down', phase: 'back', since, full: false }),
      undefined
    );
    await flush();
    const shell = rows().filter((row) => row.kind === 'shell.check_down');
    expect(shell).toHaveLength(2);
    expect(shell).toContainEqual(expect.objectContaining({ outcome: 'cleared' }));
  });
});

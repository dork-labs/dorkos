/**
 * @vitest-environment node
 *
 * The agent computer's rules copies (spec `space-computer-contract` §5.6 and
 * §14, W10): life on its own steady clock from arrival, a bounded pending set
 * before `turn.start`, no copy for an ended run, renewals only upward, and
 * copies on disk written, deleted, and deleted unread at boot.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { RelayComputerFrame } from '@dorkos/shared/session-relay';
import { ComputerRules } from '../computer-rules.js';
import { RulesDisk } from '../rules-disk.js';
import { AGENT, COMPUTER, RUN, copyOf, homeKey, signed } from './rules-fixture.js';

const home = homeKey();
const OTHER_RUN = '01KJXYKJYW4N8QGQ5W4GB6YR02';

/** The real disk, with a way to wait for everything it was told to do. */
class WatchedDisk extends RulesDisk {
  private readonly work: Promise<void>[] = [];
  override write(...args: Parameters<RulesDisk['write']>): Promise<void> {
    return this.watch(super.write(...args));
  }
  override remove(...args: Parameters<RulesDisk['remove']>): Promise<void> {
    return this.watch(super.remove(...args));
  }
  /** Every write and delete so far has finished. */
  async settled(): Promise<void> {
    await Promise.all(this.work);
  }
  private watch(work: Promise<void>): Promise<void> {
    this.work.push(work);
    return work;
  }
}

let dorkHome: string;
let now: number;
let disk: WatchedDisk;
/** Agents whose runner lease has ended here (W18). */
let lapsed: Set<string>;
beforeEach(() => {
  lapsed = new Set();
  const mine = mkdtempSync(path.join(os.tmpdir(), 'computer-rules-'));
  dorkHome = mine;
  now = 5_000;
  // Its own folder, so an earlier test's late writes never land here.
  disk = new WatchedDisk(() => mine);
});
afterEach(async () => {
  // The rules never wait for the disk, so the test does: a folder still being
  // written to cannot be deleted (ENOTEMPTY).
  await disk.settled();
  rmSync(dorkHome, { recursive: true, force: true });
});

function rules(): ComputerRules {
  return new ComputerRules({
    pin: () => ({ hubKey: home.raw, computerId: COMPUTER }),
    agents: { holds: () => true },
    leases: { holds: (agentId) => !lapsed.has(agentId) },
    disk,
    steady: () => now,
  });
}

/** A run id that is a ULID, numbered. */
const runN = (n: number) => `01KJXYKJYW4N8QGQ5W4G${String(n).padStart(6, '0')}`;

describe('ComputerRules', () => {
  it('ends a copy on its own steady clock, counted from arrival', () => {
    const store = rules();
    store.bind(RUN);
    expect(store.put(signed(home.privateKey, copyOf({ lifeMs: 1_000 })))).toEqual({
      ok: true,
      version: 1,
    });
    now += 999;
    expect(store.hasValidCopy(RUN)).toBe(true);
    now += 1;
    expect(store.hasValidCopy(RUN)).toBe(false);
  });

  it('holds a copy that arrives before turn.start, and the start binds it', () => {
    const store = rules();
    expect(store.put(signed(home.privateKey, copyOf())).ok).toBe(true);
    expect(store.hasValidCopy(RUN)).toBe(true);
    store.bind(RUN);
    expect(store.hasValidCopy(RUN)).toBe(true);
    expect(store.hasValidCopy(OTHER_RUN)).toBe(false);
  });

  it('caps the pending set at 64 runs, and frees a place when a copy runs out', () => {
    const store = rules();
    for (let n = 0; n < 64; n++) {
      const runId = runN(n);
      expect(store.put(signed(home.privateKey, copyOf({ runId, lifeMs: 1_000 }))).ok).toBe(true);
    }
    const late = signed(home.privateKey, copyOf({ runId: runN(99) }));
    expect(store.put(late)).toEqual({ ok: false, refusal: 'pending_full' });
    // A bound run is never in the pending set's count.
    store.bind(runN(100));
    expect(store.put(signed(home.privateKey, copyOf({ runId: runN(100) }))).ok).toBe(true);
    now += 1_000;
    expect(store.put(late).ok).toBe(true);
    expect(store.hasValidCopy(runN(0))).toBe(false);
  });

  it('refuses a copy for an ended run, and never binds it again', () => {
    const store = rules();
    store.bind(RUN);
    store.put(signed(home.privateKey, copyOf()));
    store.end(RUN);
    expect(store.hasValidCopy(RUN)).toBe(false);
    expect(store.put(signed(home.privateKey, copyOf({ version: 2 })))).toEqual({
      ok: false,
      refusal: 'run_ended',
    });
  });

  it('takes renewals only upward, and keeps the floor after a drop', () => {
    const store = rules();
    store.bind(RUN);
    store.put(signed(home.privateKey, copyOf({ version: 2, lifeMs: 1_000 })));
    now += 900;
    store.renew([signed(home.privateKey, copyOf({ version: 1 }))]);
    now += 100;
    expect(store.hasValidCopy(RUN)).toBe(false);
    store.renew([signed(home.privateKey, copyOf({ version: 3, lifeMs: 1_000 }))]);
    expect(store.hasValidCopy(RUN)).toBe(true);
    store.drop(RUN);
    expect(store.hasValidCopy(RUN)).toBe(false);
    expect(store.put(signed(home.privateKey, copyOf({ version: 3 }))).ok).toBe(false);
    expect(store.put(signed(home.privateKey, copyOf({ version: 4 }))).ok).toBe(true);
  });

  it('takes a byte-identical resend at the same version once, its life counted again', () => {
    const store = rules();
    store.bind(RUN);
    const copy = signed(home.privateKey, copyOf({ version: 2, lifeMs: 1_000 }));
    store.put(copy);
    now += 900;
    expect(store.put(copy)).toEqual({ ok: true, version: 2 });
    now += 900;
    expect(store.hasValidCopy(RUN)).toBe(true);
    const other = signed(home.privateKey, copyOf({ version: 2, lifeMs: 2_000 }));
    expect(store.put(other)).toEqual({ ok: false, refusal: 'version' });
    // After a drop, not even the same bytes bring the copy back.
    store.drop(RUN);
    expect(store.put(copy)).toEqual({ ok: false, refusal: 'version' });
    expect(store.hasValidCopy(RUN)).toBe(false);
  });

  it('decides a background call only for an item its copy names', () => {
    const store = rules();
    store.bind(RUN);
    const background = copyOf({
      phase: 'background',
      backgroundWorkIds: ['task-1', 'task-2'],
      deadlineMs: 14_400_000,
      lifeMs: 1_000,
    });
    expect(store.put(signed(home.privateKey, background)).ok).toBe(true);
    // Valid during background work, for its own items.
    expect(store.decides(RUN, 'task-1')).toBe(true);
    expect(store.decides(RUN, 'task-2')).toBe(true);
    // Refused for an item the copy does not name, and for a call it cannot attribute.
    expect(store.decides(RUN, 'task-9')).toBe(false);
    expect(store.decides(RUN)).toBe(false);
    // It ends with its life, whatever deadlineMs says: the home stops renewing it.
    now += 1_000;
    expect(store.decides(RUN, 'task-1')).toBe(false);
  });

  it('decides nothing once the agent’s runner lease has ended here (W18)', () => {
    const store = rules();
    store.bind(RUN);
    store.put(signed(home.privateKey, copyOf()));
    expect(store.decides(RUN)).toBe(true);
    lapsed.add(AGENT);
    expect(store.decides(RUN)).toBe(false);
  });

  it('drops every copy of an agent at once, keeping each version as a floor (W18)', () => {
    const store = rules();
    store.bind(RUN);
    store.put(signed(home.privateKey, copyOf({ version: 2 })));
    store.put(signed(home.privateKey, copyOf({ runId: OTHER_RUN })));
    expect(store.holdsCopyOf(AGENT)).toBe(true);
    store.dropAgent(AGENT);
    expect(store.holdsCopyOf(AGENT)).toBe(false);
    expect(store.hasValidCopy(RUN)).toBe(false);
    expect(store.hasValidCopy(OTHER_RUN)).toBe(false);
    // The dropped copy's own bytes never bring it back.
    expect(store.put(signed(home.privateKey, copyOf({ version: 2 }))).ok).toBe(false);
  });

  it('answers not_linked before it has a pin, and keeps nothing', () => {
    const store = new ComputerRules({
      pin: () => null,
      agents: { holds: () => true },
      leases: { holds: () => true },
      disk,
      steady: () => now,
    });
    const out: RelayComputerFrame[] = [];
    const put = { op: 'rules.put' as const, ...signed(home.privateKey, copyOf()) };
    store.handle({ type: 'request', id: 'r1', request: put }, (f) => out.push(f));
    expect(out).toEqual([
      expect.objectContaining({
        type: 'error',
        error: expect.objectContaining({ code: 'not_linked' }),
      }),
    ]);
    expect(store.hasValidCopy(RUN)).toBe(false);
  });

  it('decides every call of a turn copy while it is valid', () => {
    const store = rules();
    store.bind(RUN);
    store.put(signed(home.privateKey, copyOf()));
    expect(store.decides(RUN)).toBe(true);
    expect(store.decides(RUN, 'task-1')).toBe(true);
    expect(store.decides(OTHER_RUN)).toBe(false);
  });

  it('answers a put with the version it holds, and a refusal as an error', () => {
    const store = rules();
    const out: RelayComputerFrame[] = [];
    const put = { op: 'rules.put' as const, ...signed(home.privateKey, copyOf({ version: 7 })) };
    store.handle({ type: 'request', id: 'r1', request: put }, (f) => out.push(f));
    store.handle(
      { type: 'request', id: 'r2', request: { ...put, signature: 'A'.repeat(86) } },
      (f) => out.push(f)
    );
    store.handle({ type: 'request', id: 'r3', request: { op: 'rules.drop', runId: RUN } }, (f) =>
      out.push(f)
    );
    expect(out).toEqual([
      { type: 'result', id: 'r1', ok: true, body: { runId: RUN, version: 7 } },
      expect.objectContaining({ type: 'error', id: 'r2', ok: false }),
      { type: 'result', id: 'r3', ok: true, body: { runId: RUN } },
    ]);
    expect(store.hasValidCopy(RUN)).toBe(false);
  });

  it('writes each copy owner-only, deletes it on a drop and an end', async () => {
    const store = rules();
    store.put(signed(home.privateKey, copyOf()));
    store.put(signed(home.privateKey, copyOf({ runId: OTHER_RUN })));
    await disk.settled();
    const folder = disk.folder;
    expect(readdirSync(folder).sort()).toEqual([`${RUN}.json`, `${OTHER_RUN}.json`].sort());
    expect(statSync(path.join(folder, `${RUN}.json`)).mode & 0o777).toBe(0o600);
    store.drop(RUN);
    store.end(OTHER_RUN);
    await disk.settled();
    expect(readdirSync(folder)).toEqual([]);
  });

  it('deletes every copy on disk at boot, unread: a planted one is never believed', () => {
    const folder = disk.folder;
    mkdirSync(folder, { recursive: true });
    const planted = signed(home.privateKey, copyOf());
    writeFileSync(path.join(folder, `${RUN}.json`), JSON.stringify(planted));
    disk.clearAtBoot();
    expect(existsSync(folder)).toBe(false);
    const store = rules();
    store.bind(RUN);
    expect(store.hasValidCopy(RUN)).toBe(false);
  });
});

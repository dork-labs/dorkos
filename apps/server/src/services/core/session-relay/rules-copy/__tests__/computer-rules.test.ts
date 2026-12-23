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
import { ComputerRules, RULES_PENDING_MAX } from '../computer-rules.js';
import { RULES_COPIES_DIR, RulesDisk } from '../rules-disk.js';
import { COMPUTER, RUN, copyOf, homeKey, signed } from './rules-fixture.js';

const home = homeKey();
const OTHER_RUN = '01KJXYKJYW4N8QGQ5W4GB6YR02';

let dorkHome: string;
let now: number;
let disk: RulesDisk;
beforeEach(() => {
  const mine = mkdtempSync(path.join(os.tmpdir(), 'computer-rules-'));
  dorkHome = mine;
  now = 5_000;
  // Its own folder, so an earlier test's late writes never land here.
  disk = new RulesDisk(() => mine);
});
afterEach(async () => {
  await new Promise((resolve) => setTimeout(resolve, 20));
  rmSync(dorkHome, { recursive: true, force: true });
});

function rules(): ComputerRules {
  return new ComputerRules({
    pin: () => ({ hubKey: home.raw, computerId: COMPUTER }),
    agents: { holds: () => true },
    disk,
    steady: () => now,
  });
}

/** A run id that is a ULID, numbered. */
const runN = (n: number) => `01KJXYKJYW4N8QGQ5W4G${String(n).padStart(6, '0')}`;
const settle = () => new Promise((resolve) => setTimeout(resolve, 20));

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
    for (let n = 0; n < RULES_PENDING_MAX; n++) {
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
    await settle();
    const folder = path.join(dorkHome, RULES_COPIES_DIR);
    expect(readdirSync(folder).sort()).toEqual([`${RUN}.json`, `${OTHER_RUN}.json`].sort());
    expect(statSync(path.join(folder, `${RUN}.json`)).mode & 0o777).toBe(0o600);
    store.drop(RUN);
    store.end(OTHER_RUN);
    await settle();
    expect(readdirSync(folder)).toEqual([]);
  });

  it('deletes every copy on disk at boot, unread: a planted one is never believed', () => {
    const folder = path.join(dorkHome, RULES_COPIES_DIR);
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

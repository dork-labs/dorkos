/**
 * The home's view of each runner lease (spec `space-computer-contract` §6.5,
 * §9 and L10, step W18): counted on the steady clock from the status's
 * arrival, one boot of a computer at a time, and a full length from the
 * home's start after a restart.
 */
import { describe, expect, it, vi, afterEach } from 'vitest';
import { HomeRunnerLeases, RUNNER_LEASE_VIEW_MS } from '../home-runner-leases.js';

const HOST = '01KJXYKJYW4N8QGQ5W4GB6YH01';
const OTHER_HOST = '01KJXYKJYW4N8QGQ5W4GB6YH02';
const AGENT = '01KJXYKJYW4N8QGQ5W4GB6YA01';
const BOOT = '01KJXYKJYW4N8QGQ5W4GB6YB01';
const NEXT_BOOT = '01KJXYKJYW4N8QGQ5W4GB6YB02';

function home(at = 1_000) {
  const t = { now: at };
  return { t, leases: new HomeRunnerLeases(() => t.now) };
}

afterEach(() => vi.useRealTimers());

describe('HomeRunnerLeases', () => {
  it('counts a grant its life and the silence timeout from the arrival, and not 1 ms more', () => {
    const { t, leases } = home();
    expect(leases.grant(HOST, AGENT, BOOT)).toBe(300_000);
    t.now += 300_000 + 90_000 - 1;
    expect(leases.out(HOST, AGENT)).toBe(true);
    t.now += 1;
    expect(leases.out(HOST, AGENT)).toBe(false);
  });

  it('is moved by no wall-clock jump (L10)', () => {
    vi.useFakeTimers({ now: 1_700_000_000_000, toFake: ['Date'] });
    const { t, leases } = home();
    leases.grant(HOST, AGENT, BOOT);
    vi.setSystemTime(1_700_000_000_000 + 3_600_000);
    expect(leases.out(HOST, AGENT)).toBe(true);
    expect(leases.leftMs(HOST, AGENT)).toBe(300_000);
    vi.setSystemTime(1_700_000_000_000 - 3_600_000);
    t.now += RUNNER_LEASE_VIEW_MS;
    expect(leases.out(HOST, AGENT)).toBe(false);
  });

  it('gives a new boot the lease only once the old boot’s view has ended (C2)', () => {
    const { t, leases } = home();
    leases.grant(HOST, AGENT, BOOT);
    t.now += RUNNER_LEASE_VIEW_MS - 1;
    expect(leases.mayGrant(HOST, AGENT, NEXT_BOOT)).toBe(false);
    expect(leases.grant(HOST, AGENT, NEXT_BOOT)).toBeNull();
    // The refused boot neither shortened nor took over the old one's view.
    expect(leases.grantedTo(HOST, AGENT, BOOT)).toBe(true);
    t.now += 1;
    expect(leases.grant(HOST, AGENT, NEXT_BOOT)).toBe(300_000);
    expect(leases.grantedTo(HOST, AGENT, NEXT_BOOT)).toBe(true);
  });

  it('says how long the computer’s own lease can still last, without the silence timeout', () => {
    const { t, leases } = home();
    expect(leases.leftMs(HOST, AGENT)).toBe(0);
    leases.grant(HOST, AGENT, BOOT);
    t.now += 100_000.5;
    expect(leases.leftMs(HOST, AGENT)).toBe(199_999);
    t.now += 200_000;
    expect(leases.leftMs(HOST, AGENT)).toBe(0);
    expect(leases.out(HOST, AGENT)).toBe(true);
  });

  it('counts a lease from before a restart one full length from this start', () => {
    const { t, leases } = home(5_000);
    leases.ensureAfterBoot(HOST, AGENT, BOOT);
    // Nothing is signed on the strength of it, and no early end trusts it.
    expect(leases.leftMs(HOST, AGENT)).toBe(0);
    expect(leases.grantedTo(HOST, AGENT, BOOT)).toBe(false);
    expect(leases.mayGrant(HOST, AGENT, NEXT_BOOT)).toBe(false);
    t.now = RUNNER_LEASE_VIEW_MS - 1;
    expect(leases.out(HOST, AGENT)).toBe(true);
    t.now += 1;
    expect(leases.out(HOST, AGENT)).toBe(false);
  });

  it('holds a restored lease with no known boot against every boot (C10)', () => {
    const { leases } = home();
    leases.ensureAfterBoot(HOST, AGENT, null);
    expect(leases.mayGrant(HOST, AGENT, BOOT)).toBe(false);
  });

  it('renews a restored lease to the same boot at once, as its own grant again', () => {
    const { leases } = home();
    leases.ensureAfterBoot(HOST, AGENT, BOOT);
    expect(leases.grant(HOST, AGENT, BOOT)).toBe(300_000);
    expect(leases.grantedTo(HOST, AGENT, BOOT)).toBe(true);
    // A late restore never takes a real grant back to a restored one.
    leases.ensureAfterBoot(HOST, AGENT, null);
    expect(leases.grantedTo(HOST, AGENT, BOOT)).toBe(true);
  });

  it('keeps each computer’s lease of an agent apart', () => {
    const { leases } = home();
    leases.grant(HOST, AGENT, BOOT);
    expect(leases.out(OTHER_HOST, AGENT)).toBe(false);
    leases.end(OTHER_HOST, AGENT);
    expect(leases.out(HOST, AGENT)).toBe(true);
    leases.end(HOST, AGENT);
    expect(leases.out(HOST, AGENT)).toBe(false);
  });
});

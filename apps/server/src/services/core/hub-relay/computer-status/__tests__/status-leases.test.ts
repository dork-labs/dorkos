/**
 * Runner leases in the status answer (spec `space-computer-contract` §9, step
 * W18; Security's C5): only under `runner.lease`, only for the live
 * connection, granted before anything that signs a copy hears of the status,
 * and never when the grant could not be written.
 */
import { describe, expect, it } from 'vitest';
import type { ComputerStatusCall } from '@dorkos/shared/wire/status';
import { HubRelayRegistry, type ChannelEnd } from '../../hub-relay-registry.js';
import { HomeComputers, type StatusLink } from '../home-computers.js';

const BOOT = '01KJXYKJYW4N8QGQ5W4GB6YB01';
const OTHER_BOOT = '01KJXYKJYW4N8QGQ5W4GB6YB02';
const AGENT = '01KJXYKJYW4N8QGQ5W4GB6YA01';
const STATUS = ['computer.status', 'computer.status.runs'];
const LEASED = [...STATUS, 'runner.lease'];
const GRANT = { agentId: AGENT, lifeMs: 300_000 };

const statusOf = (bootId: string, held?: string[]) =>
  ({
    op: 'computer.status',
    runs: {
      bootId,
      bootKey: (bootId === BOOT ? 'k' : 'q').repeat(43),
      held: [],
      owed: [],
      owedMore: false,
      chats: [],
      facts: [],
      factsMore: false,
      asks: [],
      runtimes: [],
      outboxFull: false,
    },
    ...(held ? { leases: { held, more: false } } : {}),
  }) as ComputerStatusCall;

/** A home whose lease source logs what it is asked. */
function homeWith(source: (computerId: string, bootId: string) => (typeof GRANT)[]) {
  const now = { at: 1_000 };
  const registry = new HubRelayRegistry<ChannelEnd>(() => now.at);
  const home = new HomeComputers(registry, { steady: () => now.at, wall: () => now.at });
  const asked: [string, string][] = [];
  home.setLeases((computerId, bootId) => {
    asked.push([computerId, bootId]);
    return source(computerId, bootId);
  });
  const dial = (agreed: string[]) => {
    const end: ChannelEnd = { computerId: 'cmp-otter', connected: true, close: () => undefined };
    const link: StatusLink = {
      reportsRuns: true,
      reportsRefusals: false,
      bootId: null,
      bootKeyDigest: null,
      statusAt: null,
      hello: { features: agreed, appVersion: '0.160.0' },
      agreed,
    };
    registry.noteLink(end, link);
    registry.notePending(end);
    registry.proved(end);
    let n = 0;
    return (call: ComputerStatusCall) =>
      home.takeStatus(end, link, `01KJXYKJYW4N8QGQ5W4GB6YS0${++n}`, call);
  };
  return { home, asked, dial };
}

describe('runner leases in the status answer', () => {
  it('go to the live connection’s boot, under runner.lease', () => {
    const { asked, dial } = homeWith(() => [GRANT]);
    const outcome = dial(LEASED)(statusOf(BOOT, []));
    expect(outcome.kind === 'answer' && outcome.body.leases).toEqual([GRANT]);
    expect(asked).toEqual([['cmp-otter', BOOT]]);
  });

  it('are never asked for, nor named, without the feature', () => {
    const { asked, dial } = homeWith(() => [GRANT]);
    const send = dial(STATUS);
    const outcome = send(statusOf(BOOT));
    expect(outcome.kind === 'answer' && 'leases' in outcome.body).toBe(false);
    // A status that names leases outside the agreement is refused as that.
    expect(send(statusOf(BOOT, [AGENT])).kind).toBe('protocol');
    expect(asked).toEqual([]);
  });

  it('never go to a second copy while the first is heard', () => {
    const { asked, dial } = homeWith(() => [GRANT]);
    dial(LEASED)(statusOf(BOOT, []));
    expect(dial(LEASED)(statusOf(OTHER_BOOT, [])).kind).toBe('refused');
    expect(asked).toEqual([['cmp-otter', BOOT]]);
  });

  it('are granted before a report’s listeners hear of it and before copies are renewed', () => {
    const order: string[] = [];
    const { home, dial } = homeWith(() => {
      order.push('leases');
      return [GRANT];
    });
    home.onReport(() => order.push('listener'));
    home.setRenewals(() => {
      order.push('renewals');
      return [];
    });
    dial([...LEASED, 'rules.copy'])(statusOf(BOOT, []));
    expect(order).toEqual(['leases', 'listener', 'renewals']);
  });

  it('are none when the grant could not be written, and the status is still answered', () => {
    const { dial } = homeWith(() => {
      throw new Error('disk full');
    });
    const outcome = dial(LEASED)(statusOf(BOOT, []));
    expect(outcome.kind === 'answer' && 'leases' in outcome.body).toBe(false);
  });

  it('put the work a computer stopped at a lease’s end on its record, once per status', () => {
    const { home, dial } = homeWith(() => []);
    const written: unknown[] = [];
    home.setRecord({
      seen: () => undefined,
      hello: () => undefined,
      duplicate: () => undefined,
      refused: () => undefined,
      leaseEnded: (computerId, ended) => written.push([computerId, ended]),
    });
    const ended = [{ why: 'slept' as const, chats: 2, since: '2026-12-20T10:00:00.000Z' }];
    const send = dial(LEASED);
    send({ ...statusOf(BOOT), leases: { held: [], more: false, ended } });
    send(statusOf(BOOT, []));
    expect(written).toEqual([['cmp-otter', ended]]);
  });

  it('keeps the leases the computer named with the report they came in', () => {
    const { home, dial } = homeWith(() => []);
    const send = dial(LEASED);
    send(statusOf(BOOT, [AGENT]));
    expect([...home.reports.latest('cmp-otter')!.leasesHeld]).toEqual([AGENT]);
    send(statusOf(BOOT));
    expect(home.reports.latest('cmp-otter')!.leasesHeld.size).toBe(0);
  });
});

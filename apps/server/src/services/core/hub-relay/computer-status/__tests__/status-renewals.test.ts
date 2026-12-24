/**
 * Renewals in the status answer (spec `space-computer-contract` §5.6 and
 * §5.9, W10): only on a connection that agreed `rules.copy`, only while the
 * computer is present, at most 24.
 */
import { describe, expect, it } from 'vitest';
import type { ComputerStatusCall } from '@dorkos/shared/wire/status';
import { HubRelayRegistry, type ChannelEnd } from '../../hub-relay-registry.js';
import { HomeComputers, type StatusLink } from '../home-computers.js';

const BOOT = '01KJXYKJYW4N8QGQ5W4GB6YB01';
const RENEWAL = { runId: BOOT, copy: 'dorkos-agent-rules/v1\n{}', signature: 'A'.repeat(86) };
const CALL = {
  op: 'computer.status',
  runs: {
    bootId: BOOT,
    bootKey: 'k'.repeat(43),
    held: [],
    owed: [],
    owedMore: false,
    chats: [],
    facts: [],
    factsMore: false,
    asks: [],
    runtimes: [],
  },
} as unknown as ComputerStatusCall;

/** A home with one proved connection, and the answer to its first status. */
function statusWith(agreed: string[], renewals = () => Array(30).fill(RENEWAL)) {
  let now = 1_000;
  const registry = new HubRelayRegistry<ChannelEnd>(() => now);
  const home = new HomeComputers(registry, { steady: () => now, wall: () => now });
  home.setRenewals(renewals);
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
  now += 1;
  return home.takeStatus(end, link, '01KJXYKJYW4N8QGQ5W4GB6YS01', CALL);
}

describe('renewals in the status answer', () => {
  it('ride under rules.copy, capped at 24', () => {
    const outcome = statusWith(['computer.status', 'computer.status.runs', 'rules.copy']);
    expect(outcome.kind).toBe('answer');
    if (outcome.kind !== 'answer') return;
    expect(outcome.body.renewals).toHaveLength(24);
  });

  it('never ride without rules.copy, nor when there are none', () => {
    const without = statusWith(['computer.status', 'computer.status.runs']);
    expect(without.kind === 'answer' && without.body.renewals).toBe(undefined);
    const none = statusWith(['computer.status', 'computer.status.runs', 'rules.copy'], () => []);
    expect(none.kind === 'answer' && 'renewals' in none.body).toBe(false);
  });
});

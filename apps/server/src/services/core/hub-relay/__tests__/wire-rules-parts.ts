/**
 * The rules copy's pieces the wire suite runs on (spec
 * `space-computer-contract` §5.6, step W10): the home's real `HomeRules` on
 * its `HomeComputers`' steady clock, renewed in that home's status answers,
 * with an in-memory version source standing in for the run's row; and a
 * computer's real `ComputerRules`, pinned to the suite's home key, on the
 * case's clock, behind the fake computer that takes turn starts (W15,
 * `wire-turns-parts.ts`).
 *
 * A forged copy is signed here, with the home's key or a stranger's, and sent
 * as is, past both the home's signer and its frame check, so the computer's
 * own checks are what refuse it.
 */
import { sign, type KeyObject } from 'node:crypto';
import {
  encodeRulesCopy,
  parseRulesAnswer,
  type RulesCopy,
  type RulesPut,
} from '@dorkos/shared/wire/rules';
import type {
  WireHomeState,
  WireRulesChannel,
  WireRulesComputer,
  WireRulesHome,
  WireRulesResult,
} from '@dorkos/test-utils/wire-conformance';
import { ComputerRules } from '../../session-relay/rules-copy/computer-rules.js';
import { AGENT, RULES } from '../../session-relay/rules-copy/__tests__/rules-fixture.js';
import type { HomeComputers } from '../computer-status/home-computers.js';
import { HomeRules, type RulesChannel } from '../rules-copy/home-rules.js';
import type { RulesCopyRun } from '../rules-copy/rules-signer.js';
import { FakeTurnComputer, sendTurnControl, sendTurnStart } from './wire-turns-parts.js';

const SESSION = '0b4b1a2c-3d4e-4f50-8a6b-7c8d9e0f1a2b';

/** A run's copy fields; `oversize` names enough background work to pass the 12 KiB cap. */
function runOf(computerId: string, runId: string, oversize = false): RulesCopyRun {
  const run = { computerId, agentId: AGENT, runId, sessionId: SESSION };
  return oversize
    ? {
        ...run,
        phase: 'background',
        deadlineMs: 1,
        backgroundWorkIds: Array.from({ length: 64 }, () => 'w'.repeat(200)),
      }
    : { ...run, phase: 'turn' };
}

/** The keys a suite's ends hold. */
export interface WireRulesKeys {
  /** The home's key, which the computer's pin names. */
  readonly home: KeyObject;
  /** A key the computer never pinned. */
  readonly stranger: KeyObject;
  /** The home key's public half, as the computer's pin holds it. */
  readonly pinned: string;
  /** The computer's channel id, as its pin names it. */
  readonly computerId: string;
}

/**
 * The two rules parts of the suite.
 *
 * @param keys - The suite's keys and the computer's id.
 * @param homeOf - The real home behind a case's state.
 */
export function rulesParts(keys: WireRulesKeys, homeOf: (state: WireHomeState) => HomeComputers) {
  const rulesHome = (state: WireHomeState): WireRulesHome => {
    const home = homeOf(state);
    const versions = new Map<string, number>();
    const rules = new HomeRules(
      {
        builder: { rules: () => RULES },
        versions: {
          next: (runId) => {
            const version = (versions.get(runId) ?? 0) + 1;
            versions.set(runId, version);
            return version;
          },
        },
        lease: { leftMs: () => 300_000 },
        sign: (data) => sign(null, data, keys.home),
      },
      () => home.clock.steady()
    );
    home.setRenewals((computerId) => rules.renewalsFor(computerId));
    return {
      put: (channel, runId, options = {}) => {
        const run = runOf(channel.computerId, runId, options.oversize);
        // A background copy is signed only at its turn's end, so the oversize one goes through it.
        if (run.phase === 'background') {
          const backgroundWorkIds = run.backgroundWorkIds ?? [];
          return rules.endTurn(channel as RulesChannel, run, { backgroundWorkIds });
        }
        return rules.putRules(channel as RulesChannel, run, options.lifeMs);
      },
      drop: (channel, runId) => rules.dropRules(channel as RulesChannel, runId),
      send: (channel, forge) => sendForged(channel, forge, keys),
      start: (channel, runId) => sendTurnStart(channel, runId),
      control: (channel, request) => sendTurnControl(channel, request),
    };
  };
  const rulesComputer = (now: (() => number) | undefined): WireRulesComputer =>
    new FakeTurnComputer(
      new ComputerRules({
        pin: () => ({ hubKey: keys.pinned, computerId: keys.computerId }),
        agents: { holds: (agentId) => agentId === AGENT },
        leases: { holds: (agentId) => agentId === AGENT },
        // Edge: the disk is never read, so the suite keeps nothing there.
        disk: { write: async () => undefined, remove: async () => undefined },
        ...(now ? { steady: now } : {}),
      })
    );
  return { rulesHome, rulesComputer };
}

/** Sign a forged copy and send it as is: no cap and no frame check on the way out. */
async function sendForged(
  channel: WireRulesChannel,
  forge: Parameters<WireRulesHome['send']>[1],
  keys: WireRulesKeys
): Promise<WireRulesResult> {
  const copy: RulesCopy = {
    ...runOf(forge.computerId ?? channel.computerId, forge.runId, forge.oversize),
    version: forge.version,
    lifeMs: forge.lifeMs ?? 60_000,
    rules: RULES,
  } as RulesCopy;
  const bytes = encodeRulesCopy(copy as never);
  const request: RulesPut = {
    op: 'rules.put',
    runId: forge.runId,
    copy: new TextDecoder().decode(bytes),
    signature: sign(null, bytes, forge.stranger ? keys.stranger : keys.home).toString('base64url'),
  };
  const answer = await channel.sendControl(
    ['rules.copy'],
    (id) => JSON.stringify({ type: 'request', id, request }),
    (body) => parseRulesAnswer(request, body)
  );
  if (!answer.ok) return answer;
  return { ok: true, version: (answer.body as { version?: number }).version };
}

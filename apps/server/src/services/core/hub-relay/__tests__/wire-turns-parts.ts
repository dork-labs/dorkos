/**
 * The turn start's pieces the wire suite runs on (spec
 * `space-computer-contract` §5.2, step W15): the home's whole `turn.start`
 * for a run, and the fake computer that takes it after its rules copy.
 *
 * The fake computer is the spec's own stand-in until the computer entry
 * takes starts (W20). It holds the rule that makes a repeated start safe: it
 * keeps every run it accepted in this process and answers `already_held` to
 * any of them. It answers `rules_missing` when the computer's rules copies
 * (W10's `ComputerRules`, which checks a copy's life, run and version) hold
 * no valid copy for the run, and binds the copy to the run when it accepts.
 */
import type { RelayComputerFrame } from '@dorkos/shared/session-relay';
import type { TurnStartAnswer } from '@dorkos/shared/turn-port';
import type { RulesRequestFrame, SignedRulesCopy } from '@dorkos/shared/wire/rules';
import {
  encodeTurnStartFrame,
  parseTurnStartAnswer,
  type TurnStartFrame,
  type TurnStartRun,
} from '@dorkos/shared/wire/turns';
import type {
  WireRulesChannel,
  WireRulesComputer,
  WireRulesHome,
} from '@dorkos/test-utils/wire-conformance';
import type { ComputerRules } from '../../session-relay/rules-copy/computer-rules.js';
import { AGENT } from '../../session-relay/rules-copy/__tests__/rules-fixture.js';

const SESSION = '0b4b1a2c-3d4e-4f50-8a6b-7c8d9e0f1a2b';

/** A start the home sent, and the computer's answer. */
type TurnStartSent = Awaited<ReturnType<WireRulesHome['start']>>;

/** The whole start the home sends for a run. */
export function turnStartOf(runId: string): TurnStartRun {
  return {
    op: 'turn.start',
    run: {
      runId,
      attempt: 1,
      sessionId: SESSION,
      agentId: AGENT,
      cwd: '/computer/agents/agent-1',
      content: 'Summarise the open pull requests.',
      origin: { kind: 'resume' },
      wireOrigin: 'chat',
      tier: 'owner',
      systemPromptAppend: 'Follow the room conventions.',
    },
    promptFacts: { tasksEnabled: true, relayEnabled: false, memoryBenched: false },
    blocks: { unmarkedTurnClause: 'carries no outsider mark' },
  };
}

/**
 * Send a run's whole start on the home's control lane.
 *
 * @param channel - The live connection's control lane.
 * @param runId - The run.
 */
export async function sendTurnStart(
  channel: WireRulesChannel,
  runId: string
): Promise<TurnStartSent> {
  const sent = turnStartOf(runId);
  const answer = await channel.sendControl(
    ['turn.start', 'turn.start.run'],
    (id) => encodeTurnStartFrame(id, sent),
    parseTurnStartAnswer
  );
  return { sent, answer };
}

/** A computer process's rules copies, and the starts it takes after them. */
export class FakeTurnComputer implements WireRulesComputer {
  private readonly held = new Set<string>();
  private readonly accepted: TurnStartRun[] = [];

  /** @param rules - This process's real rules copies. */
  constructor(private readonly rules: ComputerRules) {}

  features(): readonly string[] {
    return [...this.rules.features(), 'turn.start', 'turn.start.run'];
  }

  handle(
    frame: RulesRequestFrame | TurnStartFrame,
    emit: (frame: RelayComputerFrame) => void
  ): void {
    if (frame.request.op !== 'turn.start') {
      this.rules.handle(frame as RulesRequestFrame, emit);
      return;
    }
    emit({ type: 'result', id: frame.id, ok: true, body: this.start(frame.request) });
  }

  renew(renewals: readonly SignedRulesCopy[]): void {
    this.rules.renew(renewals);
  }

  bind(runId: string): void {
    this.rules.bind(runId);
  }

  hasValidCopy(runId: string): boolean {
    return this.rules.hasValidCopy(runId);
  }

  started(): readonly TurnStartRun[] {
    return this.accepted;
  }

  private start(request: TurnStartRun): TurnStartAnswer {
    const { runId } = request.run;
    if (this.held.has(runId)) return { refused: 'already_held' };
    if (!this.rules.hasValidCopy(runId)) return { refused: 'rules_missing' };
    this.rules.bind(runId);
    this.held.add(runId);
    this.accepted.push(request);
    return { accepted: true };
  }
}

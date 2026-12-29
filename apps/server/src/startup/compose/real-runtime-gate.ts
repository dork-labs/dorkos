/**
 * The one gate that keeps real runtimes (Claude Code, Codex, OpenCode, Doe)
 * off a computer entry whose home is over the wire (spec
 * `space-computer-contract` §5.6, step W20). Nothing but the constant below
 * lifts it: no setting, no environment variable, and no port being filled.
 *
 * It stands at every way in: the entry does not start with such a runtime, the
 * turn taker refuses a start or a command before the run is held, no send gets
 * a rules object, and a turn the runtime opens by itself is ended, held by
 * nothing.
 *
 * @module startup/compose/real-runtime-gate
 */
import type { AgentRuntime } from '@dorkos/shared/agent-runtime';
import type { RunFact } from '@dorkos/shared/turn-port';
import type { ComputerSpacePorts } from '../../computer-entry.js';
import { logger } from '../../lib/logger.js';

/**
 * Whether a real runtime may run turns for a home over the wire.
 *
 * It turns true only when every condition listed for step W20 is in. The change
 * that turns it lists the proof of each and goes to Security, even when it is
 * that change's only line.
 */
const REAL_RUNTIMES_RUN_OVER_THE_WIRE: boolean = false;

/** The runtimes that may run while it is false: the test runtime, which runs no agent. */
const ALLOWED_RUNTIMES: ReadonlySet<string> = new Set(['test-mode']);

/**
 * Why no turn may run here, or `undefined` when one may.
 *
 * @param runtimes - The runtimes this computer runs.
 */
export function realRuntimeRefusal(runtimes: readonly { type: string }[]): string | undefined {
  if (REAL_RUNTIMES_RUN_OVER_THE_WIRE) return undefined;
  const refused = runtimes.map(({ type }) => type).filter((type) => !ALLOWED_RUNTIMES.has(type));
  if (refused.length === 0) return undefined;
  return `An agent computer can’t run ${refused.join(', ')} for its home yet. This version runs no real agents over the link.`;
}

/**
 * Hold the ports to the gate, for the ways in that pass no `turn.start`.
 *
 * @param ports - The rules port every send is built by, and the facts a turn reports its start to.
 * @param runtimes - The runtimes this computer runs now.
 * @param chatKeyOf - The id a chat is kept under here.
 */
export function gateRuntimeTurns(
  { rules, facts }: Pick<ComputerSpacePorts, 'rules' | 'facts'>,
  runtimes: () => readonly Pick<AgentRuntime, 'type' | 'endSessionsWhere'>[],
  chatKeyOf: (sessionId: string) => string
): Pick<ComputerSpacePorts, 'rules' | 'facts'> {
  /** The turns refused after their runtime opened them: nothing they report is a run's. */
  const refused = new Set<string>();
  const refuse = (fact: Extract<RunFact, { kind: 'started' }>, why: string): never => {
    refused.add(fact.runId);
    logger.error('[real-runtime-gate] a runtime opened a turn it may not run; ending it', {
      runtime: fact.runtime,
    });
    const chat = chatKeyOf(fact.sessionId);
    for (const runtime of runtimes()) {
      if (runtime.type !== fact.runtime) continue;
      void runtime
        .endSessionsWhere(({ sessionId }) => chatKeyOf(sessionId) === chat)
        .catch((error: unknown) =>
          logger.error('[real-runtime-gate] a refused turn’s chat could not be ended', {
            error: error instanceof Error ? error.message : String(error),
          })
        );
    }
    throw new Error(why);
  };
  return {
    rules: {
      ...rules,
      build: (send) => {
        const why = realRuntimeRefusal(runtimes());
        if (why) throw new Error(why);
        return rules.build(send);
      },
    },
    facts: {
      ...facts,
      report: (fact) => {
        if ('runId' in fact && refused.has(fact.runId)) return;
        const why = fact.kind === 'started' && realRuntimeRefusal([{ type: fact.runtime }]);
        if (why) refuse(fact, why);
        facts.report(fact);
      },
    },
  };
}

/**
 * A {@link Box}'s turns taken by the real turn taker and held runs (step W20),
 * on a disk a case can fill. The runtime is a stand-in whose turn ends at once.
 */
import { setImmediate as realTick } from 'node:timers/promises';
import type { RelayComputerFrame } from '@dorkos/shared/session-relay';
import type { TurnStartRequest } from '@dorkos/shared/turn-port';
import type { TurnRequestFrame, WireRunFact } from '@dorkos/shared/wire/turns';
import type { ComputerRules } from '../../../services/core/session-relay/rules-copy/computer-rules.js';
import { HeldTurns } from '../../../services/core/session-relay/wire-clients/held-turns.js';
import { StartPrompts } from '../../../services/core/session-relay/wire-clients/start-prompts.js';
import { TurnTaker } from '../../../services/core/session-relay/wire-clients/turn-taker.js';

/** The real turn taker, and what reached it. */
export class BoxTaker {
  /** While true, no start can be saved here. */
  diskFull = false;
  /** Every start taken here, by run, oldest first. */
  readonly tried: string[] = [];
  /** Every run whose words reached the runtime. */
  readonly ran: string[] = [];
  readonly turns: HeldTurns;
  readonly taker: TurnTaker;
  private readonly saved = new Set<string>();
  private sending: Promise<unknown> = Promise.resolve();

  /**
   * Compose the taker.
   *
   * @param rules - The computer's rules copies.
   * @param send - Send one fact to the home.
   */
  constructor(rules: ComputerRules, send: (fact: WireRunFact) => Promise<unknown>) {
    const chatKeyOf = (id: string) => id;
    this.turns = new HeldTurns({
      rules,
      report: (reported) => {
        const fact = reported as WireRunFact;
        if (this.diskFull) throw new Error('database or disk is full');
        this.saved.add(`${fact.runId} ${fact.kind}`);
        this.sending = this.sending
          .then(() => send(fact))
          .then(() => this.turns.answered({ kind: 'fact', runId: fact.runId, body: fact }));
      },
      saved: (runId, kind) => this.saved.has(`${runId} ${kind}`),
      chatKeyOf,
      marksOwed: () => false,
      lost: () => {},
    });
    this.taker = new TurnTaker(
      {
        face: () => ({
          start: async (request) => {
            this.tried.push(request.runId);
            void this.run(request);
            return { accepted: true };
          },
          stop: async () => undefined,
          withdraw: () => false,
        }),
        runtimes: () => [],
        refusal: () => undefined,
        listProcesses: (roots) => roots,
        endProcesses: async () => true,
        asksOf: () => [],
        cwdOf: () => undefined,
        chatKeyOf,
      },
      { rules, turns: this.turns, prompts: new StartPrompts(), askStop: () => undefined }
    );
  }

  /** Serve one turn request. */
  take(frame: TurnRequestFrame, emit: (frame: RelayComputerFrame) => void): void {
    this.taker.handle(frame, emit);
  }

  /** One turn as the dispatcher runs it: its start is saved first, and its words go only then. */
  private async run({ runId, sessionId }: TurnStartRequest): Promise<void> {
    await realTick();
    const runtime = 'claude-code';
    try {
      const started = { kind: 'started', runId, sessionId, runtime, runtimeTurnRef: 1 } as const;
      this.turns.report({ ...started, openedBy: 'caller' });
    } catch {
      this.turns.startNotSaved(runId);
      return;
    }
    this.ran.push(runId);
    this.turns.report({ kind: 'delivered', runId });
    this.turns.report({ kind: 'ended', runId, ending: 'completed' });
  }
}

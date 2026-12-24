/** One existing OpenCode active turn's live policy and tool lifetime. */
import { chosenModeOfTurn } from '../../shared/policy/turn-chosen-mode.js';
import { effectiveApprovalMode } from '../messaging/approvals.js';
import { OPENCODE_CAPABILITIES } from '../runtime-constants.js';
import type { RuntimeToolTurnFacts } from '../../../core/connections-lease/index.js';
import type { CapabilityHoldSession } from '../../../core/capabilities/capability-approval-hold.js';
import { hostTurnEvent, type OpenCodeHostEvent } from './host-events.js';
import type { OpenCodeTurnOptions } from '../messaging/turn-options.js';
import { endToolsOnLeaseLoss } from '../../connectors/open-connector-turn.js';

/** Transient host delivery into the existing wire queue, not another reader. */
export class OpenCodeToolTurnContext {
  private delivery: ((event: OpenCodeHostEvent) => void) | undefined;
  private readonly lifetime = new AbortController();
  private readonly signal: AbortSignal;
  private readonly session: CapabilityHoldSession = {
    eventQueue: [],
    eventQueueNotify: () => {
      const events = this.session.eventQueue.splice(0);
      if (!this.isCurrent() || this.signal.aborted) return;
      for (const event of events) this.delivery?.(hostTurnEvent(event));
    },
  };

  /** Bind the exact owner and a fresh native-policy reader, not prepared settings. */
  constructor(
    private readonly isCurrent: () => boolean,
    private readonly readMode: () => string | undefined,
    private readonly turn:
      Pick<OpenCodeTurnOptions, 'permissionCeiling' | 'unattended' | 'runId'> | undefined,
    signal: AbortSignal,
    /** The chat the turn runs in, so its rules object can be read; absent in some tests. */
    private readonly sessionId?: string
  ) {
    this.signal = AbortSignal.any([signal, this.lifetime.signal]);
  }

  /** Enable host delivery only after registration and the native queue are ready. */
  attach(delivery: (event: OpenCodeHostEvent) => void): void {
    if (!this.signal.aborted) this.delivery = delivery;
  }

  /** Read the same current mode source the native approval coordinator uses. */
  read(): RuntimeToolTurnFacts | undefined {
    if (!this.delivery || !this.isCurrent() || this.signal.aborted) return undefined;
    const mode = this.readMode();
    // From the turn's rules object; with none, the call is refused.
    const chosen = chosenModeOfTurn(OPENCODE_CAPABILITIES.permissionModes, mode, {
      sessionId: this.sessionId,
      runId: this.turn?.runId,
      ceiling: this.turn?.permissionCeiling,
    });
    if (chosen === undefined) return undefined;
    return {
      effectiveMode: effectiveApprovalMode(mode, this.turn?.permissionCeiling),
      chosenMode: chosen.chosenMode,
      // OpenCode declares no person-only Never ask selector; Full is distinct.
      neverAsks: false,
      // Nobody to answer: a scheduled run or an event's turn (C10-5b).
      unattended: this.turn?.unattended === true,
      session: this.session,
      signal: this.signal,
    };
  }

  /** Retire holds synchronously, independently of a paused stream's final drain. */
  close(): void {
    this.delivery = undefined;
    this.lifetime.abort();
    this.session.eventQueue.splice(0);
  }

  /** The binding's lease was lost mid-turn: end the tools, so a held call ends (C10-5c). */
  readonly leaseLost = endToolsOnLeaseLoss('[OpenCodeRuntime]', () => this.close());
}

/**
 * What an agent computer does with its home's `agent.pause`, `agent.resume`
 * and `config.changed` (spec `space-computer-contract` §5.8; step W19). The
 * computer entry hands these frames here from its turns handler (W20).
 *
 * - **Pause.** The computer face's `pause` holds the agent and stops its runs
 *   here, and only then is `paused: true` answered: the answer is the
 *   acknowledgement a stricter change needs (§5.6). The agent's name and home
 *   come from its synced facts. An agent with no facts here is paused all the
 *   same, with no home, so the pause set's "a folder it cannot name is held
 *   while any pause is in force" holds its turns (fail closed).
 * - **Order.** Each pause or resume carries an `orderId` the home mints in
 *   order. One no later than the last applied for that agent is answered with
 *   the agent's state now and applies nothing: a resend after a drop is applied
 *   once (D11), and a late resume never undoes a newer pause (Security, W19
 *   condition 8).
 * - **Config.** The view, already parsed strictly, is applied over this
 *   computer's own `runtimes` section, key by key: no account row is added,
 *   removed or rewritten, and the default account is set only to an id this
 *   computer has registered. A view is applied only when its version is
 *   higher than the last applied, or its home boot is new: a resend applies
 *   nothing (D11), and a late older view never undoes a newer one.
 *
 * @module services/core/session-relay/wire-clients/pause-config-served
 */
import type { RelayComputerFrame, RelayError } from '@dorkos/shared/session-relay';
import type {
  AgentPauseAnswer,
  ComputerConfigView,
  PauseConfigFrame,
} from '@dorkos/shared/wire/pause-config';
import { logger } from '../../../../lib/logger.js';
import type { ConfigReadWriter } from '../../config-port.js';

/** One paused agent, as the computer face's pause set takes it (C17's `PauseEntry`). */
export interface ComputerPauseEntry {
  agentId: string;
  name: string;
  pausedAt: string;
  home: string;
}

/** What serving pause, resume and the config notice needs from the computer. */
export interface PauseConfigServedDeps {
  /** The computer face's `pause`: hold the agent and stop its runs here. */
  pause(entry: ComputerPauseEntry, runIds: string[]): Promise<unknown> | unknown;
  /** The computer face's `resume`. */
  resume(agentId: string): void;
  /** The agent's synced facts: its name and its home here, or `undefined` when none are. */
  agent(agentId: string): { name: string; home: string } | undefined;
  /** The runs this computer holds for the agent. */
  runsOf(agentId: string): readonly string[];
  /** Apply a config view over this computer's own config. */
  applyConfig(view: ComputerConfigView): void;
  /** The clock; injectable for tests. */
  now?: () => Date;
}

/** The name a refusal gives an agent this computer has no facts for. */
const UNNAMED_AGENT = 'This agent';

/** A pause, a resume or a config view this computer could not apply. */
const NOT_APPLIED: RelayError = {
  status: 500,
  code: 'internal',
  message: 'This computer could not apply the change.',
};

/** Serves one computer's pause, resume and config notice, keeping the order of each. */
export class PauseConfigServed {
  /** Per agent, the last order applied and the state it left. */
  private readonly applied = new Map<string, { orderId: string; paused: boolean }>();
  /** The last view applied: its version and the home boot that sent it. */
  private config: { version: number; homeBootId: string } | undefined;

  /**
   * Serve over the computer's face, facts and config.
   *
   * @param deps - What the computer gives it.
   */
  constructor(private readonly deps: PauseConfigServedDeps) {}

  /**
   * Serve one frame and answer it on `emit`.
   *
   * @param frame - The request, parsed strictly by the routing.
   * @param emit - Send the answer to the home.
   */
  async handle(frame: PauseConfigFrame, emit: (frame: RelayComputerFrame) => void): Promise<void> {
    try {
      const body = await this.serve(frame);
      emit({ type: 'result', id: frame.id, ok: true, body });
    } catch (error) {
      logger.warn('[SessionRelay] a pause or config change was not applied', {
        op: frame.request.op,
        error: (error as Error).name,
      });
      emit({ type: 'error', id: frame.id, ok: false, error: NOT_APPLIED });
    }
  }

  private async serve(frame: PauseConfigFrame): Promise<unknown> {
    const request = frame.request;
    if (request.op === 'config.changed') {
      const last = this.config;
      if (!last || request.homeBootId !== last.homeBootId || request.version > last.version) {
        this.deps.applyConfig(request.view);
        this.config = { version: request.version, homeBootId: request.homeBootId };
      }
      return { version: request.version };
    }
    const { agentId, orderId } = request;
    const last = this.applied.get(agentId);
    if (last && orderId <= last.orderId) return answerOf(agentId, last.paused);
    const paused = request.op === 'agent.pause';
    if (paused) {
      const facts = this.deps.agent(agentId);
      const entry: ComputerPauseEntry = {
        agentId,
        name: facts?.name ?? UNNAMED_AGENT,
        pausedAt: (this.deps.now?.() ?? new Date()).toISOString(),
        home: facts?.home ?? '',
      };
      await this.deps.pause(entry, [...this.deps.runsOf(agentId)]);
    } else {
      this.deps.resume(agentId);
    }
    this.applied.set(agentId, { orderId, paused });
    return answerOf(agentId, paused);
  }
}

/** The acknowledgement. */
function answerOf(agentId: string, paused: boolean): AgentPauseAnswer {
  return { agentId, paused };
}

/**
 * Apply a config view over this computer's own `runtimes` section, key by key
 * (W19 condition 5). Account rows are never added, removed or rewritten; the
 * default account is set only to an id registered here, and otherwise left.
 *
 * @param view - The view, parsed strictly.
 * @param config - This computer's config: `runtimes` read, then written.
 */
export function applyComputerConfigView(view: ComputerConfigView, config: ConfigReadWriter): void {
  const current = config.get('runtimes');
  const claude = view.runtimes.claudeCode;
  const codex = view.runtimes.codex;
  const registered = current.claudeCode.accounts.some(
    (account) => account.id === claude.defaultAccount
  );
  config.set('runtimes', {
    ...current,
    default: view.runtimes.default,
    defaultTrustStop: view.runtimes.defaultTrustStop,
    maxAgentChats: view.runtimes.maxAgentChats,
    claudeCode: {
      ...current.claudeCode,
      defaultModel: claude.defaultModel,
      defaultEffort: claude.defaultEffort,
      defaultTrustStop: claude.defaultTrustStop,
      defaultAccount: registered ? claude.defaultAccount : current.claudeCode.defaultAccount,
    },
    codex: {
      ...current.codex,
      enabled: codex.enabled,
      defaultModel: codex.defaultModel,
      defaultEffort: codex.defaultEffort,
      defaultTrustStop: codex.defaultTrustStop,
    },
  });
}

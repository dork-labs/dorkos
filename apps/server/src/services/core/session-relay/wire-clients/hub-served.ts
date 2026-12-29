/**
 * The home requests an agent computer serves from its own stores, beside the
 * reads (spec `space-computer-contract` §5.5 and §5.6): an agent's facts
 * (`agents.sync`, W11), the rules copy (`rules.put`, `rules.drop`, W10) and
 * the whole start of a turn (`turn.start` under `turn.start.run`, W15), and
 * its stop, a person's answer and the end of chats (W16), and an agent's
 * pause and resume and the config notice (W19).
 * Each is handed over only once both sides agreed its feature; otherwise the
 * home is answered with the feature it needs, and the connection stays.
 *
 * @module services/core/session-relay/wire-clients/hub-served
 */
import type { RelayComputerFrame, RelayError } from '@dorkos/shared/session-relay';
import {
  AGENTS_SYNC_LAUNCH_FEATURE,
  AgentsSyncRequestFrameSchema,
  isAgentsSyncRemove,
  type AgentsSyncRequestFrame,
} from '@dorkos/shared/wire/agents';
import { wireFeatureRefusal, type AgentComputerFeature } from '@dorkos/shared/wire/features';
import {
  PauseConfigFrameSchema,
  type AgentPauseAnswer,
  type AgentPauseRequest,
  type ComputerConfigView,
  type PauseConfigFrame,
} from '@dorkos/shared/wire/pause-config';
import { RulesRequestFrameSchema, type RulesRequestFrame } from '@dorkos/shared/wire/rules';
import {
  TurnControlFrameSchema,
  TurnStartFrameSchema,
  type TurnRequestFrame,
} from '@dorkos/shared/wire/turns';
import {
  ComputerStatusAnswerSchema,
  statusAnswerFieldOutsideAgreed,
  type ComputerStatusAnswer,
} from '@dorkos/shared/wire/status';
import { logger } from '../../../../lib/logger.js';
import type { ConfigReadWriter } from '../../config-port.js';

/** A home request served from this computer's own stores. */
export type ServedRequest =
  /**
   * An agent's facts, or their removal, for the computer's copies (W11), and
   * whether a put's answer carries the launch facts.
   */
  | { kind: 'agents'; frame: AgentsSyncRequestFrame; launch: boolean; lease: boolean }
  /** A rules copy, or its end, for the computer's copies (W10). */
  | { kind: 'rules'; frame: RulesRequestFrame }
  /**
   * A turn's whole start, after its rules copy (W15); or its stop, a person's
   * answer to one of its asks, or the end of chats (W16); or an agent's pause
   * or resume, or the config notice, for the computer face (W19).
   */
  | { kind: 'turn'; frame: TurnRequestFrame | PauseConfigFrame };

/** What {@link servedRequest} comes to: a request to serve, or an error to answer. */
export type ServedRead = ServedRequest | { kind: 'refuse'; id: string; error: RelayError };

/**
 * Route one home request this computer serves from its stores, or `null`
 * when its op is not one of them.
 *
 * - `agents.sync`: a remove once `agents.sync` is agreed, a put only with
 *   `agents.sync.facts` too. A put without facts is refused: the computer
 *   keeps only what the allow list names.
 * - `rules.put`, `rules.drop`: once `rules.copy` is agreed.
 * - `turn.start`: only in its whole form, once `turn.start.run` is agreed.
 * - `turn.stop`, `turn.answer`, `sessions.end`: each once its own feature is
 *   agreed (W16). A pin whose role is `computer` never gets here: it decodes
 *   only the chat frames, and closes on any of these.
 * - `agent.pause`, `agent.resume`: once `agent.pause` is agreed;
 *   `config.changed` once its own feature is (W19).
 *
 * @param agreed - The features both sides agreed.
 * @param frame - The request frame, decoded by the home-to-computer schema.
 */
export function servedRequest(
  agreed: readonly AgentComputerFeature[],
  frame: { id: string; request: { op: string } }
): ServedRead | null {
  const op = frame.request.op;
  const refuse = (feature: AgentComputerFeature): ServedRead => ({
    kind: 'refuse',
    id: frame.id,
    error: wireFeatureRefusal(feature),
  });
  if (op === 'rules.put' || op === 'rules.drop') {
    if (!agreed.includes('rules.copy')) return refuse('rules.copy');
    const rules = RulesRequestFrameSchema.safeParse(frame);
    return rules.success ? { kind: 'rules', frame: rules.data } : refuse('rules.copy');
  }
  if (op === 'turn.start') {
    if (!agreed.includes('turn.start.run')) return refuse('turn.start.run');
    const start = TurnStartFrameSchema.safeParse(frame);
    return start.success ? { kind: 'turn', frame: start.data } : refuse('turn.start.run');
  }
  if (op === 'turn.stop' || op === 'turn.answer' || op === 'sessions.end') {
    if (!agreed.includes(op)) return refuse(op);
    const control = TurnControlFrameSchema.safeParse(frame);
    return control.success ? { kind: 'turn', frame: control.data } : refuse(op);
  }
  if (op === 'agent.pause' || op === 'agent.resume' || op === 'config.changed') {
    const feature = op === 'config.changed' ? 'config.changed' : 'agent.pause';
    if (!agreed.includes(feature)) return refuse(feature);
    // Strict: a view with one key it does not name is refused whole (W19 condition 5).
    const control = PauseConfigFrameSchema.safeParse(frame);
    return control.success ? { kind: 'turn', frame: control.data } : refuse(feature);
  }
  if (op !== 'agents.sync') return null;
  if (!agreed.includes('agents.sync')) return refuse('agents.sync');
  const sync = AgentsSyncRequestFrameSchema.safeParse(frame);
  if (!sync.success) return refuse('agents.sync.facts');
  if (!isAgentsSyncRemove(sync.data.request) && !agreed.includes('agents.sync.facts')) {
    return refuse('agents.sync.facts');
  }
  return {
    kind: 'agents',
    frame: sync.data,
    launch: agreed.includes(AGENTS_SYNC_LAUNCH_FEATURE),
    lease: agreed.includes('runner.lease'),
  };
}

/**
 * The renewals a status answer carries, `[]` with none, or `null` when the
 * answer carries them without `rules.copy` agreed: such an answer is refused
 * like any frame outside the agreement.
 *
 * @param body - The checked status answer.
 * @param agreed - The features both sides agreed.
 */
export function statusRenewals(
  body: unknown,
  agreed: readonly string[]
): NonNullable<ComputerStatusAnswer['renewals']> | null {
  const answer = ComputerStatusAnswerSchema.safeParse(body);
  if (!answer.success) return [];
  if (statusAnswerFieldOutsideAgreed(answer.data, agreed) !== null) return null;
  return answer.data.renewals ?? [];
}

// === Pause, resume and the config notice (W19) ===

/**
 * One paused agent, as the computer face's pause set takes it (C17's `PauseEntry`).
 *
 * @public Staged for W20 (DOR-5163): the computer's entry composes the pause and config handler.
 */
export interface ComputerPauseEntry {
  agentId: string;
  name: string;
  pausedAt: string;
  home: string;
}

/**
 * What serving pause, resume and the config notice needs from the computer.
 *
 * @public Staged for W20 (DOR-5163).
 */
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

/**
 * Serves one computer's pause, resume and config notice, keeping the order of
 * each (W19): see {@link servedRequest} for how a frame reaches it.
 *
 * - **Pause.** The computer face's `pause` holds the agent and stops its runs
 *   here, and only then is `paused: true` answered. An agent with no facts here
 *   is paused all the same, with no home, so its turns are held (fail closed).
 * - **Order.** A pause or resume no later than the last applied for that agent
 *   is answered with the state now and applies nothing (D11; Security, W19
 *   condition 8).
 * - **Config.** Applied only when newer than the last applied or from a new home
 *   boot; never merely because it differs.
 *
 * @public Staged for W20 (DOR-5163): the computer's entry composes it.
 */
export class PauseConfigServed {
  /** Per agent, the last order applied and the state it left. */
  private readonly applied = new Map<
    string,
    { homeBootId: string; orderId: string; paused: boolean }
  >();
  /** The home process heard last, and those it replaced: a late frame of one of these is old. */
  private homeBoot: string | undefined;
  private readonly retiredBoots = new Set<string>();
  /** Each agent's last pause or resume still being applied: the next waits for it. */
  private readonly turns = new Map<string, Promise<unknown>>();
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
    const { homeBootId } = request;
    this.refuseRetired(homeBootId);
    if (homeBootId !== this.homeBoot) {
      if (this.homeBoot !== undefined) this.retiredBoots.add(this.homeBoot);
      this.homeBoot = homeBootId;
    }
    if (request.op === 'config.changed') {
      const last = this.config;
      const newer = homeBootId !== last?.homeBootId || request.version > last.version;
      if (newer) {
        this.deps.applyConfig(request.view);
        this.config = { version: request.version, homeBootId };
      }
      return { version: request.version };
    }
    // One at a time per agent, so none is judged while an earlier one is half applied.
    const { agentId } = request;
    const turn = (this.turns.get(agentId) ?? Promise.resolve())
      .catch(() => undefined)
      .then(() => this.pauseOrResume(request));
    this.turns.set(agentId, turn);
    try {
      return await turn;
    } finally {
      if (this.turns.get(agentId) === turn) this.turns.delete(agentId);
    }
  }

  /** A frame of a home process a newer one replaced applies nothing and acknowledges nothing. */
  private refuseRetired(homeBootId: string): void {
    if (this.retiredBoots.has(homeBootId)) throw new Error('A frame of an earlier home process.');
  }

  /** Apply one pause or resume, unless a later one was applied already. */
  private async pauseOrResume(request: AgentPauseRequest): Promise<AgentPauseAnswer> {
    const { agentId, orderId, homeBootId } = request;
    // Again: the home may have restarted while this one waited its turn.
    this.refuseRetired(homeBootId);
    const last = this.applied.get(agentId);
    if (last?.homeBootId === homeBootId && orderId <= last.orderId) {
      return answerOf(agentId, last.paused);
    }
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
    this.applied.set(agentId, { homeBootId, orderId, paused });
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
 * @public Staged for W20 (DOR-5163).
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

/**
 * The runner leases a status answer renews (W18), `[]` with none. Read only
 * once {@link statusRenewals} has refused an answer carrying them outside
 * `runner.lease`.
 *
 * @param body - The checked status answer.
 */
export function statusLeases(body: unknown): NonNullable<ComputerStatusAnswer['leases']> {
  const answer = ComputerStatusAnswerSchema.safeParse(body);
  return answer.success ? (answer.data.leases ?? []) : [];
}

/**
 * The home's answer to `tools.list` and `tools.call` from an agent computer
 * (spec `space-computer-contract` §5.3, step W12, DOR-5291).
 *
 * The channel hands each call here with the computer the home's own record
 * proved, the boot its connection named and the features both sides agreed
 * (`hub-relay/tools-receiver/`). Per call this:
 *
 * 1. Reads whether the space's owner linked the computer, from its record and
 *    the owner's account at this call (Security's Should 1), and mints the
 *    proof the gate reads (`capabilities/wire/wire-proof.ts`).
 * 2. Resolves the agent the call names as the home knows it: its folder on the
 *    home and its identity. An agent the home does not know is no caller.
 * 3. Binds the call to its run on that computer through the tools port's wire
 *    rule (`tools-port/run-of-wire-call.ts`): owner, boot and placement.
 * 4. For a call, adds the outsider mark the computer reported, or the run
 *    already carries, to the run's stored marks and to the chat's read mark, so
 *    every gate on the home holds the call as a marked turn's
 *    (`noteReadMark`). Marks are only ever added.
 *    Every call from a computer someone else linked is decided as a marked turn's,
 *    whatever it says, for that call alone (`running-turn-marks.ts`). So is one from
 *    the owner's own computer that says nothing about its marks, or whose connection
 *    did not agree `tools.call.marks`, and the home logs that as a fault;
 *    `marks: {}` says the computer raised nothing.
 * 5. Lists, or calls through the port, which runs the call as that run's agent
 *    in the registry's one gate with the proof in its context, and answers only
 *    with the fields the connection agreed.
 * 6. Hands the answer over once the computer holds every mark the run carries
 *    (`marks-first.ts`).
 *
 * A call is taken once (W12's stored answers): before its tool runs, its row
 * goes in the once-only ledger (`runs/wire-receipts/tool-call-receipts.ts`),
 * and a repeat that finds it answered, or left running by a home restart, gets
 * that answer and runs nothing. A call that needs a person's yes waits up to
 * the hold cap with its card on the person's Needs you list, since the chat
 * has no stream on the home yet; at most `AGENT_COMPUTER_MAX_HELD_CALLS` wait
 * at once per computer, and a turn the computer says is unattended never
 * waits. A held call its computer gave up, or a later boot or an unlink ended,
 * withdraws its card; an ended one answers `call_abandoned`.
 *
 * Every refusal is an `ok: false` answer, never a frame refusal, so none counts
 * toward closing the connection (security K4). A list that is not bound to a
 * run of this computer answers no tools. A call bound to no run of this computer is recorded
 * with the computer named and the run rule's reason (G10, G15), for the owner only, at most
 * ten rows a minute per computer and one row counting the rest (`refusal-limit.ts`).
 *
 * Live turn facts: only `unattended: true` is read, and only to make a call
 * stricter (it never waits); `mode` and `holdsConnection` are carried and never
 * read, which can never loosen a call.
 *
 * The computer tools kit's tools (step 6 §5.9) run on the computer through
 * `kit.call` (W13), so a computer that did not agree it is listed none of
 * them (`kit-tools.ts`). A call to one is gated here as any other, and once
 * the gate allows it, its kit call goes back to that computer as `kit.call`
 * (`kit-forwarding.ts`); it never runs on the home, and a computer that did
 * not agree `kit.call` is refused `needs_update` before the gate.
 *
 * @module startup/wire-tools/wire-tools-server
 */
import { createHash } from 'node:crypto';
import type { Db } from '@dorkos/db';
import type { MeshCore } from '@dorkos/mesh';
import {
  TOOLS_PORT_REFUSALS,
  toolsPortRefusal,
  type ToolsPortContext,
  type ToolsPortOutcome,
  type ToolsPortTool,
} from '@dorkos/shared/tools-port';
import {
  CallAbandoned,
  type WireToolsCall,
  type WireToolsServer,
} from '../../services/core/hub-relay/tools-receiver/index.js';
import { WIRE_TOOL_CALL_ENDINGS } from '@dorkos/shared/wire/tools';
import type { ApprovalService } from '../../services/core/approvals/index.js';
import type { CapabilityRegistry } from '../../services/core/capabilities/index.js';
import { capabilitiesForMcpServer } from '../../services/core/capabilities/mcp-projection.js';
import { gateViewOf } from '../../services/core/capabilities/declarations/gate-action.js';
import {
  mintWireComputerProof,
  type WireComputerProof,
} from '../../services/core/capabilities/wire/wire-proof.js';
import { wireRuleOf } from '../../services/core/capabilities/wire/wire-table.js';
import { computerOwner } from '../../services/core/computer-owner/computer-owner.js';
import { getAgentIdentityService } from '../../services/core/agent-identity/agent-identity-service.js';
import { remoteRunRules } from '../../services/core/hub-relay/rules-copy/remote-run-rules.js';
import { noteReadMark } from '../../services/core/turn-power/live-outsider-turns.js';
import { runAsMarkedCall } from '../../services/core/turn-power/running-turn-marks.js';
import { primaryOf } from '../../services/session/resolution/session-key-registry.js';
import { wireComputerReads } from '../space-computers.js';
import { getRunRecord } from '../../services/runs/index.js';
import { isOwnedBy } from '../../services/runs/wire-receipts/remote-owner.js';
import {
  createToolCallReceipts,
  type ToolCallKey,
} from '../../services/runs/wire-receipts/tool-call-receipts.js';
import {
  addOutsiderMark,
  runCarriesOutsiderMark,
} from '../../services/runs/turn-levels/run-marks.js';
import { resolveToolVisibilityFor } from '../../services/core/capabilities/catalog/tool-visibility.js';
import {
  createToolsPort,
  runOfWireCall,
  type RunReads,
  type ServerToolsPort,
  type WireCaller,
} from '../../services/tools-port/index.js';
import { auditTrail, recordAudit } from '../../services/record/audit/audit-trail.js';
import { logger } from '../../lib/logger.js';
import { agentPausedOnSpace, backgroundCalls } from '../agent-tool-reach/background-call-reads.js';
import { registryToolSource } from '../agent-tool-reach/registry-tool-source.js';
import { relayOwnerActor } from '../../services/core/session-relay/live-deps.js';
import { saysItsMarks } from './call-marks.js';
import { afterItsMarks } from './marks-first.js';
import { endHeldCall } from './held-call-ending.js';
import { runInToolCallScope } from '../../services/record/audit/index.js';
import { KIT_CALL_NEEDS_UPDATE, withoutKitTools, type IsKitTool } from './kit-tools.js';
import { forwardingKitRunner, type SendKitCall } from './kit-forwarding.js';
import { withKitRunnerFor } from '../../services/core/capabilities/kit/kit-runner-scope.js';
import { createRefusalLimiter } from './refusal-limit.js';

/** What the server reads, live, at each call. */
export interface WireToolsWiring {
  /** The machine store. */
  readonly db: Db;
  /** The composed registry, once boot has built it. */
  readonly registry: () => CapabilityRegistry | undefined;
  /** Mesh, once boot has started it: the agent's folder on the home by its id. */
  readonly meshCore: () => Pick<MeshCore, 'listWithPaths'> | undefined;
  /** What a held call waits on; without it a call that needs a yes gets the check-back answer. */
  readonly approvals?: Pick<
    ApprovalService,
    'awaitDecision' | 'getPending' | 'claimVerdictDelivery' | 'releaseVerdictDelivery'
  >;
  /** Names a computer-side tool of the computer tools kit (C15); without it no tool is one. */
  readonly isKitTool?: IsKitTool;
  /** Sends a `kit.call` to the computer a kit tool's call came from (W13). */
  readonly sendKitCall?: SendKitCall;
  /** The clock, in milliseconds; the wall clock by default. */
  readonly now?: () => number;
}

/** The computer a call came on, as the channel proved it. */
interface ProvenComputer {
  readonly hostId: string;
  readonly bootId: string;
  readonly callId: string;
  readonly agreed: readonly string[];
  /** Take one of the computer's held places; `false` when all are taken. */
  readonly hold: () => boolean;
}

/** The run a call was bound to, and the item of its background work it came from, if one. */
interface BoundRun {
  readonly id: string;
  readonly sessionId: string;
  readonly item?: string;
}

/** What a computer someone else linked hears when a tool fails on the home. */
const FAILED_ELSEWHERE = 'The tool failed on this computer’s home.';

/** A `tools.list` or `tools.call` answer, as the home sends it. */
type ToolsListAnswer = { tools: ToolsPortTool[]; toolsVersion?: string };

/** Which list a `tools.list` answer is: a digest of the listed names and inputs. */
function toolsVersionOf(tools: readonly ToolsPortTool[]): string {
  const hash = createHash('sha256');
  for (const tool of tools)
    hash.update(`${tool.name}\u0000${JSON.stringify(tool.inputSchema)}\u0000`);
  return `sha256:${hash.digest('hex').slice(0, 32)}`;
}

/**
 * One audit row for a call the run rule bound to no run of this computer (G10, G15): named
 * with the computer, as every row a wire call writes is, and as DorkOS, since nothing about
 * the agent the call names was read; only the owner reads it, as the home's other relay rows
 * from a computer. The reason is the run rule's own words; the computer hears only
 * `not_your_run`. Without a call, it is the row for the refusals a window did not record.
 */
function recordRefusedBinding(hostId: string, call: WireToolsCall | undefined, why: string): void {
  const system = auditTrail()?.accounts.system();
  const tool = call?.op === 'tools.call' ? call.tool : undefined;
  const sessionId = call ? { sessionId: call.sessionId } : {};
  recordAudit({
    ...(system ? { actor: system } : {}),
    source: { surface: 'relay', via: 'computer', hostId, ...sessionId },
    action: 'hub.relay.tools.refused',
    operation: 'execute',
    outcome: 'refused',
    target: tool ? { type: 'tool', id: tool } : null,
    error: 'not_your_run',
    reason: why,
    summary: !call
      ? why
      : tool
        ? `Refused ${tool} from another computer: ${why}`
        : `Refused a tools list from another computer: ${why}`,
    visibility: 'participants',
    participants: [relayOwnerActor().accountId],
  });
}

/** The reason on the row for refusals past the limit. */
function suppressedReason(count: number): string {
  const calls = count === 1 ? '1 more refused call' : `${count} more refused calls`;
  return `${calls} from this computer in one minute ${count === 1 ? 'was' : 'were'} not recorded one by one`;
}

/**
 * Build the server the channel hands tools calls to.
 *
 * @param wiring - The machine store, and the registry and Mesh, read live.
 */
export function createWireToolsServer(wiring: WireToolsWiring): WireToolsServer {
  const computers = wireComputerReads(wiring.db);
  const receipts = createToolCallReceipts(wiring.db);
  const ports = new WeakMap<CapabilityRegistry, ServerToolsPort>();
  const now = wiring.now ?? Date.now;
  const refusals = createRefusalLimiter(now);
  const reads: RunReads = {
    runOfBinding: () => undefined,
    liveRunOf: (chatId) => getRunRecord()?.store.liveRunOf(chatId),
    agentPaused: agentPausedOnSpace,
    get background() {
      return backgroundCalls();
    },
    wire: {
      runById: (runId) => getRunRecord()?.store.get(runId),
      placementHostOf: (agentId) => computers.placementHostOf(agentId),
      leaving: (agentId) => computers.leaving(agentId),
      letsGoOn: (runId, item) => remoteRunRules()?.letsGoOn(runId, item) ?? false,
      isOwnedBy,
    },
  };

  /** One port per registry, over the same in-session tools the loopback lists. */
  function portOf(registry: CapabilityRegistry): ServerToolsPort {
    let port = ports.get(registry);
    if (!port) {
      port = createToolsPort({
        source: registryToolSource(registry),
        runs: reads,
        tellLeftOut: (left) =>
          logger.warn('[wire-tools] tools were left out of an agent computer’s list', left),
        callScope: runInToolCallScope,
      });
      ports.set(registry, port);
    }
    return port;
  }

  /** The proof for this call: the record read now, so a relink counts at the next call. */
  function proofOf(computer: ProvenComputer): WireComputerProof | undefined {
    // The home's owner is the space's owner (its private space); the check reads it per call.
    const ownerLinked = computers.ownerLinked(computer.hostId, computerOwner().accountId());
    if (ownerLinked === undefined) return undefined;
    return mintWireComputerProof({ hostId: computer.hostId, bootId: computer.bootId, ownerLinked });
  }

  /** The caller for one call, or `undefined` when the home cannot place it. */
  async function callerOf(
    registry: CapabilityRegistry,
    call: WireToolsCall,
    proof: WireComputerProof,
    computer: ProvenComputer,
    run: BoundRun
  ): Promise<WireCaller | undefined> {
    const agent = wiring
      .meshCore()
      ?.listWithPaths()
      .find((one) => one.id === call.agentId);
    if (!agent) return undefined;
    const identity = await getAgentIdentityService()?.describeAgent(agent.projectPath);
    if (!identity || identity.inactive) return undefined;
    const visibility = await resolveToolVisibilityFor(
      agent.projectPath,
      { inactive: false },
      { identity, agentIdentityPresented: true, sessionId: call.sessionId }
    );
    const refused = capabilitiesForMcpServer(registry, 'in-session').flatMap((capability) => {
      const name = capability.surfaces.mcp?.toolName;
      return name && wireRuleOf(gateViewOf(capability), proof).kind === 'refused' ? [name] : [];
    });
    return {
      transport: 'wire',
      proof,
      identity,
      agentId: call.agentId,
      sessionId: call.sessionId,
      hiddenToolNames: new Set([...visibility.hiddenToolNames, ...refused]),
      runtimeHiddenToolNames: new Set(),
      ...(wiring.approvals ? { hold: holdOf(wiring.approvals, call, computer, run, proof) } : {}),
    };
  }

  /**
   * How one call waits on a person. It does not wait when the computer says nobody is at the
   * turn, or when the computer already has every held place taken; a yes resumes it only while
   * the computer is still linked, by the same account as when the gate decided, and the run
   * still takes calls.
   */
  function holdOf(
    approvals: NonNullable<WireToolsWiring['approvals']>,
    call: WireToolsCall,
    computer: ProvenComputer,
    run: BoundRun,
    proof: WireComputerProof
  ): NonNullable<WireCaller['hold']> {
    const unattended = call.op === 'tools.call' && call.turnFacts?.unattended === true;
    return {
      approvals,
      unattended: () => unattended || !computer.hold(),
      stillBound: () =>
        proofOf(computer)?.ownerLinked === proof.ownerLinked && stillTakesCalls(run),
    };
  }

  /**
   * Whether the run still takes calls: its chat open, and the run live and not stopping, or ended
   * with the home still letting the calling item go on.
   */
  function stillTakesCalls(run: BoundRun): boolean {
    if (!reads.background || reads.background.chatEnded(run.sessionId, run.id)) return false;
    const live = reads.liveRunOf(run.sessionId);
    if (live) return live.id === run.id && (live.endingDetail.stopRequests ?? []).length === 0;
    return run.item !== undefined && (reads.wire?.letsGoOn(run.id, run.item) ?? false);
  }

  /** The context the call names. */
  function contextOf(call: WireToolsCall): ToolsPortContext {
    return {
      agentId: call.agentId,
      sessionId: call.sessionId,
      ...(call.runId !== undefined ? { runId: call.runId } : {}),
      ...(call.backgroundWorkId !== undefined ? { backgroundWorkId: call.backgroundWorkId } : {}),
    };
  }

  /**
   * Add the outsider mark to a bound run and its chat, when the call reports one or the run
   * already carries one. Only ever called for a run the wire rule bound to this computer's boot,
   * with that run's own agent's folder.
   *
   * The chat's read mark lasts until that chat's next clean turn ends it (`endReadMark`), as a
   * local read's does: here, or on another computer when it says the turn started
   * (`remote-clean-turn.ts`). Until then it holds more calls for a card, never fewer.
   */
  function keepMarks(runId: string, chatId: string, reported: boolean, agentPath: string): void {
    const store = getRunRecord()?.store;
    if (!store) throw new Error('The run record is not installed.');
    if (!reported && !runCarriesOutsiderMark(store, runId)) return;
    if (reported) addOutsiderMark(store, runId);
    // Under its first id, where the sources a message from it carries are read (Fewer asks §8.2).
    noteReadMark(primaryOf(chatId), agentPath, { kind: 'unknown' });
  }

  /** The tools the agent may see on its run, with only the fields the connection agreed. */
  async function list(
    port: ServerToolsPort,
    call: WireToolsCall,
    caller: WireCaller,
    agreed: readonly string[]
  ): Promise<ToolsListAnswer> {
    const tools = withoutKitTools(
      await port.list(contextOf(call), caller),
      agreed,
      wiring.isKitTool
    );
    const exposed = agreed.includes('tools.list.exposure');
    const shaped = tools.map((tool) => {
      if (exposed) return tool;
      const { exposure: _exposure, ...bare } = tool;
      return bare;
    });
    return { tools: shaped, toolsVersion: toolsVersionOf(shaped) };
  }

  /**
   * Call one tool through the port, answering only with the fields the connection agreed. A
   * computer someone else linked hears that a tool failed, never the home's error text, which
   * can name a folder on the home (Security S8).
   */
  async function callTool(
    port: ServerToolsPort,
    call: Extract<WireToolsCall, { op: 'tools.call' }>,
    caller: WireCaller,
    signal: AbortSignal,
    agreed: readonly string[]
  ): Promise<ToolsPortOutcome> {
    const run = () => port.call(contextOf(call), caller, call.tool, call.input, signal);
    const send = wiring.sendKitCall;
    const isKit = wiring.isKitTool?.(call.tool) ?? false;
    // A kit tool runs only on the computer: without `kit.call`, never on the home.
    if (isKit && !(send && agreed.includes('kit.call'))) return KIT_CALL_NEEDS_UPDATE;
    const outcome =
      send && isKit
        ? await withKitRunnerFor(
            call.tool,
            forwardingKitRunner(send, { ...call, hostId: caller.proof.hostId }),
            run
          )
        : await run();
    if (!outcome.ok) {
      if (caller.proof.ownerLinked || outcome.code in TOOLS_PORT_REFUSALS) return outcome;
      logger.warn('[wire-tools] a tool failed for a computer someone else linked', {
        hostId: caller.proof.hostId,
        tool: call.tool,
        code: outcome.code,
      });
      return { ok: false, code: outcome.code, message: FAILED_ELSEWHERE };
    }
    if (outcome.images === undefined || agreed.includes('tools.call.images')) return outcome;
    const { images: _images, ...textOnly } = outcome;
    return textOnly;
  }

  /** Answer one call; every refusal and every failure on the home is an answer, never a throw. */
  async function answer(
    call: WireToolsCall,
    signal: AbortSignal,
    computer: ProvenComputer
  ): Promise<unknown> {
    const refused = call.op === 'tools.list' ? { tools: [] } : toolsPortRefusal('not_your_run');
    const registry = wiring.registry();
    const proof = proofOf(computer);
    if (!registry || !proof) return refused;
    // Bound first: nothing about the agent is read, and only the refusal's own row is written
    // (at most ten a minute per computer), for a call that is not this computer's boot's run of
    // an agent placed here.
    const named = { proof, agentId: call.agentId, sessionId: call.sessionId };
    const bound = await runOfWireCall(reads, contextOf(call), named, now());
    if ('refused' in bound) {
      const take = refusals.take(computer.hostId);
      for (const passed of take.summaries)
        recordRefusedBinding(passed.hostId, undefined, suppressedReason(passed.suppressed));
      if (take.record) recordRefusedBinding(computer.hostId, call, bound.refused);
      return refused;
    }
    const run: BoundRun = {
      id: bound.run.id,
      sessionId: bound.run.sessionId,
      ...(call.backgroundWorkId !== undefined ? { item: call.backgroundWorkId } : {}),
    };
    const caller = await callerOf(registry, call, proof, computer, run);
    if (!caller) return refused;
    const port = portOf(registry);
    if (call.op === 'tools.list') return list(port, call, caller, computer.agreed);
    // Ended while it was being bound (an unlink, a new boot, a cancel): it runs nothing.
    if (signal.aborted || !proofOf(computer)) {
      return signal.reason instanceof CallAbandoned
        ? { ok: false, code: 'call_abandoned', message: WIRE_TOOL_CALL_ENDINGS.call_abandoned }
        : refused;
    }
    // Taken once: a repeat after a restart or after its answer runs nothing.
    const { hostId, bootId, callId } = computer;
    const key: ToolCallKey = { hostId, bootId, callId };
    const start = receipts.begin(key, run.id);
    const { agentPath } = caller.identity;
    if (start.kind === 'answered') return afterItsMarks(run, agentPath, start.answer);
    let outcome = toolsPortRefusal('tools_unavailable');
    try {
      keepMarks(run.id, run.sessionId, call.marks?.outsider === true, agentPath);
      const invoke = () => callTool(port, call, caller, signal, computer.agreed);
      const says = saysItsMarks(call, computer.agreed, proof, run.id);
      outcome =
        says && proof.ownerLinked
          ? await invoke()
          : await runAsMarkedCall({ sessionId: run.sessionId, agentPath, primaryOf }, invoke);
      outcome = endHeldCall(wiring.db, outcome, signal, agentPath);
    } finally {
      receipts.finish(key, outcome);
    }
    return afterItsMarks(run, agentPath, outcome);
  }

  return {
    async serve(call, signal, computer) {
      try {
        return await answer(call, signal, computer);
      } catch (error) {
        logger.error('[wire-tools] a call could not be answered', {
          hostId: computer.hostId,
          op: call.op,
          error: error instanceof Error ? error.message : String(error),
        });
        return call.op === 'tools.list' ? { tools: [] } : toolsPortRefusal('tools_unavailable');
      }
    },
  };
}

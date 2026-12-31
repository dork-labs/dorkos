/**
 * `operator.update_agent_execution`: an agent asks to change an agent's
 * runtime, model, effort or account, and a person approves the change on a
 * card first (DOR-2328, DOR-3591). The rule it enforces, and who is asked on
 * each door, lives in `../agent-execution.ts`; which accounts may be proposed, in
 * `startup/agent-tool-reach/account-tool-reach.ts`.
 *
 * For an account (Security's ruling on DOR-3591):
 *
 * - The shared filter runs when the card is raised, and again at the write on
 *   every door (in-session, external `/mcp`, HTTP invoke), against the state
 *   then (M3). An account card is never raised without its line.
 * - A turn that read words from outside the team says so on its card (M2,
 *   `marked-turn-holds.ts`).
 * - The write moves the agent's folder settings pin only through
 *   `withPersonRepin`, so another held edit in that file stays held (M4).
 * - One audit row names who asked, as they are, and who approved, with how
 *   their sign-in stood, in a field of its own (M5, DOR-5626).
 * - The card names the agent being moved by name, which may not be the one
 *   asking, and an account left to the default by what it resolves to now
 *   (DOR-5626).
 * - Schedules that follow the agent are not asked again: who pays is not what
 *   a run does (DOR-5097).
 *
 * @module services/core/operator/agent-execution/agent-execution-tool
 */
import { z } from 'zod';
import { readManifest } from '@dorkos/shared/manifest';
import { AgentRuntimeSchema } from '@dorkos/shared/mesh-schemas';
import { EFFORT_LEVELS } from '@dorkos/shared/constants';
import {
  CapabilityToolError,
  defineCapability,
  isTrustedCaller,
  personIsBehind,
  unwrapMcpEnvelope,
  type CapabilityDeps,
  type CapabilityHandlerContext,
} from '../../capabilities/index.js';
import type { AgentToolDeps } from '../../agent-tool-kit/agent-tool-kit.js';
import { validateBoundaryOrDorkHome } from '../../../../lib/boundary.js';
import { agentSelectorSchema } from '../agent-file-inputs.js';
import { describeExecutionChange, type AgentExecutionChange } from '../agent-execution.js';
import type {
  AccountProposalScope,
  AccountProposalVerdict,
  AgentAccountReach,
} from './agent-account-reach.js';
import { AGENT_CHANGED_MESSAGE, AgentUpdateError, updateAgentManifest } from '../agent-updater.js';
import {
  agentUpdateFailure,
  jsonResult,
  resolveAgentPath,
  type OperatorToolResult,
} from '../operator-tool-handlers.js';

/** The agent selector plus the execution defaults `update_agent_execution` changes. */
interface UpdateAgentExecutionArgs extends AgentExecutionChange {
  agent_id?: string;
  cwd?: string;
}

/** The refusal for a call that would change nothing. */
const NOTHING_TO_CHANGE =
  'Nothing to change. Send runtime, model, effort or account with a value different from what ' +
  'the agent has now (null returns model, effort or account to the default).';

/** The refusal for an account call whose agent can't be found or read. */
const ACCOUNT_AGENT_UNREADABLE =
  "DorkOS couldn't read that agent, so it can't check the account. Nothing was changed.";

/** The refusal for an account write with no person's yes behind it. */
const ACCOUNT_NEEDS_PERSON =
  "An agent's account changes only on a person's yes. Nothing was changed.";

/** The refusal where no account reach is wired (a build or test without one). */
const ACCOUNT_UNAVAILABLE =
  "Accounts can't be changed here. Ask a person to change it in the agent's Runs on settings.";

/** The code an account refusal carries. */
const ACCOUNT_REFUSED_CODE = 'ACCOUNT_REFUSED';

type Manifest = NonNullable<Awaited<ReturnType<typeof readManifest>>>;

/** Resolve and read the target agent, for the card and for the write. */
async function readTargetAgent(
  deps: AgentToolDeps,
  args: { agent_id?: string; cwd?: string }
): Promise<{ agentPath: string; manifest: Manifest }> {
  const agentPath = await validateBoundaryOrDorkHome(resolveAgentPath(deps, args));
  const manifest = await readManifest(agentPath);
  if (!manifest) throw new AgentUpdateError('NOT_FOUND', `No agent at ${agentPath}.`);
  return { agentPath, manifest };
}

/** Whether the call changes the account: it names one that differs from the agent's. */
function changesAccount(manifest: Manifest, args: UpdateAgentExecutionArgs): boolean {
  return args.account !== undefined && (args.account ?? null) !== (manifest.account ?? null);
}

/** Judge the call's account against the target agent as it stands, by the shared filter. */
function judgeAccount(
  reach: AgentAccountReach | undefined,
  target: { agentPath: string; manifest: Manifest },
  args: UpdateAgentExecutionArgs
): Promise<AccountProposalVerdict> {
  if (!reach) return Promise.resolve({ ok: false, reason: ACCOUNT_UNAVAILABLE });
  return reach.judge(args.account ?? null, scopeOf(target, args));
}

/** Where an account is judged and named: the target agent, on the runtime it would have. */
function scopeOf(
  target: { agentPath: string; manifest: Manifest },
  args: UpdateAgentExecutionArgs
): AccountProposalScope {
  return {
    runtime: args.runtime ?? target.manifest.runtime,
    home: target.agentPath,
    agentId: target.manifest.id,
  };
}

/**
 * How a card names the account a proposal moves to: its label, with its state
 * when it can't take work now, and "the default (Main)" for `null`.
 */
function proposedAccountWords(
  proposed: string | null,
  verdict: Extract<AccountProposalVerdict, { ok: true }>
): string {
  const named =
    proposed === null ? `the default (${verdict.account.label})` : verdict.account.label;
  return verdict.state === null ? named : `${named}, ${verdict.state}`;
}

/**
 * The approval card's "what changes" for `update_agent_execution`: every field
 * that would change, old → new, read from the agent as it stands (DOR-2328).
 * An account is named by its label, with its state when it can't take work
 * now, and is refused here, before any card, when the shared filter turns it
 * down (DOR-3591).
 *
 * The registry binds this text into the approval, so a grant for one
 * description does not fit a retry after the agent's defaults moved. A call that
 * would change nothing is refused here, before any card is raised.
 *
 * An agent DorkOS cannot find or read here is left to the handler, which
 * reports it with the same sentence every agent edit uses: answering it here
 * would make this the one destructive capability whose gate a bad selector can
 * skip, and the conformance suite proves every destructive call reaches the
 * gate. The cost is a card without its lines for a call that then fails, which
 * is the late-refusal window `update_agent_boundaries` already accepts. Not for
 * an account: its card is never raised without its line (M3), so that call is
 * refused here.
 *
 * @param deps - Tool deps (`meshCore` for `agent_id` resolution).
 * @param args - The call's arguments.
 * @returns The card's lines, or `undefined` when the agent cannot be read.
 */
async function describeAgentExecutionApproval(
  deps: AgentToolDeps,
  args: UpdateAgentExecutionArgs
): Promise<string | undefined> {
  let target: Awaited<ReturnType<typeof readTargetAgent>>;
  try {
    target = await readTargetAgent(deps, args);
  } catch {
    if (args.account === undefined) return undefined;
    throw new CapabilityToolError({ error: ACCOUNT_AGENT_UNREADABLE, code: ACCOUNT_REFUSED_CODE });
  }
  const { manifest } = target;
  if (describeExecutionChange(manifest, args) === undefined) {
    throw new CapabilityToolError({ error: NOTHING_TO_CHANGE, code: 'VALIDATION' });
  }
  if (!changesAccount(manifest, args)) return describeExecutionChange(manifest, args);
  const verdict = await judgeAccount(deps.accountReach, target, args);
  if (!verdict.ok) {
    throw new CapabilityToolError({ error: verdict.reason, code: ACCOUNT_REFUSED_CODE });
  }
  return describeExecutionChange(manifest, args, {
    account: {
      from: await currentAccountWords(deps.accountReach, target, args),
      to: proposedAccountWords(args.account ?? null, verdict),
    },
  });
}

/**
 * How a card names the account an agent runs on now: its label, or for none
 * set, "the default (Main)" by what the default resolves to now (DOR-5626).
 */
async function currentAccountWords(
  reach: AgentAccountReach | undefined,
  target: { agentPath: string; manifest: Manifest },
  args: UpdateAgentExecutionArgs
): Promise<string> {
  const named = reach?.currentName(target.manifest.account);
  if (named) return named;
  const resolved = await reach?.defaultName(scopeOf(target, args));
  return resolved ? `the default (${resolved})` : 'the default';
}

/**
 * The agent a card names: the one in the agent file at the folder the write
 * resolves to, by its own name and id, and that folder, which the card shows
 * in short form so a person can check it (DOR-5626). Never a directory's name for the folder the
 * call sent: a link to another agent's folder changes that other agent.
 *
 * @param deps - Tool deps (`meshCore` for `agent_id` resolution).
 * @param args - The call's arguments.
 * @returns The agent, or `undefined` when it cannot be read.
 */
async function describeAgentExecutionSubject(
  deps: AgentToolDeps,
  args: UpdateAgentExecutionArgs
): Promise<{ label: string; id: string; place: string } | undefined> {
  try {
    const { agentPath, manifest } = await readTargetAgent(deps, args);
    return {
      label: manifest.displayName ?? manifest.name,
      id: manifest.id,
      place: agentPath,
    };
  } catch {
    return undefined;
  }
}

/**
 * `update_agent_execution` — change an agent's runtime, model, effort or
 * account, as its own `destructive` capability so a person approves the change
 * first (DOR-2328). A trusted caller (a person) is never asked; it still gets
 * the same checks.
 *
 * @param deps - Tool deps (`meshCore` for `agent_id` resolution + DB sync).
 * @returns The bound handler.
 * @internal Exported for testing.
 */
export function createUpdateAgentExecutionHandler(deps: AgentToolDeps) {
  return async (
    args: UpdateAgentExecutionArgs,
    context: CapabilityHandlerContext = {}
  ): Promise<OperatorToolResult> => {
    try {
      const target = await readTargetAgent(deps, args);
      const { agentPath, manifest } = target;
      if (!isTheAgentTheCardNamed(context, manifest.id, agentPath)) {
        return jsonResult({ error: AGENT_CHANGED_MESSAGE, code: 'AGENT_CHANGED' }, true);
      }
      if (describeExecutionChange(manifest, args) === undefined) {
        return jsonResult({ error: NOTHING_TO_CHANGE, code: 'VALIDATION' }, true);
      }
      const body = {
        ...(args.runtime !== undefined ? { runtime: args.runtime } : {}),
        ...(args.model !== undefined ? { model: args.model } : {}),
        ...(args.effort !== undefined ? { effort: args.effort } : {}),
      };
      if (!changesAccount(manifest, args)) {
        return jsonResult(
          await updateAgentManifest({
            agentPath,
            body,
            meshCore: deps.meshCore,
            expectedId: manifest.id,
          })
        );
      }
      // The filter again, against the state now (M3): the switch, the row and
      // the project may all have moved since the card.
      const verdict = await judgeAccount(deps.accountReach, target, args);
      if (!verdict.ok)
        return jsonResult({ error: verdict.reason, code: ACCOUNT_REFUSED_CODE }, true);
      if (!personIsBehind(context)) {
        return jsonResult({ error: ACCOUNT_NEEDS_PERSON, code: ACCOUNT_REFUSED_CODE }, true);
      }
      // Only the pin's own move (M4): it moves when the person's last yes is
      // the file as it was before this write, so an edit held for a card stays held.
      const reach = deps.accountReach!;
      const updated = await reach.withPersonRepin({ agentId: manifest.id, home: agentPath }, () =>
        updateAgentManifest({
          agentPath,
          body: { ...body, account: args.account ?? null },
          meshCore: deps.meshCore,
          accountApproved: true,
          expectedId: manifest.id,
        })
      );
      const from = manifest.account ?? null;
      reach.recordChange({
        agent: { id: manifest.id, name: manifest.displayName ?? manifest.name },
        from: from === null ? null : { id: from, label: reach.currentName(from) ?? from },
        to: verdict.account,
        proposer: {
          ...(context.identity ? { identity: context.identity } : {}),
          ...(context.agentIdentityPresented ? { agentIdentityPresented: true } : {}),
          ...(context.mcpServer ? { mcpServer: context.mcpServer } : {}),
          ...(isTrustedCaller(context.trusted) ? { person: true } : {}),
        },
        approvedBy: approvedByOf(context),
        ...(context.approval?.via === 'approval'
          ? { approvalId: context.approval.approvalId }
          : {}),
      });
      return jsonResult(updated);
    } catch (err) {
      return agentUpdateFailure(err, 'Failed to change what the agent runs on');
    }
  };
}

/**
 * Whether the agent this write reached is the one the card named, by id and
 * real folder, compared as they are (DOR-5626): the card's short form can be
 * the same for two folders. A folder can point at another agent between the
 * card and the write; the approval is bound to the agent too, so this is the
 * last check, at the write itself. A call no card was answered for has nothing
 * to compare. A card that found no agent there (`null`) fits no agent: one
 * found now means the folder changed after the card.
 */
function isTheAgentTheCardNamed(
  context: CapabilityHandlerContext,
  id: string,
  agentPath: string
): boolean {
  const bound = context.approval?.via === 'approval' ? context.approval.subjectBinding : undefined;
  if (bound === undefined) return true;
  if (bound === null) return false;
  return bound.id === id && bound.place === agentPath;
}

/** Who approved (M5): the signed-in account, or `null` for the local operator with login off. */
function approvedByOf(context: CapabilityHandlerContext): string | null {
  const decidedBy = isTrustedCaller(context.trusted)
    ? context.trusted.decidedBy
    : context.approval?.via === 'approval'
      ? context.approval.decidedByUserId
      : undefined;
  return decidedBy === undefined || decidedBy === 'Local operator' ? null : decidedBy;
}

/**
 * The capability. An agent's runtime, model, effort and account get their own
 * capability for the reason NOPE.md did (DOR-2328): a tier is per-capability,
 * and these decide what every schedule that follows the agent runs on and what
 * it costs, so a person sees the change, old → new, before it happens.
 *
 * @param requireDeps - Asserts the operator deps are wired.
 */
export function defineUpdateAgentExecution(requireDeps: (deps: CapabilityDeps) => AgentToolDeps) {
  return defineCapability({
    id: 'operator.update_agent_execution',
    title: 'Change what an agent runs on',
    description:
      "Change an agent's runtime, model, effort (how hard it thinks) or account (the Claude Code " +
      'account it runs and bills on, by its id in Settings → Runtimes). Every schedule that ' +
      'follows the agent runs differently afterwards, so a person approves each call, your own ' +
      "agent's included, unless they set this action to Allowed; a change of account always asks. The card shows each change as " +
      'it is now and as it would be. Send ' +
      'only what should change; null returns model, effort or account to the default. DorkOS ' +
      'credits, the main sign-in (unless a person allows it), and accounts a person kept agents ' +
      'off are refused. Target the agent by agent_id or cwd. Say plainly what you want to change ' +
      'and why before you ask.',
    tier: 'destructive',
    // Other agents, with update_agent: it changes an agent. Being destructive,
    // an area-level Allowed still asks; only an Allowed set on this one action
    // runs it without a card.
    area: 'agents',
    // The account decides who is billed, so a change that names one always shows a card.
    asksWhenAllowedForInput: (input) =>
      (input as { account?: unknown } | undefined)?.account !== undefined,
    input: z.object({
      ...agentSelectorSchema,
      runtime: AgentRuntimeSchema.optional().describe('Which program runs the agent'),
      model: z
        .string()
        .min(1)
        .nullable()
        .optional()
        .describe("The model, in the runtime's own ids; null returns it to the default"),
      effort: z
        .enum(EFFORT_LEVELS)
        .nullable()
        .optional()
        .describe('How hard it thinks; null returns it to the default'),
      account: z
        .string()
        .min(1)
        .nullable()
        .optional()
        .describe('The Claude Code account id it runs on; null returns it to the default'),
    }),
    output: z.unknown(),
    // The sentence names the agent; the change itself, old → new, is the
    // card's detail, read from the agent as it stands and bound into the
    // approval (`describeApprovalChange`).
    approvalDisplayFields: ['agent_id', 'cwd'],
    // The card names the agent being moved, by id or by its folder (DOR-1929), and
    // reads the name from the agent file the write changes (DOR-5626).
    approvalSubject: { field: 'agent_id', kind: 'agent', folderField: 'cwd' },
    describeApprovalSubject: (deps, input) =>
      describeAgentExecutionSubject(requireDeps(deps), input as UpdateAgentExecutionArgs),
    describeApprovalChange: (deps, input) =>
      describeAgentExecutionApproval(requireDeps(deps), input as UpdateAgentExecutionArgs),
    surfaces: {
      mcp: {
        toolName: 'update_agent_execution',
        servers: ['in-session', 'external'],
        annotations: { idempotentHint: true },
      },
    },
    invoke: async (deps, input, context) =>
      unwrapMcpEnvelope(
        await createUpdateAgentExecutionHandler(requireDeps(deps))(
          input as UpdateAgentExecutionArgs,
          context
        )
      ),
  });
}

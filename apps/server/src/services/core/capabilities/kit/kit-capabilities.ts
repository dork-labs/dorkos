/**
 * The home's half of the computer tools kit (spec `computer-side-starts-alone`
 * §5.9, step C15): each kit tool becomes a full capability, listed and gated
 * here like any other, whose `invoke` reads the caller with the home's own
 * readers and calls the tool back through the bag's {@link KitRunner}.
 *
 * The handler never sees an identity, a token or a reader: only the plain
 * {@link KitCallContext} built here. Its outcome comes back as the result the
 * capability answers with, so names, gates, results and pictures are as before.
 *
 * @module services/core/capabilities/kit/kit-capabilities
 */
import type { KitCallContext, KitCallerFacts } from '@dorkos/shared/computer-kit';
import type {
  KitRunner,
  KitRunnerOutcome,
  KitToolDefinition,
} from '../../capability-kit/capability-kit.js';
import { CapabilityToolError } from '../capability-definition.js';
import { scopedKitRunnerFor } from './kit-runner-scope.js';
import { CapabilityImageResult } from '../mcp-envelope.js';
import type {
  CapabilityDefinition,
  CapabilityDeps,
  CapabilityDomain,
} from '../capability-definition.js';
import type { CapabilityHandlerContext } from '../registry.js';

declare module '../capability-definition.js' {
  interface CapabilityDeps {
    /** The computer tools kit: the runner kit tools are called through, and a reader for the caller. */
    kit?: {
      /** Calls a kit tool on the computer that runs it (this process, on a Mac). */
      runner: KitRunner;
      /** The registered agent at a folder, to name the caller by id. */
      agentIdForPath?(agentPath: string): string | undefined;
    };
  }
}

/**
 * What the home vouches for about a call's caller: the agent only while its
 * identity is live, and the chat's folder when the surface carries one.
 *
 * @param context - The handler context the registry built.
 */
export function callerFactsOf(context: CapabilityHandlerContext): KitCallerFacts {
  const identity = context.identity && !context.identity.inactive ? context.identity : undefined;
  return {
    ...(identity ? { agentPath: identity.agentPath, agentName: identity.displayName } : {}),
    ...(context.cwd !== undefined ? { cwd: context.cwd } : {}),
  };
}

/**
 * The plain context a kit call carries.
 *
 * @param deps - The capability bag, for the agent reader.
 * @param context - The handler context the registry built.
 */
export function kitCallContext(
  deps: CapabilityDeps,
  context: CapabilityHandlerContext
): KitCallContext {
  const callerFacts = callerFactsOf(context);
  const agentId = callerFacts.agentPath
    ? deps.kit?.agentIdForPath?.(callerFacts.agentPath)
    : undefined;
  return {
    ...(agentId !== undefined ? { agentId } : {}),
    ...(context.sessionId !== undefined ? { sessionId: context.sessionId } : {}),
    callerFacts,
  };
}

/**
 * The capability's result for a kit outcome; a failed one is thrown as the
 * tool's refusal. An in-process refusal hands its payload over as it was
 * thrown; one that came over the wire carries it as JSON text in `message`.
 */
function resultOf(outcome: KitRunnerOutcome): unknown {
  if (!outcome.ok) {
    if ('payload' in outcome) throw new CapabilityToolError(outcome.payload);
    let payload: unknown;
    try {
      payload = JSON.parse(outcome.message);
    } catch {
      payload = undefined;
    }
    throw new CapabilityToolError(
      payload !== null && typeof payload === 'object'
        ? payload
        : { code: outcome.code, error: outcome.message }
    );
  }
  const image = outcome.images?.[0];
  return image ? new CapabilityImageResult(image, outcome.output) : outcome.output;
}

/** The bag's runner, or a boot-time wiring error. */
function runnerOf(deps: CapabilityDeps, fallback?: KitRunner): KitRunner {
  const runner = deps.kit?.runner ?? fallback;
  if (!runner) throw new Error('A kit capability was invoked without a kit runner in the bag.');
  return runner;
}

/**
 * A kit tool as a capability of the home's registry.
 *
 * @param tool - The kit tool.
 * @param fallback - The runner to use when the bag has none (see {@link kitDomain}).
 */
export function kitCapability(tool: KitToolDefinition, fallback?: KitRunner): CapabilityDefinition {
  const { run: _run, assertDeps: _assertDeps, ...listing } = tool;
  return {
    ...listing,
    invoke: async (deps, input, context) =>
      resultOf(
        // A wire call's scope sends a computer-side kit tool back to its computer (W13).
        await (scopedKitRunnerFor(tool.surfaces.mcp?.toolName) ?? runnerOf(deps, fallback)).call(
          tool.id,
          input,
          kitCallContext(deps, context),
          context.signal
        )
      ),
  };
}

/**
 * A domain of kit tools. It asserts at composition that the bag's runner runs
 * every one of them.
 *
 * @param name - The domain name, each tool's id prefix.
 * @param tools - The kit tools.
 * @param fallback - For a domain listed on every registry (one that needs no
 *   service, like `instructions`): the runner used when the bag carries none.
 */
export function kitDomain(
  name: string,
  tools: readonly KitToolDefinition[],
  fallback?: KitRunner
): CapabilityDomain {
  return {
    name,
    capabilities: tools.map((tool) => kitCapability(tool, fallback)),
    assertDeps(deps) {
      const runner = runnerOf(deps, fallback);
      const missing = tools.find((tool) => !runner.runs(tool.id));
      if (missing) throw new Error(`The kit runner does not run "${missing.id}".`);
    },
  };
}

/**
 * Whether the bag's kit runner runs every capability of a domain, so the
 * registry lists the domain only where its tools can work.
 *
 * @param deps - The capability bag.
 * @param domain - A kit domain.
 */
export function kitRuns(deps: CapabilityDeps, domain: CapabilityDomain): boolean {
  const runner = deps.kit?.runner;
  return runner !== undefined && domain.capabilities.every((c) => runner.runs(c.id));
}

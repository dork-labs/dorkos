/**
 * Kit tools that run on the home only (spec `computer-side-starts-alone` §5.9,
 * ruling 3a): the diff review and the workspace reads are declared with the
 * kit's types but never go through a kit runner. The home runs the handler in
 * this process, after its own check (a chat the caller may read), and filters
 * what the handler returned to what the caller may see (ruling 2a), so the
 * handler returns everything and reads no visibility of its own.
 *
 * @module services/core/capabilities/kit/kit-home-capabilities
 */
import { TOOLS_PORT_INNER_TOOLS_OF } from '@dorkos/shared/tools-port';
import {
  KitImageResult,
  KitToolError,
  type KitHomeExtras,
  type KitHomeToolDefinition,
  type KitToolDefinition,
} from '../../capability-kit/capability-kit.js';
import {
  CapabilityToolError,
  type CapabilityDefinition,
  type CapabilityDeps,
  type CapabilityDomain,
} from '../capability-definition.js';
import { CapabilityImageResult } from '../mcp-envelope.js';
import type { CapabilityHandlerContext } from '../registry.js';
import { kitCallContext } from './kit-capabilities.js';

/** What the home does around a home-only kit tool. */
export interface KitHomeSteps {
  /** Refuse the call before the handler runs; throws the refusal. */
  check?(deps: CapabilityDeps, input: unknown, context: CapabilityHandlerContext): void;
  /** Narrow what the handler returned to what this caller may see. */
  filter?(output: unknown, context: CapabilityHandlerContext): unknown;
  /** Home-side declarations the kit type does not carry (HTTP refusals, a network mode). */
  listing?: Partial<Omit<CapabilityDefinition, 'invoke' | 'id'>>;
}

/**
 * The kit tools that make inner calls (§5.11), read from the door's own pin:
 * only these are handed the tools port's sub-call door, so no other home tool
 * can reach an internal capability.
 */
const SUB_CALLERS: ReadonlySet<string> = new Set(Object.keys(TOOLS_PORT_INNER_TOOLS_OF));

/**
 * The home's live facts of a call, for a home-only kit tool only: never put on
 * the plain kit context, never on the wire.
 *
 * @param context - The handler context the registry built.
 * @param toolId - The kit tool's id, which decides whether it gets the sub-call door.
 */
function homeExtrasOf(context: CapabilityHandlerContext, toolId: string): KitHomeExtras {
  return {
    ...(context.signal ? { signal: context.signal } : {}),
    ...(context.identity
      ? { agent: { name: context.identity.displayName, folder: context.identity.agentPath } }
      : {}),
    ...(context.serverPrincipal ? { serverPrincipal: context.serverPrincipal } : {}),
    ...(context.subCall && SUB_CALLERS.has(toolId) ? { subCall: context.subCall } : {}),
  };
}

/**
 * A home-only kit tool as a capability.
 *
 * @param tool - The kit tool.
 * @param steps - The home's check and filter.
 */
function kitHomeCapability(
  tool: KitToolDefinition | KitHomeToolDefinition,
  steps: KitHomeSteps = {}
): CapabilityDefinition {
  const { run: _run, assertDeps: _assertDeps, ...rest } = tool;
  const { homeOnly: _homeOnly, ...listing } = rest as typeof rest & { homeOnly?: true };
  return {
    ...listing,
    ...steps.listing,
    invoke: async (deps, input, context) => {
      steps.check?.(deps, input, context);
      let result: unknown;
      try {
        const kitDeps = { logger: deps.logger };
        const kitContext = kitCallContext(deps, context);
        result =
          'homeOnly' in tool
            ? await tool.run(kitDeps, input, kitContext, homeExtrasOf(context, tool.id))
            : await tool.run(kitDeps, input, kitContext, context.signal);
      } catch (err) {
        throw err instanceof KitToolError ? new CapabilityToolError(err.payload) : err;
      }
      if (result instanceof KitImageResult)
        return new CapabilityImageResult(result.image, result.payload);
      return steps.filter ? steps.filter(result, context) : result;
    },
  };
}

/**
 * A domain of home-only kit tools.
 *
 * @param name - The domain name.
 * @param tools - The kit tools.
 * @param steps - The home's check and filter, for every tool, or by tool id.
 */
export function kitHomeDomain(
  name: string,
  tools: readonly (KitToolDefinition | KitHomeToolDefinition)[],
  steps: KitHomeSteps | ((toolId: string) => KitHomeSteps) = {}
): CapabilityDomain {
  const stepsOf = typeof steps === 'function' ? steps : () => steps;
  return { name, capabilities: tools.map((tool) => kitHomeCapability(tool, stepsOf(tool.id))) };
}

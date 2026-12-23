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
import {
  KitImageResult,
  KitToolError,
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
 * A home-only kit tool as a capability.
 *
 * @param tool - The kit tool.
 * @param steps - The home's check and filter.
 */
export function kitHomeCapability(
  tool: KitToolDefinition,
  steps: KitHomeSteps = {}
): CapabilityDefinition {
  const { run, assertDeps: _assertDeps, ...listing } = tool;
  return {
    ...listing,
    ...steps.listing,
    invoke: async (deps, input, context) => {
      steps.check?.(deps, input, context);
      let result: unknown;
      try {
        result = await run(
          { logger: deps.logger },
          input,
          kitCallContext(deps, context),
          context.signal
        );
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
  tools: readonly KitToolDefinition[],
  steps: KitHomeSteps | ((toolId: string) => KitHomeSteps) = {}
): CapabilityDomain {
  const stepsOf = typeof steps === 'function' ? steps : () => steps;
  return { name, capabilities: tools.map((tool) => kitHomeCapability(tool, stepsOf(tool.id))) };
}

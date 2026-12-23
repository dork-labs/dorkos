/**
 * A computer tools kit tool: a DorkOS tool whose work happens on the computer,
 * listed and gated on the home and called back from it (spec
 * `computer-side-starts-alone` §5.9, step C15).
 *
 * The definition is narrow on purpose. It carries what the home needs to list
 * and gate the tool (id, words, tier, area, schemas, surfaces) and the
 * computer's handler, and nothing of the space side's capability graph: the
 * home's adapter (`core/capabilities/kit/kit-capabilities.ts`) turns it into a full
 * capability. A handler reads its caller only from {@link KitCallContext}, the
 * facts the home vouched for, and gets the computer's own services from
 * {@link KitDeps}.
 *
 * @module services/core/capability-kit/kit-tool
 */
import type { z } from 'zod';
import type { Logger } from '@dorkos/shared/logger';
import type { CapabilitySurfaces, CapabilityTier } from '@dorkos/shared/capabilities';
import type { KitCallContext, KitOutcome } from '@dorkos/shared/computer-kit';
import type { PermissionAreaId } from '@dorkos/shared/permissions';
import type { KitImageResult } from './kit-results.js';

/**
 * The computer's services a kit handler may use, built once where the
 * computer side is composed. The kernel declares only the logger; each kit
 * tool's file extends this interface with the handle it needs, as the
 * capability bag is extended.
 */
export interface KitDeps {
  /** Structured logger. */
  logger: Logger;
}

/**
 * What a kit handler answers: its plain output, or a picture beside it. A
 * refusal is thrown as a `KitToolError`.
 *
 * @template Out - The plain output.
 */
export type KitToolResult<Out> = Out | KitImageResult;

/**
 * One kit tool. The listing and gating fields mean what they mean on a
 * capability (`CapabilityDefinition`); the home's adapter copies them across.
 *
 * @template In - The Zod input schema type.
 * @template Out - The Zod output schema type.
 */
export interface KitToolDefinition<
  In extends z.ZodType = z.ZodType,
  Out extends z.ZodType = z.ZodType,
> {
  /** Stable `${domain}.${verb}` id, as a capability's. */
  id: `${string}.${string}`;
  /** Human-facing title. */
  title: string;
  /** Model-facing description. */
  description: string;
  /** Permission tier, enforced on the home before the handler runs. */
  tier: CapabilityTier;
  /** The permission area, or `null` with an {@link areaNote}. */
  area: PermissionAreaId | null;
  /** Why an action with `area: null` is always allowed. */
  areaNote?: string;
  /** The input fields an approval card may show. */
  approvalDisplayFields?: readonly string[];
  /** Zod input contract. */
  input: In;
  /** Zod output contract. */
  output: Out;
  /** The surfaces the home lists the tool on. */
  surfaces: CapabilitySurfaces;
  /**
   * Fail at composition when the computer's services lack what this tool needs.
   *
   * @param deps - The computer's services.
   */
  assertDeps?(deps: KitDeps): void;
  /**
   * Run the tool on the computer.
   *
   * @param deps - The computer's services.
   * @param input - The validated input.
   * @param context - Who is calling, as the home vouched for it.
   * @param signal - Ends this call only.
   */
  run(
    deps: KitDeps,
    input: z.infer<In>,
    context: KitCallContext,
    signal?: AbortSignal
  ): Promise<KitToolResult<z.infer<Out>>>;
}

/**
 * Declare a kit tool, type-checking its handler against its schemas, then
 * erasing the generics so a list holds one element type (as `defineCapability`).
 *
 * @param spec - The fully typed declaration.
 */
export function defineKitTool<In extends z.ZodType, Out extends z.ZodType>(
  spec: KitToolDefinition<In, Out>
): KitToolDefinition {
  return spec as unknown as KitToolDefinition;
}

/**
 * A kit refusal from this process's own runner: the wire's failed outcome,
 * plus the handler's payload as it was thrown. `message` is that payload as
 * JSON text, whole. Only the wire's edge (the kit server) cuts it to the
 * wire's bound and drops the payload.
 */
export type KitRefusalWithPayload = Extract<KitOutcome, { ok: false }> & {
  /** What the handler threw with `KitToolError`, untouched. */
  readonly payload: unknown;
};

/**
 * What a kit runner answers: the wire's outcome, or, in process, a refusal
 * that still holds its payload ({@link KitRefusalWithPayload}).
 */
export type KitRunnerOutcome = KitOutcome | KitRefusalWithPayload;

/**
 * The port the home calls kit tools through. On a Mac it is a function call
 * into this process's computer side; to an agent computer it becomes a reverse
 * `tools.call` with the same shapes (spec I7). Everything in and out is plain
 * data: a context, an input, an outcome.
 */
export interface KitRunner {
  /**
   * Whether this computer runs the tool. The home lists a kit tool only where
   * one runs it.
   *
   * @param toolId - The kit tool's id.
   */
  runs(toolId: string): boolean;
  /**
   * Call one kit tool.
   *
   * @param toolId - The kit tool's id.
   * @param input - The arguments, validated again here.
   * @param context - Who is calling.
   * @param signal - Ends this call only.
   */
  call(
    toolId: string,
    input: unknown,
    context: KitCallContext,
    signal?: AbortSignal
  ): Promise<KitRunnerOutcome>;
}

/**
 * A home-only kit tool (spec `computer-side-starts-alone` §5.9, ruling 3a and
 * the lead's ruling on `serverPrincipal`): declared with the kit's types, run
 * only on the home and never through a kit runner. Its handler may read
 * {@link KitHomeExtras}, live facts of the home's call that never go on the
 * plain {@link KitCallContext} and never cross the wire. The browser seat and
 * the Agent browser are home-only until W15.
 *
 * @module services/core/capability-kit/kit-home-tool
 */
import type { z } from 'zod';
import type { KitCallContext } from '@dorkos/shared/computer-kit';
import type { ServerPrincipalProof } from '../connections-lease/index.js';
import type { ToolSubCall } from '../capabilities/context/invocation-context.js';
import type { KitDeps, KitToolDefinition, KitToolResult } from './kit-tool.js';

/** Live facts of a home-side call, handed only to a home-only kit tool. */
export interface KitHomeExtras {
  /** Ends this call only. */
  signal?: AbortSignal;
  /**
   * The agent the presented identity names, live or not, as the call's own
   * identity said it (the Agent browser names who asked, as before).
   */
  agent?: { readonly name: string; readonly folder: string };
  /** The call's process-authenticated principal, when the surface proved one. */
  serverPrincipal?: ServerPrincipalProof;
  /**
   * The tools port's door to this call's inner tools, bound to the same caller
   * and run (§5.11). A live function of the home's call, so never on the wire.
   */
  subCall?: ToolSubCall;
}

/**
 * A home-only kit tool: a kit tool whose handler also receives the home's
 * extras.
 *
 * @template In - The Zod input schema type.
 * @template Out - The Zod output schema type.
 */
export type KitHomeToolDefinition<
  In extends z.ZodType = z.ZodType,
  Out extends z.ZodType = z.ZodType,
> = Omit<KitToolDefinition<In, Out>, 'run'> & {
  /** Marks a tool that never runs through a kit runner. */
  readonly homeOnly: true;
  /**
   * Run the tool on the home.
   *
   * @param deps - The services the home hands it.
   * @param input - The validated input.
   * @param context - Who is calling, as plain data.
   * @param home - The home's live facts of this call.
   */
  run(
    deps: KitDeps,
    input: z.infer<In>,
    context: KitCallContext,
    home: KitHomeExtras
  ): Promise<KitToolResult<z.infer<Out>>>;
};

/**
 * Declare a home-only kit tool, type-checking its handler against its schemas.
 *
 * @param spec - The declaration, without the `homeOnly` mark.
 */
export function defineKitHomeTool<In extends z.ZodType, Out extends z.ZodType>(
  spec: Omit<KitHomeToolDefinition<In, Out>, 'homeOnly'>
): KitHomeToolDefinition {
  return { ...spec, homeOnly: true } as unknown as KitHomeToolDefinition;
}

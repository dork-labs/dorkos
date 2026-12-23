/**
 * A tool's own calls to other DorkOS tools, through the port (spec
 * `computer-side-starts-alone` §5.11).
 *
 * The port hands each call's handler a {@link ToolSubCall} bound to the same
 * caller and run. Each inner call gets its own gate decision, because it is a
 * different capability; it never rides the outer call's. What it may reach is
 * a fixed list ({@link SUB_CALL_TOOLS}), not the agent's own tool list: any
 * other name is `tool_not_found`, exactly as a missing tool is.
 *
 * Every call through the port runs in a call scope ({@link ToolCallScope}) with
 * an id minted before it runs, so an inner call's audit rows can name the outer
 * call (`links.causedBy: call:<id>`) and the outer call's own row can carry the
 * same id. Startup hands the port the scope; the port imports no audit code.
 *
 * @module services/tools-port/sub-call
 */
import { ulid } from 'ulidx';
import type { ToolSubCall } from '../core/capabilities/context/invocation-context.js';

export type { ToolSubCall };

/**
 * The tools a tool may call through the port: the canvas and rooms tools the
 * browser seat reaches (§5.11). A tool joins this list only when a browser-seat
 * call moves onto it.
 */
export const SUB_CALL_TOOLS: ReadonlySet<string> = new Set(['read_canvas']);

/** One call's place in the audit trail. */
export interface ToolCallScopeFacts {
  /** This call's id, minted before it runs. */
  readonly callId: string;
  /** The outer call's id, for an inner call. */
  readonly subCallOf?: string;
}

/**
 * Run a call inside its scope, so every row it records can be linked. Startup
 * hands the audit trail's; without one a call simply runs.
 */
export type ToolCallScope = <T>(facts: ToolCallScopeFacts, run: () => Promise<T>) => Promise<T>;

/** Without a scope, a call simply runs. */
export const noCallScope: ToolCallScope = (_facts, run) => run();

/** A fresh call id. */
export function mintCallId(): string {
  return ulid();
}

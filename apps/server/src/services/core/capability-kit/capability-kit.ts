/**
 * The computer tools kit (spec `computer-side-starts-alone` §5.9, step C15): a
 * kernel module both sides use. A kit tool's handler lives on the computer
 * side; the home lists and gates it and calls it through a {@link KitRunner}.
 * This module imports nothing from the space side.
 *
 * @module services/core/capability-kit/capability-kit
 */
export {
  defineKitTool,
  type KitDeps,
  type KitRefusalWithPayload,
  type KitRunner,
  type KitRunnerOutcome,
  type KitToolDefinition,
  type KitToolResult,
} from './kit-tool.js';
export { KitImageResult, KitToolError } from './kit-results.js';
export {
  defineKitHomeTool,
  type KitHomeExtras,
  type KitHomeToolDefinition,
} from './kit-home-tool.js';
export { createInProcessKitRunner } from './in-process-runner.js';
export type { KitCallContext, KitCallerFacts, KitOutcome } from '@dorkos/shared/computer-kit';

/**
 * One call's kit runner, in place of the bag's (spec `space-computer-contract`
 * §5.4, step W13): a `tools.call` from an agent computer that names a
 * computer-side kit tool is gated on the home as always, and its kit call then
 * goes back to that computer as `kit.call` instead of into this process.
 *
 * The scope names the one tool it is for, by its MCP name, so nothing else
 * the call's gate or handler reaches is sent anywhere.
 *
 * @module services/core/capabilities/kit/kit-runner-scope
 */
import { AsyncLocalStorage } from 'node:async_hooks';
import type { KitRunner } from '../../capability-kit/capability-kit.js';

interface ScopedRunner {
  readonly toolName: string;
  readonly runner: KitRunner;
}

const scope = new AsyncLocalStorage<ScopedRunner>();

/**
 * Run `fn` with `runner` as the kit runner for the tool named `toolName`.
 *
 * @param toolName - The kit tool's MCP name.
 * @param runner - The runner its kit call goes through.
 * @param fn - The call, through the tools port.
 */
export function withKitRunnerFor<T>(toolName: string, runner: KitRunner, fn: () => T): T {
  return scope.run({ toolName, runner }, fn);
}

/**
 * The runner this call's scope names for the tool, or `undefined`.
 *
 * @param toolName - The kit tool's MCP name, when it has one.
 */
export function scopedKitRunnerFor(toolName: string | undefined): KitRunner | undefined {
  const scoped = scope.getStore();
  return scoped && toolName !== undefined && scoped.toolName === toolName
    ? scoped.runner
    : undefined;
}

/**
 * The timer every ask carries and the "Always Allow" facts an approval card
 * carries, read off a raw stream event for the session-stream member.
 *
 * @module services/session/asks/always-allow-fields
 */
import { z } from 'zod';
import { AlwaysAllowBreadthSchema, AlwaysAllowScopeSchema } from '@dorkos/shared/schemas';
import type { AlwaysAllowBreadth, AlwaysAllowScope } from '@dorkos/shared/types';

/**
 * The scope, breadth and changes an approval event names, each only when it is a value
 * the card knows, and whether a program's key started the work.
 *
 * Validated rather than cast: the scope drives the sentence beside "Always
 * Allow" and the breadth decides whether the card offers a whole MCP server
 * (DOR-4101), so a runtime that shipped an unrecognised word would have the card
 * make a promise nobody wrote. An unreadable value is simply absent, which
 * renders as the plain button it always was.
 *
 * @param data - The raw event's data.
 */
export function alwaysAllowFieldsOf(data: Record<string, unknown>): {
  alwaysAllowScope?: AlwaysAllowScope;
  alwaysAllowBreadth?: AlwaysAllowBreadth;
  alwaysAllowAdds?: string[];
  startedByProgram?: boolean;
} {
  const scope = AlwaysAllowScopeSchema.safeParse(data.alwaysAllowScope);
  const breadth = AlwaysAllowBreadthSchema.safeParse(data.alwaysAllowBreadth);
  const adds = z.array(z.string()).safeParse(data.alwaysAllowAdds);
  return {
    ...(scope.success ? { alwaysAllowScope: scope.data } : {}),
    ...(breadth.success ? { alwaysAllowBreadth: breadth.data } : {}),
    ...(adds.success ? { alwaysAllowAdds: adds.data } : {}),
    ...(data.startedByProgram === true ? { startedByProgram: true } : {}),
  };
}

/**
 * The countdown fields every interaction member carries, mapped once.
 *
 * All three kinds are drawn on the same cards and answered the same way, so the
 * timer is read here rather than per-kind: `toQuestionEvent` used to drop the
 * budget its runtime declared while `toApprovalEvent` kept it, which left a live
 * question's card with a deadline it could only count from NOW — restarting the
 * countdown on every remount instead of letting it decay (DOR-1442).
 *
 * `timeoutMs` is carried only when the runtime declared one: an invented budget
 * would draw a deadline nothing enforces (DOR-810).
 */
export function toInteractionTimer(data: Record<string, unknown>): {
  startedAt: number;
  remainingMs: number;
  timeoutMs?: number;
} {
  return {
    startedAt: Number(data.startedAt ?? Date.now()),
    remainingMs: Number(data.remainingMs ?? data.timeoutMs ?? 0),
    ...(data.timeoutMs !== undefined ? { timeoutMs: Number(data.timeoutMs) } : {}),
  };
}

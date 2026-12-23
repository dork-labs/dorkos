/**
 * Which DorkOS tool call a row was recorded under, so a tool's inner calls link
 * to the call that made them (spec `computer-side-starts-alone` §5.11).
 *
 * The tools port runs each call here under an id it minted before the call
 * ran. A row recorded inside an inner call names the outer call
 * (`links.causedBy: call:<outer id>`); once a call has made an inner call, the
 * rows it records after carry its own id in `links.refs` (`dork:call:<id>`),
 * so the outer call's record and its inner rows name one id. One record per
 * call (proof D2) counts the rows with no `call:` cause.
 *
 * @module services/record/audit/call-links/tool-call-scope
 */
import { AsyncLocalStorage } from 'node:async_hooks';
import type { AuditLinks } from '@dorkos/shared/audit-schemas';

/** One call in flight. */
interface CallScope {
  readonly callId: string;
  readonly subCallOf?: string;
  /** Set once this call has made an inner call. */
  madeSubCall: boolean;
}

const storage = new AsyncLocalStorage<CallScope>();

/** The `links.causedBy` an inner call's rows carry. */
export function callCause(callId: string): string {
  return `call:${callId}`;
}

/** The `links.refs` entry an outer call's rows carry once it made an inner call. */
export function callReference(callId: string): string {
  return `dork:call:${callId}`;
}

/**
 * Run one tool call in its scope. The shape the tools port's `callScope` takes.
 *
 * @param facts - The call's id and, for an inner call, the outer call's.
 * @param run - The call.
 */
export function runInToolCallScope<T>(
  facts: { readonly callId: string; readonly subCallOf?: string },
  run: () => Promise<T>
): Promise<T> {
  if (facts.subCallOf !== undefined) {
    const outer = storage.getStore();
    if (outer && outer.callId === facts.subCallOf) outer.madeSubCall = true;
  }
  return storage.run({ ...facts, madeSubCall: false }, run);
}

/**
 * A row's links with its call's added: an inner call's cause, or an outer
 * call's own id once it made an inner call. A cause the writer set stays.
 *
 * @param links - The links the writer set.
 */
export function withToolCallLinks(links: AuditLinks | undefined): AuditLinks | undefined {
  const scope = storage.getStore();
  if (!scope) return links;
  if (scope.subCallOf !== undefined) {
    return links?.causedBy !== undefined
      ? links
      : { ...links, causedBy: callCause(scope.subCallOf) };
  }
  if (!scope.madeSubCall) return links;
  return { ...links, refs: [...(links?.refs ?? []), callReference(scope.callId)] };
}

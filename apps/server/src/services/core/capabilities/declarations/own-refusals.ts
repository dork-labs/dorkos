/**
 * A moved hand route's own refusals, declared once beside its capability (DOR-4978, "own refusal
 * sentences"): each one's status, problem code and literal sentence, from a closed table the
 * capability's `invoke` can only name by key.
 *
 * A hand route answered `problem(c, 'not_found', { detail: 'There is no package source by that
 * name.' })` itself. On the mount, the handler throws `refusals.refuse('SOURCE_NOT_FOUND')`, and the
 * dispatcher (`routes/capability-dispatch.ts`) answers the problem the table declares for that key,
 * on the REST path and on `/invoke` alike: the same status, code and sentence the hand route sent.
 * It is a thin layer over `httpErrors.says` (`refusal-sentences.ts`), so the mount, the OpenAPI
 * document and the compose checks read it as they read any declared sentence: compose refuses a key
 * not in upper case and a code whose status is not the one declared.
 *
 * Over MCP the refusal is `{ error: <the sentence>, code: <the key> }`, so an agent reads the same
 * words. Nothing about the caller is decided here: a refusal is the handler's answer once the
 * mount's bars and gate have let the call through.
 *
 * @module services/core/capabilities/declarations/own-refusals
 */
import type { ProblemCode } from '@dorkos/shared/problem';
import { CapabilityToolError, type CapabilityHttpErrorStatus } from '../capability-definition.js';
import type { CapabilityHttpError } from './refusal-sentences.js';

/** One refusal a hand route answered on its own. */
export interface OwnRefusal {
  /** The status the hand route answered; it must be `code`'s own status on the shared list. */
  readonly status: CapabilityHttpErrorStatus;
  /** The problem code the hand route answered. */
  readonly code: ProblemCode;
  /** The hand route's sentence, word for word. */
  readonly detail: string;
  /** When it is answered, for the OpenAPI document: "no source has that name". */
  readonly when: string;
}

/** A capability's own refusals, by the tool code its handler throws (upper case). */
export type OwnRefusalTable = Readonly<Record<Uppercase<string>, OwnRefusal>>;

/** What {@link ownRefusals} hands back: the declaration and the one way to throw from it. */
export interface OwnRefusals<T extends OwnRefusalTable> {
  /** The capability's `httpErrors`, one status per entry, each with its sentences in `says`. */
  readonly httpErrors: Readonly<Partial<Record<CapabilityHttpErrorStatus, CapabilityHttpError>>>;
  /**
   * The refusal to throw from `invoke`.
   *
   * @param key - Which entry of the table.
   */
  refuse(key: keyof T & string): CapabilityToolError;
}

/**
 * Declare a capability's own refusals.
 *
 * @param table - Every refusal, by the tool code the handler throws. Write it `as const`-shaped
 *   (a literal), so `refuse` takes only its keys.
 * @returns The `httpErrors` to declare and the `refuse` to throw with. Spread `httpErrors` beside
 *   any other the capability documents, never under the same status.
 */
export function ownRefusals<const T extends OwnRefusalTable>(table: T): OwnRefusals<T> {
  const byStatus = new Map<CapabilityHttpErrorStatus, [string, OwnRefusal][]>();
  for (const [key, refusal] of Object.entries(table) as [string, OwnRefusal][]) {
    byStatus.set(refusal.status, [...(byStatus.get(refusal.status) ?? []), [key, refusal]]);
  }
  const httpErrors = Object.fromEntries(
    [...byStatus].map(([status, entries]) => [
      status,
      {
        description: entries.map(([, r]) => `\`${r.code}\`: ${r.when}.`).join(' '),
        says: Object.fromEntries(
          entries.map(([key, r]) => [key, { code: r.code, detail: r.detail }])
        ),
      } satisfies CapabilityHttpError,
    ])
  );
  return {
    httpErrors,
    refuse: (key) => new CapabilityToolError({ code: key, error: (table[key] as OwnRefusal).detail }),
  };
}

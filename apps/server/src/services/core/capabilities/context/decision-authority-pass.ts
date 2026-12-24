/**
 * The `decision-authority` bar's pass (DOR-4978): who the bar saw, the posture a permission write
 * rests on, and the signed-in account's id, if any. Its own module with no imports, so the
 * capability port re-exports its reader without reaching the other bars
 * (`context/owner-authority.ts` runs the bar's half of the handler context).
 *
 * Only the HTTP mount mints one (`routes/capability-person-bars.ts`).
 *
 * @module services/core/capabilities/context/decision-authority-pass
 */

/** What a permission write rests on: login off, or a signed-in person. */
export type DecisionAuthorityPosture = 'local-trust' | 'signed-in-operator';

/**
 * Proof the `decision-authority` bar passed: who it saw, the posture, and the signed-in account's
 * id, if any (never a credential). Its own class, not a person bar pass: it opens no other bar.
 */
export class DecisionAuthorityPassMarker {
  readonly caller: 'person' | 'program';
  readonly posture: DecisionAuthorityPosture;
  readonly userId: string | undefined;
  constructor(caller: 'person' | 'program', posture: DecisionAuthorityPosture, userId?: string) {
    this.caller = caller;
    this.posture = posture;
    this.userId = userId;
    Object.freeze(this);
  }
}

/** An opaque proof the `decision-authority` bar passed. Never a person proof. */
export type DecisionAuthorityPass = DecisionAuthorityPassMarker;

/**
 * Mint the proof, after the `decision-authority` bar passed on the real request.
 * Only the HTTP mount calls this.
 *
 * @param caller - Whether the request carried a program credential.
 * @param posture - The posture the bar reported.
 * @param userId - The account the session gate resolved, if any.
 * @returns The proof.
 */
export function decisionAuthorityPassed(
  caller: 'person' | 'program',
  posture: DecisionAuthorityPosture,
  userId?: string
): DecisionAuthorityPass {
  return new DecisionAuthorityPassMarker(caller, posture, userId);
}

/**
 * The `decision-authority` bar's pass a handler was handed, or `undefined` for any other value:
 * a look-alike object is not one.
 *
 * @param pass - `context.personBar`.
 */
export function decisionAuthorityOf(pass: unknown): DecisionAuthorityPass | undefined {
  return pass instanceof DecisionAuthorityPassMarker ? pass : undefined;
}

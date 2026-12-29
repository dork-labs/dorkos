/**
 * The `space-owner` bar's pass (DOR-4978): this DorkOS's owner, by the author id the bar resolved
 * from verified server state, never from the input. Its own class: it opens no other bar, and no
 * other bar's pass opens this one (`context/owner-authority.ts` runs that half).
 *
 * Only the HTTP mount mints one (`routes/space-owner-bar.ts`).
 *
 * @module services/core/capabilities/context/passes/space-owner-pass
 */
import { PERSON_ONLY_CODE, PERSON_ONLY_MESSAGE } from '@dorkos/shared/capabilities';

import { CapabilityToolError } from '../../mcp-envelope.js';

/** Proof the `space-owner` bar passed. A key never does, so its caller is always the person. */
export class SpaceOwnerPassMarker {
  readonly caller = 'person' as const;
  /** The owner's local author id. */
  readonly ownerAuthorId: string;
  constructor(ownerAuthorId: string) {
    this.ownerAuthorId = ownerAuthorId;
    Object.freeze(this);
  }
}

/** An opaque proof the `space-owner` bar passed. Never a person proof. */
export type SpaceOwnerPass = SpaceOwnerPassMarker;

/**
 * Mint the proof, after the `space-owner` bar passed on the real request. Only the HTTP mount
 * calls this.
 *
 * @param ownerAuthorId - The owner the bar resolved.
 */
export function spaceOwnerPassed(ownerAuthorId: string): SpaceOwnerPass {
  return new SpaceOwnerPassMarker(ownerAuthorId);
}

/**
 * The owner a handler behind the `space-owner` bar acts for.
 *
 * @param pass - `context.personBar`.
 * @returns The owner's local author id.
 * @throws CapabilityToolError `PERSON_ONLY` for anything but this bar's own pass.
 */
export function spaceOwnerOf(pass: unknown): string {
  if (pass instanceof SpaceOwnerPassMarker) return pass.ownerAuthorId;
  throw new CapabilityToolError({ error: PERSON_ONLY_MESSAGE, code: PERSON_ONLY_CODE });
}

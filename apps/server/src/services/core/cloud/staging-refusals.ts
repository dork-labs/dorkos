/**
 * What a move says when its export cannot be staged on this computer, in words a person can act
 * on: shared by the room check (`cloud.check_move_room`, `doors/hosted-space-reads.ts`) and the move
 * start's problem answer (`routes/cloud-communities-common.ts`), so the two say the same.
 *
 * @module services/core/cloud/staging-refusals
 */
import type { ProblemCode } from '@dorkos/shared/problem';
import { noRoomSentence } from '@dorkos/shared/move-sizes';

import type { StagingError } from './community-move-upload.js';

/** Why an export could not be staged: its problem code and fixed sentence. */
export interface StagingRefusal {
  /** The problem code. */
  code: ProblemCode;
  /** What the person reads. */
  detail: string;
  /** Sizes a client may show beside it, in bytes: never in the sentence. */
  extensions?: { neededBytes: number; freeBytes: number };
}

/**
 * Why an export could not be staged, in words a person can act on, with the
 * code that fits it.
 *
 * @param error - The refusal.
 */
export function stagingRefusal(error: StagingError): StagingRefusal {
  switch (error.reason) {
    case 'empty':
      return {
        code: 'invalid_request',
        detail: 'That file is empty. Choose the export you saved.',
      };
    case 'size_unknown':
      return {
        code: 'length_required',
        detail: 'The file arrived without its size. Send it from this computer.',
      };
    case 'no_room':
      return {
        code: 'disk_full',
        detail: 'This computer needs more free space to hold the export.',
        extensions: error.space ?? { neededBytes: 0, freeBytes: 0 },
      };
    case 'space_unknown':
      return {
        code: 'disk_space_unknown',
        detail: 'This disk can’t report its free space. Keep DorkOS’s data on a local disk.',
      };
    case 'size_mismatch':
      return { code: 'invalid_request', detail: 'The file didn’t arrive whole. Try again.' };
  }
}

/**
 * What the room check (`GET /moves/room`, a 200 answer, not an error) tells the
 * person before a byte is sent: the refusal's sentence, with the sizes when
 * there is no room.
 *
 * @param error - The refusal.
 */
export function roomCheckMessage(error: StagingError): string {
  if (error.reason !== 'no_room' || !error.space) return stagingRefusal(error).detail;
  return noRoomSentence(error.space.neededBytes, error.space.freeBytes);
}

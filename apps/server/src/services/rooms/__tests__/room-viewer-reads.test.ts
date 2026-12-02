/**
 * The rooms read methods take a viewer (spec `member-checks` §8.4, G8a): an author id where the
 * viewer goes does not compile, so no caller can ask a read without saying who is viewing.
 */
import { describe, expect, it } from 'vitest';
import type { RoomService } from '../room-service.js';

describe('a rooms read method', () => {
  it('refuses an author id where its viewer goes', () => {
    // Purpose: fails to compile if a read method takes a plain author id again.
    const asks = (service: RoomService) =>
      // @ts-expect-error -- an author id is not a viewer; only the makers build one.
      service.listRooms('an-author-id');
    expect(asks).toBeTypeOf('function');
  });
});

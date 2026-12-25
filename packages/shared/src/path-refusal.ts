/**
 * What a refused path answers with (C23b part 2b): the tool codes the HTTP
 * doors map to problems (`routes/capability-refusals.ts`) and the payload a
 * refusal carries. Pure: plain data in, plain data out, no class and no file
 * read, so the computer's tools and the space's doors both read one table.
 * Each side wraps the payload in its own refusal class (the capability port's
 * on the space, the kit's on the computer) and keeps its own `instanceof`
 * check of the boundary's error.
 *
 * @module shared/path-refusal
 */

/** The tool codes a refused path answers with, each with its problem in `capability-refusals.ts`. */
export const PATH_REFUSAL_CODES = {
  /** A path with a NUL byte: `400 invalid_request`. */
  nullByte: 'PATH_NULL_BYTE',
  /** A path outside the folders DorkOS may use: `403 outside_boundary`. */
  outside: 'PATH_OUTSIDE_BOUNDARY',
  /** A folder the operating system would not let DorkOS read: `403 forbidden`. */
  notReadable: 'FOLDER_NOT_READABLE',
  /** A path that loops, runs through a file or is too long: `400 invalid_request`. */
  unfollowable: 'PATH_UNFOLLOWABLE',
} as const;

/** One refused path's payload: the words the agent reads and the code its door maps. */
export interface PathRefusal {
  error: string;
  code: (typeof PATH_REFUSAL_CODES)[keyof typeof PATH_REFUSAL_CODES];
}

/**
 * The refusal for a path the boundary check refused, from the boundary
 * error's own words and code.
 *
 * @param refused - The boundary error's message and code.
 */
export function boundaryRefusal(refused: { message: string; code: string }): PathRefusal {
  const code =
    refused.code === 'NULL_BYTE'
      ? PATH_REFUSAL_CODES.nullByte
      : refused.code === 'OUTSIDE_BOUNDARY'
        ? PATH_REFUSAL_CODES.outside
        : PATH_REFUSAL_CODES.notReadable;
  return { error: refused.message, code };
}

/**
 * The refusal for a path the operating system could not follow (a loop, a
 * file in the middle, a name too long), or `null` for any other error code.
 *
 * @param errno - The error's `code` (`ELOOP`, `ENOTDIR`, ...), when it has one.
 */
export function unfollowableRefusal(errno: string | undefined): PathRefusal | null {
  if (errno === 'ELOOP' || errno === 'ENOTDIR' || errno === 'ENAMETOOLONG') {
    return { error: 'That path can’t be followed.', code: PATH_REFUSAL_CODES.unfollowable };
  }
  return null;
}

/**
 * The answer a hand route gives for one page of a list (DOR-4982), in the one
 * paging shape: `cursor` and `limit` in the query, `{ <plural noun>: [...],
 * nextCursor }` back. It reads the query, refuses a cursor the list did not
 * give before the list is read (a `400` with `INVALID_CURSOR_DETAIL`, never
 * page one), and cuts the page with {@link keysetPage}.
 *
 * A route whose rows or fields differ by who is reading names the reader in
 * `list` (`pending-approvals:agent`), so a cursor one reader was given is
 * refused to another.
 *
 * @module lib/paging/hand-route-page
 */
import type { Context } from 'hono';
import { problem, validationProblem } from '@dorkos/http-kit';
import { INVALID_CURSOR_DETAIL, PageQuerySchema, type PageQuery } from '@dorkos/shared/paging';
import { readQuery } from '../../http/request-query.js';
import { assertPageCursor, keysetPage, type PageKey } from './keyset-page.js';

/** The refusal {@link answerPage} throws and answers for a cursor its list did not give. */
class InvalidCursorError extends Error {}

const refuse = () => new InvalidCursorError();

/** What {@link answerPage} pages, and how. */
export interface HandRoutePage<T> {
  /** The list's name, bound into its cursors; name the reader when the answer differs by reader. */
  readonly list: string;
  /** The field the page's rows go in, the list's plural noun. */
  readonly noun: string;
  /** Every row the reader may see, filtered; read only once the cursor passed. */
  readonly read: () => readonly T[] | Promise<readonly T[]>;
  /** A row's place in the order: a key that never changes, then its id. */
  readonly keyOf: (row: T) => PageKey;
  /** What the answer holds for a row, when that is not the row itself. */
  readonly show?: (row: T) => unknown;
}

/**
 * A list whose answer carries fields beside its rows (the roster's `warnings`,
 * the scan's `root`), read in the same pass as the rows: they go on every page.
 */
export interface HandRoutePageWith<T> extends Omit<HandRoutePage<T>, 'read'> {
  /** Every row the reader may see, filtered, and the answer's other fields. */
  readonly read: () => Promise<{ rows: readonly T[]; alongside: Record<string, unknown> }>;
}

/**
 * Answer one page of a list, or the `400` for a query it can't page by.
 *
 * @param c - The Hono context, for the query and the answer.
 * @param page - The list, its noun, its rows and their keys.
 */
export async function answerPage<T>(c: Context, page: HandRoutePage<T>): Promise<Response> {
  const query = PageQuerySchema.strict().safeParse(readQuery(c));
  if (!query.success) return validationProblem(c, query.error);
  return answerQueriedPage(c, query.data, {
    ...page,
    read: async () => ({ rows: await page.read(), alongside: {} }),
  });
}

/**
 * Answer one page of a list whose route reads a query of its own beside
 * `cursor` and `limit` (a folder, a filter): the route parses it, and names
 * what it filters by in `list`, so a cursor from another folder is refused.
 *
 * @param c - The Hono context, for the answer.
 * @param query - The page's cursor and size, already parsed.
 * @param page - The list, its noun, its rows with their other fields, and their keys.
 */
export async function answerQueriedPage<T>(
  c: Context,
  query: PageQuery,
  page: HandRoutePageWith<T>
): Promise<Response> {
  try {
    assertPageCursor(page.list, query.cursor, refuse);
    const { rows, alongside } = await page.read();
    const found = keysetPage(page.list, rows, page.keyOf, query, refuse);
    const items = page.show ? found.items.map(page.show) : found.items;
    return c.json({ ...alongside, [page.noun]: items, nextCursor: found.nextCursor });
  } catch (error) {
    if (error instanceof InvalidCursorError) {
      return problem(c, 'invalid_request', { detail: INVALID_CURSOR_DETAIL });
    }
    throw error;
  }
}

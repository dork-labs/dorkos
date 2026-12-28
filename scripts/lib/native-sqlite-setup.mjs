/**
 * Vitest global setup: stop before any test when `better-sqlite3` was built for
 * another Node. See `native-sqlite.mjs` for why that happens.
 */
import { describeMismatch, findMismatch } from './native-sqlite.mjs';

export default function setup() {
  const mismatch = findMismatch();
  if (mismatch) throw new Error(describeMismatch(mismatch));
}

/**
 * A database whose chat rows cannot be written, until they can again.
 *
 * @module startup/computers/tests/chat-rows-refused-fixture
 */
import type { Db } from '@dorkos/db';

/**
 * Refuse every write to a chat's row.
 *
 * @param db - The database.
 * @returns Takes the refusal away.
 */
export function refuseChatRows(db: Db): () => void {
  const writes = ['UPDATE', 'INSERT'];
  for (const write of writes) {
    db.$client.exec(
      `CREATE TRIGGER refuse_${write} BEFORE ${write} ON session_metadata BEGIN SELECT RAISE(ABORT, 'made up'); END`
    );
  }
  return () => writes.forEach((write) => db.$client.exec(`DROP TRIGGER refuse_${write}`));
}

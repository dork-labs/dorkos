import { AsyncLocalStorage } from 'node:async_hooks';
import { CompiledQuery, Kysely, PostgresDialect, type Transaction } from 'kysely';
import type { Pool } from 'pg';

/** What a Better Auth hook check queries through: the pool, or the hook's own transaction. */
export type HookQueryable = Pick<Pool, 'query'>;

/** The Better Auth transaction the current code runs inside, if any. */
const openTransaction = new AsyncLocalStorage<Transaction<unknown>>();

/**
 * The database Better Auth is given: the same Kysely over the same pool it would build from the
 * pool itself, except that each transaction it opens is recorded for the code it runs, so a hook
 * inside one can ask on that transaction's connection ({@link hookConnection}).
 *
 * Better Auth makes a password sign-up (user, password row, first session) and a provider's new
 * account (user and link row) in one transaction, which holds one pool connection while the
 * create hooks run. A hook that asked the pool for a second connection waited on itself as soon
 * as as many sign-ups arrived at once as the pool is wide, and a store with one connection could
 * never take a sign-up at all (DOR-5514).
 */
export function authDatabase(pool: Pool) {
  const db = new Kysely<unknown>({ dialect: new PostgresDialect({ pool }) });
  const begin = db.transaction.bind(db);
  db.transaction = () => {
    const builder = begin();
    const execute = builder.execute.bind(builder);
    builder.execute = <T>(work: (trx: Transaction<unknown>) => Promise<T>) =>
      execute((trx) => openTransaction.run(trx, () => work(trx)));
    return builder;
  };
  return { db, type: 'postgres' as const, transaction: true };
}

/**
 * Where a check inside a Better Auth create hook queries: on the connection of the transaction
 * the hook runs in, or the pool when it runs in none (a sign-in's session, an implicit link).
 * Inside a transaction a check sees the rows it has written so far, as Postgres always shows a
 * transaction its own writes, and any error it raises rolls the sign-up back.
 *
 * Only for reads: a write here commits or rolls back with Better Auth's rows. A hook whose write
 * must stand on its own, as `gateAccountLink`'s does, keeps the pool, and is safe only because
 * Better Auth makes implicit links outside any transaction.
 */
export function hookConnection(pool: Pool): HookQueryable {
  const trx = openTransaction.getStore();
  if (!trx) return pool;
  const query = async (text: string, values?: readonly unknown[]) => {
    const result = await trx.executeQuery(CompiledQuery.raw(text, values ? [...values] : []));
    return {
      rows: result.rows,
      rowCount:
        result.numAffectedRows === undefined ? result.rows.length : Number(result.numAffectedRows),
    };
  };
  // `pg`'s `query` has callback and config-object overloads; the checks use only text and values.
  return { query } as unknown as HookQueryable;
}

/**
 * The stand-in's types match pg's (brief section 3, point 4): one check per type, the same
 * assertions on both backends.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Pool } from 'pg';
import { BACKEND, emptyDatabase } from './backend.ts';

let pool: Pool;
let drop: () => Promise<void>;

beforeAll(async () => {
  const database = await emptyDatabase();
  drop = database.drop;
  pool = new Pool({ connectionString: database.url });
});
afterAll(async () => {
  await pool.end();
  await drop();
});

const one = async (sql: string, values?: unknown[]) =>
  (await pool.query(sql, values)).rows[0] as Record<string, unknown>;

describe(`pg types on ${BACKEND}`, () => {
  it('int8 and count() are strings', async () => {
    expect(
      await one('SELECT 9007199254740993::int8 AS v, count(*) AS c FROM (VALUES (1)) t')
    ).toEqual({ v: '9007199254740993', c: '1' });
  });
  it('int4 is a number', async () => {
    expect((await one('SELECT 42::int4 AS v')).v).toBe(42);
  });
  it('numeric is a string', async () => {
    expect((await one('SELECT 1.50::numeric AS v')).v).toBe('1.50');
  });
  it('bytea is a Buffer, and a Buffer parameter round-trips', async () => {
    const row = await one('SELECT $1::bytea AS v', [Buffer.from([0, 1, 254, 255])]);
    expect(Buffer.isBuffer(row.v)).toBe(true);
    expect([...(row.v as Buffer)]).toEqual([0, 1, 254, 255]);
  });
  it('arrays parse, and array parameters round-trip', async () => {
    expect((await one('SELECT $1::text[] AS v', [['a', 'b,c', 'd"e', null]])).v).toEqual([
      'a',
      'b,c',
      'd"e',
      null,
    ]);
    expect((await one('SELECT $1::int8[] AS v', [[1, 2]])).v).toEqual(['1', '2']);
    expect(
      (await one('SELECT $1::uuid[] AS v', [['5b4f0a5e-0000-4000-8000-000000000001']])).v
    ).toEqual(['5b4f0a5e-0000-4000-8000-000000000001']);
  });
  it('json and jsonb parse; an object parameter is sent as JSON', async () => {
    const row = await one('SELECT $1::jsonb AS b, $2::json AS j', [{ a: [1, 'x'] }, { n: null }]);
    expect(row).toEqual({ b: { a: [1, 'x'] }, j: { n: null } });
    expect((await one('SELECT $1::jsonb AS s', [JSON.stringify('Maya')])).s).toBe('Maya');
  });
  it('timestamptz is a Date, and a Date parameter round-trips', async () => {
    const when = new Date('2026-03-04T05:06:07.089Z');
    const row = await one('SELECT $1::timestamptz AS v', [when]);
    expect(row.v).toBeInstanceOf(Date);
    expect((row.v as Date).toISOString()).toBe(when.toISOString());
  });
  it('bool and null', async () => {
    expect(await one('SELECT true AS t, NULL::text AS n')).toEqual({ t: true, n: null });
  });
  it('several statements answer with one result each', async () => {
    const results = (await pool.query('SELECT 1 AS a; SELECT 2 AS b')) as unknown as Array<{
      rows: unknown[];
    }>;
    expect(results.map((r) => r.rows)).toEqual([[{ a: 1 }], [{ b: 2 }]]);
  });
  it('errors carry the SQLSTATE code', async () => {
    await pool.query('CREATE TABLE u(k text PRIMARY KEY)');
    await pool.query("INSERT INTO u VALUES ('x')");
    await expect(pool.query("INSERT INTO u VALUES ('x')")).rejects.toMatchObject({
      code: '23505',
    });
  });
  it('rowCount follows pg', async () => {
    await pool.query('CREATE TABLE r(k int)');
    expect((await pool.query('INSERT INTO r SELECT generate_series(1,3)')).rowCount).toBe(3);
    expect((await pool.query('SELECT * FROM r')).rowCount).toBe(3);
    expect((await pool.query('UPDATE r SET k = k + 1 WHERE k > 1')).rowCount).toBe(2);
  });
});

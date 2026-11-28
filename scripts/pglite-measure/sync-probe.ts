import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { openStore, syncCounter } from './store.ts';
const base = process.argv[2];
for (const s of (process.env.PROBE_SETTINGS ?? 'A,B,C,D,E').split(',') as Array<
  'A' | 'B' | 'C' | 'D' | 'E'
>) {
  const dir = mkdtempSync(join(base, `probe-${s}-`));
  const { db, report } = await openStore(join(dir, 'pg'), s);
  await db.exec('CREATE TABLE t(id int)');
  syncCounter.calls = 0;
  syncCounter.walDeferred = 0;
  syncCounter.order.length = 0;
  const t0 = performance.now();
  for (let i = 0; i < 200; i++) await db.exec(`INSERT INTO t VALUES (${i})`);
  const ms = performance.now() - t0;
  const commitSyncs = syncCounter.calls;
  const deferred = syncCounter.walDeferred;
  syncCounter.calls = 0;
  await db.exec('CHECKPOINT');
  const ck = syncCounter.calls;
  const order = syncCounter.order.join('');
  console.log(
    JSON.stringify({
      ...report,
      insert200ms: Math.round(ms),
      syncsDuring200Commits: commitSyncs,
      syncsOnCheckpoint: ck,
      walDeferredDuringCommits: deferred,
      checkpointSyncOrder: order,
    })
  );
  await db.close();
  rmSync(dir, { recursive: true, force: true });
}

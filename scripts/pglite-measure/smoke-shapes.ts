/** Start each shape once on an empty throwaway home and print its time to ready. */
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { runFolders, startShape, residentMb, type Shape } from './shapes.ts';

const base = process.argv[2];
const log = process.argv[3];
for (const shape of (process.argv[4] ?? 'today,pglite-only,pglite-space').split(',') as Shape[]) {
  const root = mkdtempSync(join(base, `smoke-${shape}-`));
  const started = await startShape({
    shape,
    folders: runFolders(root),
    port: 7710,
    spacePort: 7711,
    log,
  });
  console.log(
    JSON.stringify({
      shape,
      readyMs: Math.round(started.readyMs),
      rssMb: Math.round(await residentMb(started.pid)),
    })
  );
  await started.stop();
  rmSync(root, { recursive: true, force: true });
}

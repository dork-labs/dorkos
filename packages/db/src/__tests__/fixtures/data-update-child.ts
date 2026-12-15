/**
 * A process that starts the way the server does (the pre-migration snapshot on
 * its main thread, then the migrations in the worker) and prints each step,
 * for the tests that stop it part way. Arguments: database, backup folder,
 * migrations folder, and optionally the step after which the test stop hook
 * ends the process.
 */
import { createDb } from '../../index.js';
import { snapshotBeforeMigrations } from '../../backup.js';
import { runDataUpdate } from '../../data-update/run.js';

const [dbPath, backupsDir, migrationsFolder, stopAfter] = process.argv.slice(2);

const db = createDb(dbPath!);
console.log('step 1/3 backup started');
const snapshot = snapshotBeforeMigrations(db, { dir: backupsDir! });
console.log(`step 1/3 backup ${snapshot ? 'done' : 'not needed'}`);

await runDataUpdate(
  {
    dbPath: dbPath!,
    migrationsFolder: migrationsFolder!,
    afterBackup: true,
    stopAfterStep: stopAfter ? Number(stopAfter) : undefined,
  },
  (event) => {
    const verb = event.type === 'step-start' ? 'started' : 'done';
    console.log(`step ${event.step}/${event.total} ${event.name} ${verb}`);
  },
  { warn: (message) => console.log(message) }
);
db.$client.close();
console.log('update done');

/**
 * A process that runs one real data update and prints each step, for the tests
 * that stop it part way. Arguments: database, backup folder, migrations folder,
 * and optionally the step after which the test stop hook ends the process.
 */
import { runDataUpdate } from '../../data-update/run.js';

const [dbPath, backupsDir, migrationsFolder, stopAfter] = process.argv.slice(2);

const result = await runDataUpdate(
  {
    dbPath: dbPath!,
    backupsDir: backupsDir!,
    migrationsFolder: migrationsFolder!,
    stopAfterStep: stopAfter ? Number(stopAfter) : undefined,
  },
  (event) => {
    if (event.type === 'step-start') {
      console.log(`step ${event.step}/${event.total} ${event.name} started`);
    } else if (event.type === 'step-done') {
      console.log(
        `step ${event.step}/${event.total} ${event.name} ${event.reused ? 'reused' : 'done'}`
      );
    }
  },
  { warn: (message) => console.log(message) }
);
console.log(`update done${result.reused ? ' (backup reused)' : ''}`);

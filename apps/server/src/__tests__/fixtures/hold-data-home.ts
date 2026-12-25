/**
 * E4's other process: the full server's own first startup step
 * (`claimDataDirectory`) on the `DORK_HOME` it is given, then it waits to be
 * stopped. It prints `held` once it holds the data directory.
 *
 * @module __tests__/fixtures/hold-data-home
 */
import { claimDataDirectory } from '../../startup/steps/data-directory.js';
import { createServerRefs, type ServerRefs } from '../../startup/server-refs.js';

const refs = createServerRefs() as ServerRefs;
// The port is only recorded in the lock, never bound; a lock naming port 0 reads as unreadable.
await claimDataDirectory(refs, { PORT: 6987 });
process.stdout.write('held\n');
process.on('SIGTERM', () => {
  refs.releaseInstanceLock?.();
  process.exit(0);
});
setInterval(() => undefined, 60_000);

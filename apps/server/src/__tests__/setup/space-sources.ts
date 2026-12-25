/**
 * Every server test file starts with the space side's chat-birth sources handed to the computer,
 * as the running server has them (C19). The sources register when their module loads, which the
 * server's boot does (pinned by `harness-boot-turn-start-hooks.test.ts`); a test that drives the
 * computer's birth checks directly would otherwise read no sources and fail closed. Only this
 * light module (tables and the shared registry) loads here: a heavier one would load before each
 * test file's own mocks and change what those tests see. A test that needs required room launches
 * imports `rooms/reseat/required-launch-store.ts` itself.
 */
import '../../services/rooms/reseat/chat-birth-sources.js';

// The space's package hash port, filled with this computer's hasher as each boot does
// (`startup/compose/space.ts`): both light modules, file reads and a slot.
import { packageHasher } from '../../services/workspace/package-hash.js';
import { setPackageHasher } from '../../services/marketplace/lib/content-hash.js';

setPackageHasher(packageHasher);

// The clone gate's tree reader, loaded only when a clone is read: it pulls the marketplace package.
import { setTreeReader } from '../../services/workspace/tree-reader.js';

setTreeReader(async (dir) => {
  const { readTreeDisclosures } =
    await import('../../services/core/agent-templates/tree-disclosures.js');
  return readTreeDisclosures(dir);
});

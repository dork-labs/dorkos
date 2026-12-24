/**
 * Every server test file starts with the space side's chat-birth sources and required room
 * launches handed to the computer, as the running server has them (C19, C23b). Each registers
 * when its module loads, which the server's boot does (pinned by
 * `harness-boot-turn-start-hooks.test.ts`); a test that drives the computer's birth checks, the
 * runtime registry or a rekey directly would otherwise read no sources and fail closed. Before
 * C23b the computer's rekey imported the rooms store and so loaded it for every such test; it
 * now reads the store only through `@dorkos/shared/turn-start-hooks`, so it loads here instead.
 * Only these modules (the rooms store, its tables and the shared registry) load here: a heavier
 * one would load before each test file's own mocks and change what those tests see.
 */
import '../../services/rooms/reseat/chat-birth-sources.js';
import '../../services/rooms/reseat/required-launch-store.js';

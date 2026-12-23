/**
 * Every server test file starts with the space side's required room launches and chat-birth
 * sources handed to the computer, as the running server has them (C19). Both register when the
 * store module loads (it loads the sources), which the
 * server's boot does (pinned by `harness-boot-turn-start-hooks.test.ts`); a test that drives the
 * computer's birth writes directly would otherwise read no sources and fail closed, testing
 * nothing it means to.
 */
import '../../services/rooms/reseat/required-launch-store.js';

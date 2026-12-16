export { assertLoopbackOnly as assertSealedLane } from '../../server/src/startup/test-composition/codex-browser-fixture.js';

export const API_PORT = 4671;
export const CLIENT_PORT = 4672;
export const PROVIDER_PORT = 4673;
export const CLIENT_URL = `http://127.0.0.1:${CLIENT_PORT}`;
export const PROVIDER_URL = `http://127.0.0.1:${PROVIDER_PORT}`;
export const PARENT_REPLY = 'Parent reply complete';
export const HELPER_LABEL = '/root/worker';
export const WAKE_REPLY = 'Parent received helper completion';

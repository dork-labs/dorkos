import { afterEach, describe, expect, it } from 'vitest';
import {
  accountSigninState,
  recordAccountSignin,
  resetAccountSignins,
} from '../../../telemetry/account-signin-state.js';
import { storeRuntimeCredential, type StoreCredentialDeps } from '../credentials.js';

afterEach(resetAccountSignins);

/** Save a Codex key the service accepts, with Codex's own CLI answering `ok`. */
const save = (ok: boolean) =>
  storeRuntimeCredential('codex', 'sk-made-up', {
    // Codex keeps its own key, so neither of these is touched.
    store: {} as StoreCredentialDeps['store'],
    config: {} as StoreCredentialDeps['config'],
    applyCodex: async () => ({ ok }),
    checkKey: async () => ({ ok: true, message: 'It works.' }),
  });

describe('a Codex key saved after its sign-in failed', () => {
  it('ends the failure once the key is saved', async () => {
    recordAccountSignin('codex', undefined, 'signed-out');
    await save(true);
    expect(accountSigninState('codex', undefined)).toBe('signed-in');
  });

  it('leaves the failure standing when the key could not be saved', async () => {
    recordAccountSignin('codex', undefined, 'signed-out');
    await expect(save(false)).rejects.toThrow();
    expect(accountSigninState('codex', undefined)).toBe('signed-out');
  });
});

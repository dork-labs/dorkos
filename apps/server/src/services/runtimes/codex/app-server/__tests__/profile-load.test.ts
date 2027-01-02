import { describe, expect, it, vi } from 'vitest';
import {
  CodexLoadGuard,
  CodexLoadRestingError,
  loadWithProtectedProfile,
  type LoadProcess,
} from '../../policy/profile-load.js';
import { CodexRpcTimeoutError } from '../protocol/errors.js';

const params = {
  cwd: '/probe',
  approvalPolicy: 'never' as const,
  approvalsReviewer: 'user' as const,
  permissions: 'dorkos-files-read-only',
  config: {},
};

function processWith(request: () => Promise<unknown>) {
  const abandonLoad = vi.fn();
  const process = {
    client: { request },
    spec: { binary: '/opt/codex', codexHome: '/probe/codex', env: {} },
    abandonLoad,
  } as unknown as LoadProcess;
  return { process, abandonLoad };
}

describe('the binary acknowledges file protection', () => {
  it.each([undefined, null, { id: ':danger-full-access' }])(
    'refuses an absent or different profile: %j',
    async (activePermissionProfile) => {
      const { process } = processWith(async () => ({
        thread: { id: 'thread' },
        activePermissionProfile,
      }));
      await expect(loadWithProtectedProfile(process, 'thread/start', params)).rejects.toThrow(
        'did not confirm'
      );
    }
  );

  it('accepts exactly the profile requested', async () => {
    const result = {
      thread: { id: 'thread' },
      activePermissionProfile: { id: params.permissions },
    };
    const { process } = processWith(async () => result);
    expect(await loadWithProtectedProfile(process, 'thread/start', params)).toBe(result);
  });
});

it('sends nothing when macOS would refuse the list for its length', async () => {
  const platform = Object.getOwnPropertyDescriptor(process, 'platform')!;
  Object.defineProperty(process, 'platform', { value: 'darwin' });
  try {
    const request = vi.fn(async () => ({}));
    const filesystem = Object.fromEntries(
      Array.from({ length: 5_000 }, (_, i) => [`/probe/agent-${i}/**/made-up.txt`, 'deny'])
    );
    const config = { permissions: { [params.permissions]: { filesystem } } };
    await expect(
      loadWithProtectedProfile(processWith(request).process, 'thread/start', { ...params, config })
    ).rejects.toThrow('list of protected files is too long');
    expect(request).not.toHaveBeenCalled();
  } finally {
    Object.defineProperty(process, 'platform', platform);
  }
});

describe('a load that times out', () => {
  it('gives up the process it ran in, and the next try sends nothing', async () => {
    const request = vi.fn(() => Promise.reject(new CodexRpcTimeoutError('thread/start', 60_000)));
    const { process, abandonLoad } = processWith(request);
    const guard = new CodexLoadGuard(() => 0);
    const load = () => loadWithProtectedProfile(process, 'thread/start', params, guard);
    await expect(load()).rejects.toBeInstanceOf(CodexLoadRestingError);
    expect(abandonLoad).toHaveBeenCalledOnce();
    await expect(load()).rejects.toBeInstanceOf(CodexLoadRestingError);
    expect(request).toHaveBeenCalledOnce();
  });
});

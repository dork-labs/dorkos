/** Check host targets before acquiring any Codex process, including a warm one. */
import { turnProtectedRoots } from '../../shared/policy/turn-protected-roots.js';
import { codexPermissionProfile, codexProtectedConfig } from '../policy/protected-profile.js';
import {
  CodexHiddenPathsUnheldError,
  movableHiddenPathFolders,
} from '../policy/full-start-hidden-paths.js';
import { reconcileMountTargets } from '../policy/reconcile-mount-targets.js';
import { refuseMissingWritableTargets } from '../policy/writable-missing-targets.js';
import { prepareProjectFolders } from '../policy/prepare-project-folders.js';
import type { CodexTurnRequest } from './codex-transport.js';

/** Fake-host tests have no native mounts; production always checks them. */
export async function prepareCodexFilePolicy(request: CodexTurnRequest, mountTargets?: false) {
  const policy = request.tools.filePolicy ?? {
    roots: turnProtectedRoots(request.cwd),
    writable: [],
  };
  if (process.platform === 'linux' && mountTargets !== false) {
    await reconcileMountTargets(policy.roots.data);
    if (['bypassPermissions', 'acceptEdits'].includes(request.settings.permissionMode ?? '')) {
      prepareProjectFolders(policy);
      const config = await codexProtectedConfig(request.cwd, policy, request.settings, (targets) =>
        refuseMissingWritableTargets(request.settings, targets, policy)
      );
      if (request.settings.permissionMode === 'bypassPermissions') {
        const profile = (config.permissions as Record<string, { filesystem: object }>)[
          codexPermissionProfile(request.settings)
        ]!;
        const folders = movableHiddenPathFolders(
          profile.filesystem as Parameters<typeof movableHiddenPathFolders>[0]
        );
        if (folders.length > 0) throw new CodexHiddenPathsUnheldError(folders);
      }
    }
  }
  return policy;
}

/**
 * The copy maker's folder half (spec `publish-and-share` §5.1 to §5.3, §5.6,
 * §5.7, step PS2), on the computer side: the files of a folder, or of a given
 * list of paths, that a published page may hold, the files left out and why,
 * and the list's digest. It writes nothing, keeps no row and calls no network.
 *
 * The space side does not import this folder (that would be a new pair across
 * the import boundary). It is handed these functions at startup, the same way
 * every capability domain is handed its service handles.
 *
 * @module services/publishing-copy
 */
export { walkFolderForPublish } from './walk-folder.js';
export { checkPathsForPublish } from './check-paths.js';
export { setPublishProtectedCheck, type PublishProtectedCheck } from './protected-check.js';
export type {
  PublishCopyFailure,
  PublishCopyFile,
  PublishCopyLeftOut,
  PublishCopyLeftOutReason,
  PublishCopyLimits,
  PublishCopyList,
} from './types.js';

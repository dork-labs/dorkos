/**
 * Make the copy a page is published from, for one caller (spec
 * `publish-and-share` §5.1, §5.6): who may copy what, the copy maker's answer
 * through the one port, and the list the publisher is shown with its digest.
 *
 * An agent copies only inside its own folder, naming a path relative to it; a
 * person names the agent whose folder holds the source (the caller table of
 * §5.1). A source outside the folder, or another agent's, answers `not_found`,
 * the same as one that does not exist. So does every other caller: a program
 * holding a key, a caller no door could name, and an agent the registry does
 * not know, since none of them may read an agent's folder (§8.3's `not_found`,
 * "a source this caller may not read"). A canvas document and a mini app answer
 * `not_publishable` with `kind_not_publishable` until steps PS7 and PS8 build them.
 *
 * @module services/publishing/page-copy
 */
import path from 'node:path';
import { publishListDigest } from '@dork-labs/cloud-api';
import {
  PAGE_TITLE_MAX,
  type PageKind,
  type PagePreview,
  type PageSource,
} from '@dorkos/shared/publishing-schemas';

import type { CapabilityHandlerContext } from '../core/capabilities/registry.js';
import type { PublishingDeps } from './publishing-deps.js';
import { sha256Hex, type PublishUploadFile } from './publish-client.js';
import { agentNeeded, copyRefusal, notPublishable, pageNotFound } from './publishing-refusals.js';

/** A copy, ready to publish. */
export interface PageCopy {
  /** The list the publisher is shown, and its digest. */
  readonly preview: PagePreview;
  /** Each file to upload, with its bytes. */
  readonly files: readonly PublishUploadFile[];
  /** The source as recorded: the agent whose folder holds it, named. */
  readonly source: PageSource;
}

/** The title a page gets when none is given: the source's own name. */
function titleOf(sourcePath: string): string {
  const name = path.basename(sourcePath).replace(/\.md$/i, '').trim();
  return (name.length > 0 && name !== '.' ? name : 'Untitled page').slice(0, PAGE_TITLE_MAX);
}

/**
 * Whether the call comes from an agent: a verified identity, an identity it
 * presented that did not verify, or the in-session server, whose every caller
 * is an agent.
 *
 * @param context - The handler's context.
 */
export function isAgentCaller(context: CapabilityHandlerContext): boolean {
  return (
    context.identity !== undefined ||
    context.agentIdentityPresented === true ||
    context.mcpServer === 'in-session'
  );
}

/**
 * Whether the call comes from a person: the person at the app (a trusted
 * caller), or the caller a door named a person (`context.caller`). Never a
 * program holding a key, and never a caller no door could name.
 *
 * @param context - The handler's context.
 */
export function isPersonCalling(context: CapabilityHandlerContext): boolean {
  return context.trusted !== undefined || context.caller?.kind === 'person';
}

/** The folder a caller may copy from, and the agent it belongs to. */
function folderFor(
  deps: PublishingDeps,
  agentId: string | undefined,
  context: CapabilityHandlerContext
): { folder: string; agentId: string } {
  if (isAgentCaller(context)) {
    const folder = context.identity?.agentPath;
    const own = folder ? deps.agentIdOf(folder) : undefined;
    // An agent the registry does not know copies nothing; another agent's folder
    // answers as a missing one.
    if (!folder || !own || (agentId !== undefined && agentId !== own)) throw pageNotFound();
    return { folder, agentId: own };
  }
  // Only a person names an agent (§5.1); any other caller reads no folder.
  if (!isPersonCalling(context)) throw pageNotFound();
  if (agentId === undefined) throw agentNeeded();
  const folder = deps.agentFolderOf(agentId);
  if (!folder) throw pageNotFound();
  return { folder, agentId };
}

/**
 * Copy a source for this caller, through the port.
 *
 * @param deps - The capabilities' deps.
 * @param source - What to copy.
 * @param title - The title to give it; the source's name when absent.
 * @param context - Who is calling.
 */
export async function copyPageSource(
  deps: PublishingDeps,
  source: PageSource,
  title: string | undefined,
  context: CapabilityHandlerContext
): Promise<PageCopy> {
  // PS7 builds canvas documents and PS8 mini apps; until then they cannot be pages.
  if (source.kind === 'mini_app' || !('path' in source)) {
    throw notPublishable('kind_not_publishable');
  }
  const { folder, agentId } = folderFor(deps, source.agentId, context);
  const kind: PageKind = source.kind;
  const copied = await deps.copy.copy({
    agentFolder: folder,
    path: source.path,
    kind: source.kind,
    limits: deps.copyLimits(),
  });
  if (!copied.ok) throw copyRefusal(copied);
  const files = copied.files.map((file) => ({
    file: { path: file.path, sha256: file.sha256, bytes: file.size, contentType: file.contentType },
    bytes: file.bytes,
  }));
  const preview: PagePreview = {
    kind,
    title: title ?? titleOf(source.path),
    files: copied.files.map(({ path: p, size, contentType }) => ({ path: p, size, contentType })),
    leftOut: copied.leftOut.map(({ path: p, reason, words }) => ({ path: p, reason, words })),
    warnings: [...copied.warnings],
    fileCount: files.length,
    totalBytes: copied.files.reduce((sum, file) => sum + file.size, 0),
    // The contract's own digest, so it matches the version DorkOS Publish saves.
    digest: publishListDigest(
      files.map((entry) => entry.file),
      sha256Hex
    ),
  };
  return {
    preview,
    files,
    source:
      source.kind === 'web_files'
        ? { kind: 'web_files', path: source.path, agentId }
        : { kind: 'doc', path: source.path, agentId },
  };
}

/** Single-owner native creation and optional successful-turn location receipts. */
import type { OpenCodeSessionMapper, OpenCodeSessionMapStore } from './session-mapper.js';
import { canonicalDirectory } from '../../../../lib/fs/canonical-directory.js';
import type { Session } from '@dorkos/shared/types';
import type { OpenCodeSessionRegistry } from './session-registry.js';
import { validateBoundaryOrDorkHome } from '../../../../lib/boundary.js';
import { logger, logError } from '../../../../lib/logger.js';

/** Share one native creation across eager registration and a racing first turn. */
export function resolveOpenCodeBinding(
  mapper: OpenCodeSessionMapper,
  binding: Map<string, Promise<string>>,
  sessionId: string,
  cwd: string,
  title?: string
): Promise<string> {
  const existing = mapper.getOpenCodeSessionId(sessionId);
  if (existing !== undefined) return Promise.resolve(existing);
  const inflight = binding.get(sessionId);
  if (inflight) return inflight;
  const creating = mapper
    .ensureSession(sessionId, {
      cwd: canonicalDirectory(cwd),
      ...(title !== undefined ? { title } : {}),
    })
    .finally(() => {
      if (binding.get(sessionId) === creating) binding.delete(sessionId);
    });
  binding.set(sessionId, creating);
  return creating;
}

/** A terminal receipt is optional; unavailable persistence must not fail a live turn. */
export async function rememberCompletedOpenCodeDirectory(
  store: OpenCodeSessionMapStore | undefined,
  sessionId: string,
  ocSessionId: string,
  directory: string,
  nativeIdle: boolean
): Promise<void> {
  if (!nativeIdle || !store?.rememberNativeDirectory) return;
  try {
    const verified = await validateBoundaryOrDorkHome(directory);
    store?.rememberNativeDirectory?.(sessionId, ocSessionId, verified);
  } catch (err) {
    logger.warn('[OpenCode] could not keep the native chat folder', {
      sessionId,
      ...logError(err),
    });
  }
}

/** Merge native and process-local rows; only public list calls may admit cold startup. */
export async function listOpenCodeSessions(
  mapper: OpenCodeSessionMapper,
  registry: OpenCodeSessionRegistry,
  projectDir: string,
  allowColdStart: boolean
): Promise<Session[]> {
  const listed = await mapper.listSessions(canonicalDirectory(projectDir), allowColdStart);
  const byId = new Map(listed.map((session) => [session.id, session]));
  for (const tracked of registry.list(projectDir)) {
    if (!byId.has(tracked.id)) byId.set(tracked.id, tracked);
  }
  const sessions = [...byId.values()];
  for (const session of sessions) registry.overlayTrackedSettings(session);
  return sessions;
}

/** Keep a cold known detail read independent of project-list startup/admission. */
export async function getOpenCodeSession(
  mapper: OpenCodeSessionMapper,
  registry: OpenCodeSessionRegistry,
  projectDir: string,
  sessionId: string
): Promise<Session | null> {
  const sessions = await listOpenCodeSessions(mapper, registry, projectDir, false);
  const listed = sessions.find((session) => session.id === sessionId);
  if (listed) return listed;
  const session = await mapper.getSession(canonicalDirectory(projectDir), sessionId);
  if (session) registry.overlayTrackedSettings(session);
  return session;
}

/** Publish native discovery through the existing live registry without creating a saved row. */
export function publishOpenCodeSessions(
  registry: OpenCodeSessionRegistry,
  sessions: Session[]
): void {
  for (const session of sessions) {
    registry.overlayTrackedSettings(session);
    registry.publishSaved(session);
  }
}

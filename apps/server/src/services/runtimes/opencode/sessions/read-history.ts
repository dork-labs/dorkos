import type { HistoryMessage } from '@dorkos/shared/types';
import { canonicalDirectory } from '../../../../lib/fs/canonical-directory.js';
import { logger, logError } from '../../../../lib/logger.js';
import { readLogBackedHistory } from '../../../session/log-backed-history.js';
import { overlayRecordedHistory } from '../../../session/overlays/recorded-history.js';
import { SessionDiscoveryUnavailableError } from '../../../session/resolution/session-lookup-error.js';
import { isDerivedOpenCodeSessionId, type OpenCodeSessionMapper } from './session-mapper.js';

/** Native history is authoritative. Only an unbound draft may use the EventLog. */
export async function readOpenCodeHistory(
  mapper: OpenCodeSessionMapper,
  runtime: string,
  projectDir: string,
  sessionId: string
): Promise<HistoryMessage[]> {
  try {
    // Model substitutions, compactions and room origins come from DorkOS’s records.
    return overlayRecordedHistory(
      sessionId,
      await mapper.getMessageHistory(canonicalDirectory(projectDir), sessionId)
    );
  } catch (err) {
    if (
      mapper.getOpenCodeSessionId(sessionId) !== undefined ||
      isDerivedOpenCodeSessionId(sessionId)
    )
      throw new SessionDiscoveryUnavailableError(runtime);
    logger.debug(
      '[OpenCodeRuntime] native history read failed — serving durable EventLog fallback',
      logError(err)
    );
    return readLogBackedHistory(sessionId);
  }
}

/**
 * A bridged chat keeps "a stranger spoke here" when its runtime gives it a new id (DOR-4593). The
 * space side listens for the rename itself (`space-turn-wiring.ts`); the dispatcher no longer does.
 */
import { afterEach, expect, it } from 'vitest';
import { eq, sessionMetadata } from '@dorkos/db';
import { createTestDb } from '@dorkos/test-utils/db';
import { setContinuationHoldDb } from '../../../services/core/turn-power/continuation-hold.js';
import { resetSessionKeys } from '../../../services/session/resolution/session-key-registry.js';
import {
  disposeProjector,
  getOrCreateProjector,
  rekeyProjector,
} from '../../../services/session/session-state-projector.js';

const BORN = 'bridged-born';
const RENAMED = 'bridged-renamed';

afterEach(() => {
  disposeProjector(RENAMED);
  setContinuationHoldDb(undefined);
  resetSessionKeys();
});

it('carries a stranger’s mark to the id the chat is known by from now on', () => {
  const db = createTestDb();
  setContinuationHoldDb(db);
  const row = { runtime: null, createdAt: '2026-11-18', launchOrigin: 'relay-binding' };
  db.insert(sessionMetadata)
    .values([
      { ...row, sessionId: BORN, bridgedSender: 'stranger' },
      { ...row, sessionId: RENAMED, bridgedSender: 'vouched' },
    ])
    .run();
  getOrCreateProjector(BORN);

  rekeyProjector(BORN, RENAMED);

  const kept = db
    .select({ sender: sessionMetadata.bridgedSender })
    .from(sessionMetadata)
    .where(eq(sessionMetadata.sessionId, RENAMED))
    .get();
  expect(kept?.sender).toBe('stranger');
});

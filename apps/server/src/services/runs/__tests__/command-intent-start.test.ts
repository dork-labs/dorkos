/**
 * W9 (DOR-5296): a start may carry a command intent instead of words, but the
 * computer face does not run one yet. Until it does, the space face refuses
 * such a start before anything is saved, so a `/compact` can never launch as
 * an empty message or wait in a person's composer.
 */
import { afterEach, beforeEach, expect, it } from 'vitest';
import { createTestDb } from '@dorkos/test-utils/db';
import { getRunRecord, installRunRecord, uninstallRunRecord, type RunRecord } from '../index.js';

let record: RunRecord;

beforeEach(() => {
  installRunRecord(createTestDb(), { epoch: '01BOOTEPOCHCOMPACT000000000' });
  record = getRunRecord()!;
});

afterEach(() => uninstallRunRecord());

it('refuses a /compact start and saves no run, where the typed message is saved', () => {
  const typed = {
    sessionId: 'chat-compact',
    content: 'Hello',
    origin: { kind: 'interactive' },
    tier: 'owner',
  } as const;
  const { content: _words, ...compact } = typed;
  expect(() => record.port.start({ ...compact, commandIntent: { id: 'compact' } })).toThrow(
    expect.objectContaining({ reason: 'invalid_input' })
  );
  // Nothing of the refused start waits ahead of the typed message.
  expect(record.port.start(typed)).toMatchObject({ status: 'queued', queuePosition: 1 });
});

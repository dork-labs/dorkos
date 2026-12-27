/**
 * A chat's "Continued" lines (ADR `261130-135004`, DOR-5190) over the real
 * registry, `session_metadata` and `chat_links` tables: an account move keeps
 * the runtime, so its lines name the accounts; a person's move to another
 * runtime never does. Only the runtimes are doubles.
 */
import { mkdtempSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { sessionMetadata } from '@dorkos/db';
import { FakeAgentRuntime } from '@dorkos/test-utils';
import { createTestDb } from '@dorkos/test-utils/db';
import { initBoundary } from '../../../../lib/boundary.js';
import { runtimeRegistry } from '../../../core/runtime-registry.js';
import { CLAUDE_CODE_CAPABILITIES } from '../../../runtimes/claude-code/runtime-constants.js';
import { CODEX_CAPABILITIES } from '../../../runtimes/codex/runtime-constants.js';
import { writeContinuationSettings } from '../../../core/runtime-seam/save-session-settings.js';
import { ChatLinkStore, setChatLinkStore } from '../chat-link-store.js';
import {
  chatLinks as chatLinkLines,
  continueOnAccount,
  continueOnRuntime,
  installRuntimeMove,
} from '../continue-on-runtime.js';
// Hands the computer a room seat's required launch, as each boot does.
import '../../../rooms/reseat/required-launch-store.js';

let source: string;

beforeEach(async () => {
  await initBoundary(realpathSync(tmpdir()));
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'chat-link-lines-')));
  const db = createTestDb();
  runtimeRegistry.setDb(db);
  for (const [type, modes] of [
    ['claude-code', CLAUDE_CODE_CAPABILITIES.permissionModes],
    ['codex', CODEX_CAPABILITIES.permissionModes],
  ] as const) {
    const runtime = new FakeAgentRuntime(type);
    runtime.getCapabilities.mockReturnValue({
      ...runtime.getCapabilities(),
      type,
      permissionModes: modes,
    });
    runtimeRegistry.register(runtime);
    if (type === 'claude-code') {
      runtime.getMessageHistory.mockResolvedValue([
        { id: 'm1', role: 'user', content: 'Ship the invoice page' },
      ]);
    }
  }
  runtimeRegistry.setDefault('claude-code');
  source = crypto.randomUUID();
  db.insert(sessionMetadata)
    .values({
      sessionId: source,
      runtime: 'claude-code',
      agentPath: home,
      permissionMode: 'default',
      createdAt: new Date().toISOString(),
    })
    .run();
  setChatLinkStore(new ChatLinkStore(db));
  installRuntimeMove({
    carryMarks: vi.fn(),
    registry: runtimeRegistry,
    writeSettings: writeContinuationSettings,
  });
});

afterEach(() => {
  setChatLinkStore(undefined);
  installRuntimeMove(undefined);
  vi.restoreAllMocks();
});

// DOR-5190: an account move keeps the runtime, so its lines name the accounts.
describe('chatLinks', () => {
  const MOVE = {
    from: 'acct-meadow',
    to: 'acct-orchard',
    fromLabel: 'Meadow',
    toLabel: 'Orchard',
    reason: 'signed-out',
  } as const;

  it('names the accounts and why on both chats of an account move', async () => {
    // Purpose: fails if either line of an account move names only the runtime.
    const newId = await continueOnAccount(source, 'signed-out', null);
    // The run record's answer: the accounts of the move that made `newId`.
    const accountsOf = (chat: string, from: string) =>
      chat === newId && from === source ? MOVE : undefined;

    await expect(chatLinkLines(newId, accountsOf)).resolves.toMatchObject({
      continuedFrom: {
        sessionId: source,
        runtime: 'claude-code',
        why: 'account_out',
        accounts: MOVE,
        gone: false,
      },
    });
    await expect(chatLinkLines(source, accountsOf)).resolves.toMatchObject({
      continuedOn: { sessionId: newId, why: 'account_out', accounts: MOVE, more: 0 },
    });
  });

  it('names no account for a person’s move to another runtime', async () => {
    // Purpose: fails if a runtime move's lines read the accounts of a run.
    const moved = await continueOnRuntime(source, 'codex', null);
    const accountsOf = () => MOVE;

    const { continuedFrom } = await chatLinkLines(moved.sessionId, accountsOf);
    const { continuedOn } = await chatLinkLines(source, accountsOf);
    expect(continuedFrom).toMatchObject({ runtime: 'claude-code', why: 'person' });
    expect(continuedFrom).not.toHaveProperty('accounts');
    expect(continuedOn).toMatchObject({ runtime: 'codex', why: 'person' });
    expect(continuedOn).not.toHaveProperty('accounts');
  });
});

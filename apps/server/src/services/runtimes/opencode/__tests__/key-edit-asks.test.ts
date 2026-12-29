/**
 * File edits in work an API key below Full autonomy started, on OpenCode: approved on their own
 * when every file sits in the chat's folder or one the turn may write, else a person answers. The
 * folders and links are real ones in a throwaway folder.
 *
 * @vitest-environment node
 */
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { TurnPermissionCeiling } from '@dorkos/shared/agent-runtime';
import type { StreamEvent } from '@dorkos/shared/types';
import {
  ceilingOnlyKeyRecord,
  KEY_RECORD_LEVEL,
  withKeyRecord,
} from '@dorkos/shared/permission-semantics';
import { holdTestTurnRules, testRunOpts } from '../../../../__tests__/setup/turn-rules-wiring.js';
import { enforceApprovals, PendingApprovalStore } from '../messaging/approvals.js';
import { turnIsHeld } from '../../shared/policy/held-folders.js';
import { OpenCodeSessionRegistry } from '../sessions/session-registry.js';
import type { OpenCodeClientProvider } from '../sessions/session-mapper.js';

const ACT = { asks: 'when-risky', reach: 'edit' } as const;
const FULL = { asks: 'never', reach: 'everything' } as const;
const KEY = withKeyRecord(ACT);
const CHAT = 'key-edits';

let root: string;
let work: string;

beforeEach(async () => {
  root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'oc-key-')));
  work = path.join(root, 'code', 'app');
  for (const folder of ['home/deep/er', 'code/app/src', 'store/a/b/pkg', 'granted']) {
    await fs.mkdir(path.join(root, folder), { recursive: true });
  }
  await fs.symlink(path.join(root, 'home'), path.join(work, 'linked'));
  await fs.symlink(path.join(root, 'home/deep/er'), path.join(work, 'src/deep'));
  await fs.mkdir(path.join(work, 'node_modules'));
  await fs.symlink('../../../store/a/b/pkg', path.join(work, 'node_modules/pkg'));
  await fs.symlink('src', path.join(work, 'inside'));
});
afterEach(async () => {
  await fs.rm(root, { recursive: true, force: true });
});

/** What one ask gets: `approved` on its own, `refused`, or `person` for a card. */
async function answerTo(
  input: Record<string, unknown>,
  turn: { permissionCeiling?: TurnPermissionCeiling; mode?: string; toolName?: string } = {}
): Promise<string> {
  const respond = vi.fn().mockResolvedValue({ data: true });
  const provider = {
    getClient: async () => ({ postSessionIdPermissionsPermissionId: respond }),
  } as unknown as OpenCodeClientProvider;
  const registry = new OpenCodeSessionRegistry();
  registry.register(CHAT, { permissionMode: turn.mode ?? 'acceptEdits' });
  const approvals = new PendingApprovalStore();
  const { runId } = testRunOpts();
  const ceiling = turn.permissionCeiling;
  const bound = ceiling === undefined ? {} : { permissionCeiling: ceiling };
  holdTestTurnRules({ sessionId: CHAT, runId: runId!, ...bound });
  const cards: StreamEvent[] = [];
  for await (const event of enforceApprovals(
    { provider, registry, approvals },
    {
      sessionId: CHAT,
      ocSessionId: 'oc-key',
      cwd: work,
      directory: work,
      permissions: { pendingPermissionSessions: new Map() },
      grants: [{ path: path.join(root, 'granted'), access: 'write' }],
      protectedRoots: {
        cwd: work,
        data: path.join(root, 'dork'),
        home: path.join(root, 'person'),
        accounts: [],
        agentFolders: [work],
        agentHomes: [],
      },
      runId,
      ...bound,
    },
    {
      type: 'approval_required',
      data: {
        toolCallId: 'ask',
        toolName: turn.toolName ?? 'edit',
        input: JSON.stringify(input),
        timeoutMs: 1_000,
        startedAt: Date.now(),
        hasSuggestions: false,
      },
    }
  )) {
    cards.push(event);
  }
  approvals.clearSession(CHAT);
  const sent = respond.mock.calls[0]?.[0]?.body?.response;
  if (sent !== undefined) return sent === 'once' ? 'approved' : 'refused';
  return cards.some((event) => event.type === 'approval_required') ? 'person' : 'nothing';
}

/** The asks a person answers, by what the edit names. */
const OUTSIDE: [string, () => Record<string, unknown>][] = [
  ['a file in a linked folder', () => ({ filepath: `${work}/linked/notes.txt` })],
  ['a parent step past a link', () => ({ filepath: `${work}/src/deep/../../notes.txt` })],
  [
    'a parent step past a package link',
    () => ({ filepath: `${work}/node_modules/pkg/../../../notes.txt` }),
  ],
  ['a new folder in a linked folder', () => ({ filepath: `${work}/linked/new/a/b.txt` })],
  ['a relative path', () => ({ patterns: ['linked/notes.txt'] })],
  [
    'one file of several',
    () => ({
      filepath: 'src/a.ts, linked/b.ts',
      files: [{ filePath: `${work}/src/a.ts` }, { filePath: `${work}/linked/b.ts` }],
    }),
  ],
  [
    'the place a file moves to',
    () => ({ files: [{ filePath: `${work}/src/a.ts`, movePath: `${work}/linked/a.ts` }] }),
  ],
];

/** The asks approved on their own. */
const INSIDE: [string, () => Record<string, unknown>][] = [
  ['an ordinary file', () => ({ filepath: `${work}/src/a.ts` })],
  ['a new file in a new folder', () => ({ filepath: `${work}/docs/new/a.md` })],
  ['a link that stays in the project', () => ({ filepath: `${work}/inside/a.ts` })],
  ['a folder the turn may write', () => ({ filepath: `${root}/granted/a.ts` })],
  [
    'several files and a move',
    () => ({
      filepath: 'src/a.ts, src/b.ts',
      files: [
        { filePath: `${work}/src/a.ts` },
        { filePath: `${work}/src/b.ts`, movePath: `${work}/inside/c.ts` },
      ],
    }),
  ],
];

describe('an edit in a key’s work', () => {
  it.each(OUTSIDE)('goes to a person: %s', async (_name, input) => {
    expect(await answerTo(input(), { permissionCeiling: KEY })).toBe('person');
    // Any one of several bounds counts, and so does the record a carried-on turn has.
    expect(await answerTo(input(), { permissionCeiling: [FULL, KEY] })).toBe('person');
    expect(await answerTo(input(), { permissionCeiling: KEY_RECORD_LEVEL })).toBe('person');
  });

  it.each(INSIDE)('is approved on its own: %s', async (_name, input) => {
    expect(await answerTo(input(), { permissionCeiling: KEY })).toBe('approved');
  });
});

describe('any other turn', () => {
  it('answers as its mode says', async () => {
    const atFull = { permissionCeiling: withKeyRecord(FULL), mode: 'bypassPermissions' } as const;
    for (const [name, input] of [...OUTSIDE, ...INSIDE]) {
      // A person's turn, an agent's at Act, and a key's at Full autonomy.
      expect(await answerTo(input()), name).toBe('approved');
      expect(await answerTo(input(), { permissionCeiling: ACT }), name).toBe('approved');
      expect(await answerTo(input(), atFull), name).toBe('approved');
    }
  });
});

describe('what the key record leaves alone', () => {
  it('is every other ask', async () => {
    const reach = { filepath: `${root}/granted/a.ts`, parentDir: `${root}/granted` };
    for (const toolName of ['external_directory', 'webfetch', 'read']) {
      const plain = await answerTo(reach, { permissionCeiling: ACT, toolName });
      expect(await answerTo(reach, { permissionCeiling: KEY, toolName })).toBe(plain);
    }
  });

  it('is the hold on a turn: the record alone holds nothing', () => {
    const runId = testRunOpts().runId!;
    holdTestTurnRules({ sessionId: CHAT, runId });
    const held = (permissionCeiling?: TurnPermissionCeiling) =>
      turnIsHeld({ sessionId: CHAT, runId, ...(permissionCeiling && { permissionCeiling }) });
    expect(held(KEY_RECORD_LEVEL)).toBe(held());
    expect(held(KEY)).toBe(held(ACT));
    expect(ceilingOnlyKeyRecord([KEY_RECORD_LEVEL, KEY])).toBe(false);
  });
});

/**
 * Trusted sources (spec `fewer-asks` §7.2, §7.3, §10 items 2–4): the one check, and what the mark
 * path does with it. A read from a trusted source writes its `turn.marked` row with
 * `effect: 'trusted'` and does not mark; anything the check cannot vouch for still marks.
 *
 * @vitest-environment node
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createTestDb } from '@dorkos/test-utils/db';
import { auditEvents, type Db } from '@dorkos/db';
import type { AgentRuntime, MessageOpts } from '@dorkos/shared/agent-runtime';
import type { TrustedSource } from '@dorkos/shared/permissions';
import type { StreamEvent } from '@dorkos/shared/types';
import { CLAUDE_CODE_CAPABILITIES } from '../../../../runtimes/claude-code/runtime-constants.js';
import { setContinuationHoldDb } from '../../continuation-hold.js';
import { markRunningTurnOutsider, marksOf, recordTurnLevels } from '../../turn-levels.js';
import { chatEverReadOutsideText, resetLiveOutsiderTurns } from '../../live-outsider-turns.js';
import { markEventsOf, resetMarkRecord, setTurnMarkedSink } from '../mark-record.js';
import { isTrustedSource, setTrustedSourcesPort, trustedSourceFor } from '../trusted-sources.js';
import type { MarkRecordSource } from '../mark-source.js';
import { writeTurnMarkedRow } from '../../../../record/audit/turn-marked-rows.js';
import { resetSessionKeys } from '../../../../session/resolution/session-key-registry.js';
import { resetChosenTurns } from '../../full-autonomy.js';
import { AuditLog } from '../../../../record/audit/audit-log.js';
import { AccountIds } from '../../../../record/audit/account-ids.js';
import { initAuditTrail, resetAuditTrail } from '../../../../record/audit/audit-trail.js';
import {
  clearTestHomes,
  registerTestHomes,
} from '../../../agent-identity/__tests__/agent-home-fixture.js';

const WREN = '/agents/wren';
const STRAY = '/agents/stray';
const AT = '2026-12-21T12:00:00.000Z';

/** Entries as the store holds them. */
const LINEAR: TrustedSource = {
  kind: 'connection',
  connectionId: 'conn-team',
  id: 'ts_aaaaaaaa01',
  addedAt: AT,
};
const GITHUB_ACME: TrustedSource = {
  kind: 'host',
  host: 'github.com',
  path: 'acme',
  id: 'ts_aaaaaaaa02',
  addedAt: AT,
};
const DOCS_HOST: TrustedSource = {
  kind: 'host',
  host: 'docs.example.com',
  id: 'ts_aaaaaaaa03',
  addedAt: AT,
};
const NOTION: TrustedSource = {
  kind: 'mcp-server',
  server: 'notion',
  id: 'ts_aaaaaaaa04',
  addedAt: AT,
};

let list: unknown[];
let db: Db;
let auditDb: Db;
let counter = 0;
const fresh = () => `trusted-${(counter += 1)}`;

/** Owner-made: Wren only. */
function setPort(): void {
  setTrustedSourcesPort({
    appOf: () => undefined,
    unaskedWritesIn: () => false,
    list: () => list,
    ownerMadeAt: (agentPath) => agentPath === WREN,
  });
}

async function turn(sessionId: string, opts?: MessageOpts) {
  const runtime = recordTurnLevels(
    {
      type: 'claude-code',
      getCapabilities: () => CLAUDE_CODE_CAPABILITIES,
      async *sendMessage(): AsyncGenerator<StreamEvent> {
        yield { type: 'done', data: {} } as StreamEvent;
      },
    } as unknown as AgentRuntime,
    () => 'bypassPermissions'
  );
  for await (const _event of runtime.sendMessage(sessionId, 'hi', opts)) {
    // drain
  }
}

function markedRows() {
  return auditDb
    .select()
    .from(auditEvents)
    .all()
    .filter((row) => row.action === 'turn.marked')
    .map((row) => ({
      ...row,
      markSource: (
        JSON.parse(row.change!) as { field: string; after: Record<string, unknown> }[]
      )[0]!.after,
    }));
}

beforeEach(() => {
  list = [];
  setPort();
  db = createTestDb();
  auditDb = createTestDb();
  setContinuationHoldDb(db);
  initAuditTrail({
    log: new AuditLog(auditDb),
    accounts: new AccountIds({ db: auditDb, installId: 'inst-1', readOwnerAccount: () => null }),
  });
  setTurnMarkedSink(writeTurnMarkedRow);
  resetLiveOutsiderTurns();
  resetMarkRecord();
  resetChosenTurns();
  registerTestHomes([WREN, STRAY]);
});
afterEach(() => {
  setTrustedSourcesPort(undefined);
  setContinuationHoldDb(undefined);
  setTurnMarkedSink(undefined);
  resetAuditTrail();
  resetLiveOutsiderTurns();
  resetMarkRecord();
  resetSessionKeys();
  clearTestHomes();
});

const wren = { agentPath: WREN };

describe('isTrustedSource', () => {
  const linearRead: MarkRecordSource = {
    kind: 'connector',
    connectionId: 'conn-team',
    toolkit: 'linear',
  };

  it('trusts nothing while the list is empty, the starting state', () => {
    expect(isTrustedSource(linearRead, wren)).toBe(false);
  });

  it('matches a connection-wide entry by the verified connection only', () => {
    list = [LINEAR];
    expect(trustedSourceFor(linearRead, wren)).toEqual(LINEAR);
    expect(isTrustedSource({ kind: 'connector', connectionId: 'conn-other' }, wren)).toBe(false);
  });

  it('matches a narrowed entry only on the place the read proved, by kind and value', () => {
    const team = '11111111-2222-4333-8444-555555555555';
    list = [{ ...LINEAR, scope: { kind: 'team', value: team } }];
    const proved = (kind: 'team' | 'repo', value: string) =>
      isTrustedSource({ ...linearRead, scope: { kind, value } }, wren);
    expect(proved('team', team)).toBe(true);
    // No proven place, another team, another kind of place, or another account: still marks.
    expect(isTrustedSource(linearRead, wren)).toBe(false);
    expect(proved('team', '66666666-7777-4888-8999-aaaaaaaaaaaa')).toBe(false);
    expect(proved('repo', team)).toBe(false);
    expect(
      isTrustedSource(
        { kind: 'connector', connectionId: 'conn-other', scope: { kind: 'team', value: team } },
        wren
      )
    ).toBe(false);
    // A connection-wide entry still covers every read of its account, proven or not.
    list = [LINEAR];
    expect(proved('team', team)).toBe(true);
  });

  it('gives an agent the owner did not make no global trusted source (bar 4)', () => {
    list = [LINEAR];
    expect(isTrustedSource(linearRead, { agentPath: STRAY })).toBe(false);
    expect(isTrustedSource(linearRead, {})).toBe(false);
  });

  it('trusts nothing with no port, or when the port throws', () => {
    list = [LINEAR];
    setTrustedSourcesPort(undefined);
    expect(isTrustedSource(linearRead, wren)).toBe(false);
    setTrustedSourcesPort({
      appOf: () => undefined,
      unaskedWritesIn: () => false,
      list: () => {
        throw new Error('unreadable');
      },
      ownerMadeAt: () => true,
    });
    expect(isTrustedSource(linearRead, wren)).toBe(false);
  });

  it('reads the list at call time: adding trusts, removing marks again (§8.2.1 option 1)', () => {
    expect(isTrustedSource(linearRead, wren)).toBe(false);
    list = [LINEAR];
    expect(isTrustedSource(linearRead, wren)).toBe(true);
    list = [];
    expect(isTrustedSource(linearRead, wren)).toBe(false);
  });

  it('skips an entry that no longer fits its shape', () => {
    list = [
      { kind: 'connection', connectionId: 'conn-team' },
      { kind: 'author', name: 'x' },
    ];
    expect(isTrustedSource(linearRead, wren)).toBe(false);
  });

  it('matches a host only when the read reached that one host alone', () => {
    list = [DOCS_HOST];
    const web = { kind: 'web', tool: 'WebFetch', host: 'docs.example.com' } as const;
    expect(isTrustedSource({ ...web, soleHost: true }, wren)).toBe(true);
    expect(isTrustedSource(web, wren)).toBe(false);
    expect(isTrustedSource({ ...web, host: 'evil.docs.example.com', soleHost: true }, wren)).toBe(
      false
    );
    const shell = {
      kind: 'shell-network',
      tool: 'Bash',
      verb: 'curl',
      host: 'DOCS.example.com',
    } as const;
    expect(isTrustedSource({ ...shell, soleHost: true }, wren)).toBe(true);
  });

  it('matches a host path only on a repo the command named alone, owner by owner', () => {
    list = [GITHUB_ACME];
    const gh = {
      kind: 'shell-network',
      tool: 'Bash',
      verb: 'gh pr',
      host: 'github.com',
      soleHost: true,
    } as const;
    expect(isTrustedSource({ ...gh, repo: 'Acme/site', soleRepo: true }, wren)).toBe(true);
    expect(isTrustedSource({ ...gh, repo: 'acme/site' }, wren)).toBe(false);
    expect(isTrustedSource({ ...gh, repo: 'acme-evil/site', soleRepo: true }, wren)).toBe(false);
    expect(isTrustedSource(gh, wren)).toBe(false);
    expect(
      isTrustedSource({ kind: 'web', tool: 'WebFetch', host: 'github.com', soleHost: true }, wren)
    ).toBe(false);
  });

  it('trusts an MCP read only at the endpoint its entry was added with, never by name (M3)', () => {
    const read = { kind: 'mcp', tool: 'mcp__notion__search', server: 'notion' } as const;
    const bound = { ...NOTION, endpoint: 'a'.repeat(64) };
    // An entry stored with no endpoint matches nothing, whatever the read says.
    list = [NOTION];
    expect(isTrustedSource(read, wren)).toBe(false);
    expect(isTrustedSource({ ...read, endpoint: 'a'.repeat(64) }, wren)).toBe(false);
    list = [bound];
    expect(isTrustedSource({ ...read, endpoint: 'a'.repeat(64) }, wren)).toBe(true);
    expect(isTrustedSource({ ...read, endpoint: 'b'.repeat(64) }, wren)).toBe(false);
    expect(isTrustedSource(read, wren)).toBe(false);
    expect(isTrustedSource({ kind: 'mcp', tool: 'notion_search' }, wren)).toBe(false);
    expect(
      isTrustedSource({ ...read, server: 'notion-copy', endpoint: 'a'.repeat(64) }, wren)
    ).toBe(false);
  });

  it('matches a local path at or inside the entry, never a sibling that shares its prefix', () => {
    const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'trusted-path-')));
    try {
      fs.mkdirSync(path.join(root, 'team'));
      fs.mkdirSync(path.join(root, 'team-other'));
      list = [
        { kind: 'local-path', path: path.join(root, 'team'), id: 'ts_aaaaaaaa05', addedAt: AT },
      ];
      const read = (p: string) =>
        ({ kind: 'file-place', tool: 'Read', place: 'temp', path: p }) as const;
      expect(isTrustedSource(read(path.join(root, 'team', 'notes.md')), wren)).toBe(true);
      expect(isTrustedSource(read(path.join(root, 'team-other', 'notes.md')), wren)).toBe(false);
      expect(isTrustedSource({ kind: 'file-place', tool: 'Read', place: 'temp' }, wren)).toBe(
        false
      );
      // A room's attachments are anyone-in-the-room's files: no folder entry covers them.
      expect(
        isTrustedSource(
          { ...read(path.join(root, 'team', 'notes.md')), place: 'room-attachments' },
          wren
        )
      ).toBe(false);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it('never trusts a kind no entry can name', () => {
    list = [LINEAR, DOCS_HOST, NOTION];
    for (const kind of [
      'room',
      'chat',
      'memory',
      'dorkos-tool',
      'unknown',
      'carried',
      'previous-turn',
    ] as const) {
      expect(isTrustedSource({ kind } as MarkRecordSource, wren)).toBe(false);
    }
    expect(isTrustedSource({ kind: 'start', startKind: 'stranger' }, wren)).toBe(false);
  });
});

describe('the mark path', () => {
  const linearRead = { kind: 'connector', connectionId: 'conn-team', toolkit: 'linear' } as const;

  it('leaves a turn that read only a trusted source unmarked, and records the read as trusted', async () => {
    list = [LINEAR];
    const chat = fresh();
    await turn(chat, { cwd: WREN });
    markRunningTurnOutsider(chat, WREN, linearRead);

    expect(marksOf(chat, WREN).outsider).not.toBe(true);
    const rows = markedRows();
    expect(rows).toHaveLength(1);
    expect(rows[0]!.markSource).toMatchObject({
      kind: 'connector',
      connectionId: 'conn-team',
      effect: 'trusted',
      trustedEntry: LINEAR.id,
      trustedKind: 'connection',
      trustedMatch: 'conn-team',
    });
    expect(rows[0]!.summary).toBe(
      'A turn read a linear account, a source you trust, so it stays unmarked.'
    );
    // Nothing a card or refusal could link to: the read marked nothing.
    expect(markEventsOf(chat)).toEqual([]);
    // But the chat read it: its history keeps the read, judged when a hold is checked (option 1).
    expect(chatEverReadOutsideText(chat)).toBe(true);
  });

  it('still marks a turn that read a trusted and an untrusted source (§10 item 3)', async () => {
    list = [LINEAR];
    const chat = fresh();
    await turn(chat, { cwd: WREN });
    markRunningTurnOutsider(chat, WREN, linearRead);
    markRunningTurnOutsider(chat, WREN, { kind: 'web', tool: 'WebFetch', host: 'example.com' });

    expect(marksOf(chat, WREN).outsider).toBe(true);
    expect(markedRows().map((row) => row.markSource.effect)).toEqual(['trusted', 'gates']);
  });

  it('marks an agent the owner did not make, whatever the list says (§10 item 4)', async () => {
    list = [LINEAR];
    const chat = fresh();
    await turn(chat, { cwd: STRAY });
    markRunningTurnOutsider(chat, STRAY, linearRead);

    expect(marksOf(chat, STRAY).outsider).toBe(true);
    expect(markedRows()[0]!.markSource.effect).toBe('gates');
  });

  it('marks as before while the list is empty (§10 item 2)', async () => {
    const chat = fresh();
    await turn(chat, { cwd: WREN });
    markRunningTurnOutsider(chat, WREN, linearRead);

    expect(marksOf(chat, WREN).outsider).toBe(true);
    expect(markedRows()[0]!.markSource.effect).toBe('gates');
  });
});

/**
 * The agent id fold read from its own audit entries (DOR-5632): records still
 * under an old name bind on a start with no install id (M1), only the fold's
 * own entries count (P1), two that disagree hold both agents (P2), and a move
 * no install id checked never grants (P3). An install id that is there but is
 * not the one the agents were folded with counts as missing. Real database,
 * real stores, real files in a temp folder.
 */
import { chmodSync, existsSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { AccessControl } from '@dorkos/relay';
import {
  agentIdFoldConfigured,
  installAgentIdFold,
  installRecordedFolds,
  namesAgent,
} from '@dorkos/shared/agent-id-fold';
import {
  INSTANCE_ID_FILENAME,
  getOrCreateInstanceId,
  resetInstanceIdCreationForTests,
} from '../../../../../lib/instance-id.js';
import { ExtensionSecretStore } from '../../../../../lib/secret-store/extension-secrets.js';
import { ActivityService } from '../../../../../services/record/activity/activity-service.js';
import type { AuditInput } from '../../../../../services/record/audit/audit-append.js';
import { ArrivalRecord } from '../../../../../services/core/permissions/arrival-record.js';
import { PersonSetPermissions } from '../../../../../services/core/permissions/person-set-permissions.js';
import { chose } from '../../../../../services/core/permissions/person-set/person-set-write.js';
import { DeclaredReaders } from '../../../../../services/core/turn-power/declared-readers.js';
import {
  agentIdFoldConflictNotice,
  installIdMissingNotice,
} from '../../../../../services/notifications/emitters/install-id-missing.js';
import { finishAgentIdFoldOnBoot, foldAgentIdsOnBoot } from '../../fold-agent-ids.js';
import { loadRecordedFolds, readRecordedFolds } from '../recorded-folds.js';
import {
  CAREFUL_DEFAULTS,
  OLD,
  insertAgent,
  readJson,
  recordFold,
  useFoldWorld,
  writeJson,
} from './fold-fixture.js';

const quiet = { warn: () => {} };
const defaults = () => CAREFUL_DEFAULTS;
const world = useFoldWorld();

const boot = () => foldAgentIdsOnBoot(undefined, { db: world().db, dorkHome: world().home });
const finish = () =>
  finishAgentIdFoldOnBoot(undefined, {
    db: world().db,
    dorkHome: world().home,
    relayDir: world().ctx.relayDir,
    config: world().config,
    activityService: new ActivityService(world().db),
  });

/** A fresh process on the same data folder, with its install id gone or replaced. */
function restartWithoutInstallId(replacedBy?: string): void {
  const file = path.join(world().home, INSTANCE_ID_FILENAME);
  if (replacedBy === undefined) rmSync(file, { force: true });
  else writeFileSync(file, replacedBy);
  installAgentIdFold(undefined);
  installRecordedFolds([]);
  resetInstanceIdCreationForTests();
}

/**
 * Every record a fold must keep binding, under the old name, in folders no
 * move can write: a floor, a pending mark, a declared reader and a deny rule.
 */
function lockedRecords(): { dir: string; relay: string; unlock: () => void } {
  const { db, home } = world();
  const dir = path.join(home, 'permissions');
  const relay = world().ctx.relayDir;
  insertAgent(db, OLD, path.join(home, 'support'));
  writeJson(path.join(dir, 'person-set-agent-permissions.json'), {
    version: 1,
    agents: { [OLD]: { filesAndCommands: 'ask' } },
  });
  writeJson(path.join(dir, 'pending-arrivals.json'), [OLD]);
  writeJson(path.join(dir, 'declared-outside-readers.json'), {
    version: 1,
    agents: { [OLD]: true },
    tasks: {},
  });
  writeJson(path.join(relay, 'access-rules.json'), [
    { from: 'relay.human.>', to: `relay.agent.helpers.${OLD}`, action: 'deny', priority: 10 },
  ]);
  chmodSync(dir, 0o555);
  chmodSync(relay, 0o555);
  return {
    dir,
    relay,
    unlock: () => {
      chmodSync(dir, 0o755);
      chmodSync(relay, 0o755);
    },
  };
}

/** The floor binds, the agent is pending and marked, and the deny rule matches. */
function expectRecordsBind(id: string, dir: string, relay: string): void {
  const floor = path.join(dir, 'person-set-agent-permissions.json');
  expect(new PersonSetPermissions({ file: floor, logger: quiet, defaults }).get(id)).toEqual({
    filesAndCommands: 'ask',
  });
  const pending = path.join(dir, 'pending-arrivals.json');
  expect(new ArrivalRecord({ file: pending, logger: quiet }).isPending(id)).toBe(true);
  const readers = path.join(dir, 'declared-outside-readers.json');
  expect(new DeclaredReaders({ file: readers, logger: quiet }).has('agent', id)).toBe(true);
  const acl = new AccessControl(relay);
  try {
    expect(acl.checkAccess('relay.human.console.a', `relay.agent.helpers.${id}`).allowed).toBe(
      false
    );
  } finally {
    acl.close();
  }
}

/** Write one `agent.id_folded` entry into this test's database. */
const entry = (oldId: string, newId: string, over: Partial<AuditInput> = {}, at?: string) =>
  recordFold(world().db, oldId, newId, over, at);

describe('a start with no install id', () => {
  it('keeps every record under the old name binding the agent, and holds it (M1)', async () => {
    const id = world().fold.newId;
    const { dir, relay, unlock } = lockedRecords();
    try {
      // One start: the rows move, the files cannot.
      expect((await boot()).folded).toEqual([world().fold]);
      expect(await finish()).toEqual([id]);

      restartWithoutInstallId();
      await boot();
      expect(agentIdFoldConfigured()).toBe(false);

      expect(await finish()).toEqual([id]);
      expectRecordsBind(id, dir, relay);
      // What the person is told names only what is surely paused.
      expect(installIdMissingNotice()).toEqual({ file: INSTANCE_ID_FILENAME });
    } finally {
      unlock();
    }
  });

  it('treats an install id that is not the one the agents were folded with as missing', async () => {
    const id = world().fold.newId;
    const { dir, relay, unlock } = lockedRecords();
    try {
      expect((await boot()).folded).toEqual([world().fold]);
      expect(await finish()).toEqual([id]);

      restartWithoutInstallId('another-made-up-install-id');
      await boot();
      expect(agentIdFoldConfigured()).toBe(false);

      expect(await finish()).toEqual([id]);
      expectRecordsBind(id, dir, relay);
      expect(installIdMissingNotice()).toEqual({ file: INSTANCE_ID_FILENAME });
    } finally {
      unlock();
    }
  });

  it('makes no new install id once an agent was folded, even if the file goes', async () => {
    const { db, home } = world();
    insertAgent(db, OLD, path.join(home, 'support'));
    resetInstanceIdCreationForTests();
    expect((await boot()).folded).toEqual([world().fold]);

    rmSync(path.join(home, INSTANCE_ID_FILENAME));
    await getOrCreateInstanceId(home);

    expect(existsSync(path.join(home, INSTANCE_ID_FILENAME))).toBe(false);
  });

  it("records the agent's folder in its fold entry (S-C)", async () => {
    const { db, home } = world();
    insertAgent(db, OLD, path.join(home, 'support'));

    await boot();

    expect(readRecordedFolds(db, undefined).folds).toEqual([
      { ...world().fold, path: path.join(home, 'support'), verified: false, trusted: true },
    ]);
  });

  it('decides "was folded" from the fold\'s entries, not an id\'s shape (S-D)', async () => {
    const { db, home } = world();
    // A shipped id with the zero time part, never folded here: the id is made afresh.
    insertAgent(db, '0000000000JQXYZSH1PPED0000', path.join(home, 'shipped'));
    restartWithoutInstallId();

    await boot();

    expect(existsSync(path.join(home, INSTANCE_ID_FILENAME))).toBe(true);
    expect(installIdMissingNotice()).toBeUndefined();
  });
});

describe("only the fold's own entries count (P1)", () => {
  it('ignores an entry with another actor, an old ULID, or a new id that is not folded', () => {
    const { db } = world();
    const id = world().fold.newId;
    entry(OLD, id, { actor: { accountId: 'acct_someone', kind: 'person', name: 'Someone' } });
    entry('01JQXYZ0THERAGENT000000000', id);
    entry(OLD, '01JQXYZN0TF0DED00000000000');
    // A well-formed entry, as another install would have folded it.
    entry('another-bot', '0000000000ABCDEFGHJKMNPQRS');

    // With no install id to check against, only the shape checks can refuse.
    expect(readRecordedFolds(db, undefined).folds.map((fold) => fold.oldId)).toEqual([
      'another-bot',
    ]);
    installAgentIdFold(undefined);
    loadRecordedFolds(db, undefined);
    expect(namesAgent(OLD, id)).toBe(false);
    expect(namesAgent('another-bot', '0000000000ABCDEFGHJKMNPQRS')).toBe(true);
  });

  it('reads every pair as unchecked when the install id is not the one they were folded with', () => {
    const { db } = world();
    entry('another-bot', '0000000000ABCDEFGHJKMNPQRS');

    const read = readRecordedFolds(db, 'install-made-up-for-boot');

    expect(read.installIdMismatch).toBe(true);
    expect(read.folds).toEqual([
      expect.objectContaining({ oldId: 'another-bot', verified: false, trusted: false }),
    ]);
  });
});

describe('two entries that disagree (P2)', () => {
  it('apply neither, hold both agents, and tell the person', async () => {
    const { db } = world();
    const first = '0000000000ABCDEFGHJKMNPQR1';
    const second = '0000000000ABCDEFGHJKMNPQR2';
    entry(OLD, first);
    entry(OLD, second);
    restartWithoutInstallId();

    await boot();

    // The disputed name limits both agents and grants neither (S1).
    expect(namesAgent(OLD, first)).toBe(true);
    expect(namesAgent(OLD, second)).toBe(true);
    expect(namesAgent(OLD, first, { grants: true })).toBe(false);
    expect(namesAgent(OLD, second, { grants: true })).toBe(false);
    expect(await finish()).toEqual(expect.arrayContaining([first, second]));
    expect(agentIdFoldConflictNotice()).toMatchObject({ conflict: true });
    expect(readRecordedFolds(db, undefined).held).toEqual(expect.arrayContaining([first, second]));
  });

  it('keeps every limit under the disputed name binding both agents, and grants neither', async () => {
    const { db, home } = world();
    const first = '0000000000ABCDEFGHJKMNPQR1';
    const second = '0000000000ABCDEFGHJKMNPQR2';
    const dir = path.join(home, 'permissions');
    const relay = world().ctx.relayDir;
    insertAgent(db, first, path.join(home, 'first'));
    insertAgent(db, second, path.join(home, 'second'));
    entry(OLD, first, {}, path.join(home, 'first'));
    entry(OLD, second, {}, path.join(home, 'second'));
    const floor = path.join(dir, 'person-set-agent-permissions.json');
    writeJson(floor, { version: 1, agents: { [OLD]: { areas: { rooms: 'blocked' } } } });
    const readers = path.join(dir, 'declared-outside-readers.json');
    writeJson(readers, { version: 1, agents: { [OLD]: true }, tasks: {} });
    writeJson(path.join(relay, 'access-rules.json'), [
      // A grant under the old name, over a deny every agent here is under.
      { from: `relay.agent.helpers.${OLD}`, to: 'relay.human.>', action: 'allow', priority: 30 },
      { from: 'relay.agent.helpers.>', to: 'relay.human.>', action: 'deny', priority: 20 },
      { from: 'relay.human.>', to: `relay.agent.helpers.${OLD}`, action: 'deny', priority: 10 },
    ]);
    const secrets = new ExtensionSecretStore('mcp-oauth', home);
    await secrets.set(`${OLD}:mail:tokens`, '{"access_token":"made-up"}');
    restartWithoutInstallId();

    await boot();
    expect(await finish()).toEqual(expect.arrayContaining([first, second]));

    const acl = new AccessControl(relay);
    try {
      for (const id of [first, second]) {
        const record = new PersonSetPermissions({ file: floor, logger: quiet, defaults });
        expect(record.get(id)).toEqual({ areas: { rooms: 'blocked' } });
        expect(new DeclaredReaders({ file: readers, logger: quiet }).has('agent', id)).toBe(true);
        expect(acl.checkAccess('relay.human.console.a', `relay.agent.helpers.${id}`).allowed).toBe(
          false
        );
        expect(acl.checkAccess(`relay.agent.helpers.${id}`, 'relay.human.console.a').allowed).toBe(
          false
        );
        expect(await secrets.has(`${id}:mail:tokens`)).toBe(false);
      }
    } finally {
      acl.close();
    }
    // A write for one agent carries its limit along, and leaves the disputed
    // entry binding the other.
    new PersonSetPermissions({ file: floor, logger: quiet, defaults }).apply(
      first,
      chose({ filesAndCommands: 'ask' })
    );
    const after = new PersonSetPermissions({ file: floor, logger: quiet, defaults });
    expect(after.get(first)).toEqual({ areas: { rooms: 'blocked' }, filesAndCommands: 'ask' });
    expect(after.get(second)).toEqual({ areas: { rooms: 'blocked' } });
  });

  it('counts two old ids for one new id as a conflict, even from one folder', async () => {
    const { db, home } = world();
    const id = '0000000000ABCDEFGHJKMNPQR1';
    const folder = path.join(home, 'support');
    insertAgent(db, id, folder);
    entry(OLD, id, {}, folder);
    entry('other-bot', id, {}, folder);
    restartWithoutInstallId();

    await boot();

    expect(namesAgent(OLD, id, { grants: true })).toBe(false);
    expect(namesAgent('other-bot', id, { grants: true })).toBe(false);
    expect(await finish()).toEqual(expect.arrayContaining([id]));
    expect(agentIdFoldConflictNotice()).toMatchObject({ conflict: true, folders: [folder] });
  });

  it('still holds both agents when the rest of the disk half fails', async () => {
    const { db } = world();
    const first = '0000000000ABCDEFGHJKMNPQR1';
    const second = '0000000000ABCDEFGHJKMNPQR2';
    entry(OLD, first);
    entry(OLD, second);
    restartWithoutInstallId();
    await boot();
    // The disk half's first read of the database fails; nothing after it runs.
    vi.spyOn(db.$client, 'prepare').mockImplementationOnce(() => {
      throw new Error('disk I/O error');
    });

    expect(await finish()).toEqual(expect.arrayContaining([first, second]));
  });
});

describe('a move no install id checked (P3)', () => {
  it('carries limits forward, drops nothing, and grants only on a pair its folder backs', async () => {
    const { db, home } = world();
    const id = world().fold.newId;
    const secrets = new ExtensionSecretStore('mcp-oauth', home);
    await secrets.set(`${OLD}:mail:tokens`, '{"access_token":"made-up"}');
    const pending = path.join(home, 'permissions', 'pending-arrivals.json');
    writeJson(pending, [OLD]);
    insertAgent(db, id, path.join(home, 'support'));
    // An entry from before S-C names no folder, so nothing backs it.
    entry(OLD, id);
    restartWithoutInstallId();
    await boot();

    expect(await finish()).toEqual([]);

    expect(readJson(pending)).toEqual([OLD, id]);
    expect(await secrets.has(`${id}:mail:tokens`)).toBe(false);
    expect(await secrets.has(`${OLD}:mail:tokens`)).toBe(true);

    // Its own folder backs the pair: the sign-in moves with it.
    entry(OLD, id, {}, path.join(home, 'support'));
    installRecordedFolds([]);
    await boot();
    await finish();
    expect(await secrets.has(`${id}:mail:tokens`)).toBe(true);
  });

  it("holds a person's entry on an unbacked pair to the defaults, and keeps its limits", async () => {
    const { db, home } = world();
    const id = world().fold.newId;
    const floor = path.join(home, 'permissions', 'person-set-agent-permissions.json');
    const full = { filesAndCommands: 'autonomy', areas: { rooms: 'allowed' } };
    writeJson(floor, { version: 1, agents: { [OLD]: full } });
    insertAgent(db, id, path.join(home, 'support'));
    entry(OLD, id);
    restartWithoutInstallId();
    await boot();
    await finish();
    const record = () =>
      new PersonSetPermissions({ file: floor, logger: quiet, defaults: () => CAREFUL_DEFAULTS });

    // Not carried under the new id, where it would read as written.
    expect(readJson(floor)).toEqual({ version: 1, agents: { [OLD]: full } });
    expect(record().get(id)).toBeUndefined();

    writeJson(floor, { version: 1, agents: { [OLD]: { areas: { rooms: 'blocked' } } } });
    expect(record().get(id)).toEqual({ areas: { rooms: 'blocked' } });

    // A pair its own folder backs applies the entry as written.
    writeJson(floor, { version: 1, agents: { [OLD]: full } });
    entry(OLD, id, {}, path.join(home, 'support'));
    installRecordedFolds([]);
    await boot();
    expect(record().get(id)).toEqual(full);
  });
});

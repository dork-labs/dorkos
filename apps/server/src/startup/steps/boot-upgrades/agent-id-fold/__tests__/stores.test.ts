/**
 * Each store outside the database that names an agent by id moves with its
 * folded id (DOR-5604), one row per store, and a permission that cannot move
 * holds the agent instead of letting it widen. Real files in a temp folder.
 */
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { AccessControl } from '@dorkos/relay';
import { ExtensionSecretStore } from '../../../../../lib/secret-store/extension-secrets.js';
import { ArrivalRecord } from '../../../../../services/core/permissions/arrival-record.js';
import { PersonSetPermissions } from '../../../../../services/core/permissions/person-set-permissions.js';
import { DeclaredReaders } from '../../../../../services/core/turn-power/declared-readers.js';
import { AGENT_ID_STORES } from '../stores.js';
import { OLD, readJson, useFoldWorld, writeJson, CAREFUL_DEFAULTS } from './fold-fixture.js';

const world = useFoldWorld();
const quiet = { warn: () => {} };
const OTHER = '01JQXYZ0THERAGENT000000000';

/** Run one store's move for the world's fold. */
async function move(name: string): Promise<void> {
  const store = AGENT_ID_STORES[name]!;
  expect(store.outcome).toBe('moved');
  await store.move!(world().ctx, world().fold);
}

describe('the permission records', () => {
  it("keeps a person's Blocked floor binding the agent under its new id", async () => {
    const file = path.join(world().home, 'permissions', 'person-set-agent-permissions.json');
    writeJson(file, { version: 1, agents: { [OLD]: { areas: { files: 'blocked' } } } });

    await move('person-set-agent-permissions.json');

    const record = new PersonSetPermissions({
      file,
      logger: quiet,
      defaults: () => CAREFUL_DEFAULTS,
    });
    expect(record.get(world().fold.newId)).toEqual({ areas: { files: 'blocked' } });
    expect(record.get(OLD)).toBeUndefined();
  });

  it('keeps an agent waiting for its screen waiting', async () => {
    const file = path.join(world().home, 'permissions', 'pending-arrivals.json');
    writeJson(file, [OLD, '01JQXYZ0THERAGENT000000000']);

    await move('pending-arrivals.json');

    const record = new ArrivalRecord({ file, logger: quiet });
    expect(record.isPending(world().fold.newId)).toBe(true);
    expect(record.pendingIds()).not.toContain(OLD);
  });

  it.each([
    ['observed-agent-permissions.json', ['permissions', 'observed-agent-permissions.json']],
    ['observed-agent-execution.json', ['permissions', 'observed-agent-execution.json']],
    ['agent-seen-versions.json', ['state', 'agent-seen-versions.json']],
  ])('moves the %s entry', async (name, parts) => {
    const file = path.join(world().home, ...parts);
    writeJson(file, { [OLD]: 'seen', other: 'kept' });

    await move(name);

    expect(readJson(file)).toEqual({ other: 'kept', [world().fold.newId]: 'seen' });
  });

  it('keeps an agent that said it reads outside text marked, and its tasks by name', async () => {
    const file = path.join(world().home, 'permissions', 'declared-outside-readers.json');
    writeJson(file, {
      version: 1,
      agents: { [OLD]: true },
      tasks: {},
      taskNames: { [JSON.stringify([OLD, 'inbox'])]: true },
    });

    await move('declared-outside-readers.json');

    expect(readJson(file)).toMatchObject({
      agents: { [world().fold.newId]: true },
      taskNames: { [JSON.stringify([world().fold.newId, 'inbox'])]: true },
    });
  });

  it('reads every permission record through the fold, so an entry not yet moved still binds', () => {
    const dir = path.join(world().home, 'permissions');
    writeJson(path.join(dir, 'person-set-agent-permissions.json'), {
      version: 1,
      agents: { [OLD]: { areas: { files: 'blocked' } } },
    });
    writeJson(path.join(dir, 'pending-arrivals.json'), [OLD]);
    writeJson(path.join(dir, 'declared-outside-readers.json'), {
      version: 1,
      agents: { [OLD]: true },
      tasks: {},
    });
    const id = world().fold.newId;

    expect(
      new PersonSetPermissions({
        file: path.join(dir, 'person-set-agent-permissions.json'),
        logger: quiet,
        defaults: () => CAREFUL_DEFAULTS,
      }).get(id)
    ).toEqual({ areas: { files: 'blocked' } });
    const arrivals = new ArrivalRecord({
      file: path.join(dir, 'pending-arrivals.json'),
      logger: quiet,
    });
    expect(arrivals.isPending(id)).toBe(true);
    // The boot retry screens the agent by its id now (N-c).
    expect(arrivals.pendingIds()).toEqual([id]);
    expect(
      new DeclaredReaders({
        file: path.join(dir, 'declared-outside-readers.json'),
        logger: quiet,
      }).has('agent', id)
    ).toBe(true);
  });

  it("writes every permission record through the fold, so a person's clear outlasts the next move (S-3)", async () => {
    const dir = path.join(world().home, 'permissions');
    const files = {
      floor: path.join(dir, 'person-set-agent-permissions.json'),
      pending: path.join(dir, 'pending-arrivals.json'),
      readers: path.join(dir, 'declared-outside-readers.json'),
    };
    // A move that failed left each record under the old name.
    writeJson(files.floor, { version: 1, agents: { [OLD]: { filesAndCommands: 'autonomy' } } });
    writeJson(files.pending, [OLD]);
    writeJson(files.readers, { version: 1, agents: { [OLD]: true }, tasks: {} });
    const id = world().fold.newId;

    new PersonSetPermissions({
      file: files.floor,
      logger: quiet,
      defaults: () => CAREFUL_DEFAULTS,
    }).apply(id, { kind: 'follow-preset' });
    new ArrivalRecord({ file: files.pending, logger: quiet }).clear(id);
    new DeclaredReaders({ file: files.readers, logger: quiet }).clearByPerson('agent', id);
    // The next start moves each record again.
    for (const name of [
      'person-set-agent-permissions.json',
      'pending-arrivals.json',
      'declared-outside-readers.json',
    ]) {
      await move(name);
    }

    expect(
      new PersonSetPermissions({
        file: files.floor,
        logger: quiet,
        defaults: () => CAREFUL_DEFAULTS,
      }).get(id)
    ).toBeUndefined();
    expect(new ArrivalRecord({ file: files.pending, logger: quiet }).isPending(id)).toBe(false);
    expect(new DeclaredReaders({ file: files.readers, logger: quiet }).has('agent', id)).toBe(
      false
    );
  });
});

describe('the grants and secrets', () => {
  it('moves the config keys that hold agent ids, and nothing else', async () => {
    const { values } = world().config;
    values.cloud = { credits: { agents: [OLD, 'keep'], offer: 'none' } };
    values.extensions = { forwardAgents: { 'mini-app': [OLD] }, enabled: [] };
    values.harness = {
      approvedFolderConfig: [`${OLD}@folder-config-abc`],
      refusedFolderConfig: [],
      approvedFolderConfigParts: { [OLD]: { hooks: 'h', mcpJson: 'm', manifest: 'f' } },
    };
    values.permissions = {
      approvedFolderAllows: [`${OLD}@folder-allows-abc`],
      refusedFolderAllows: [`${OLD}@folder-allows-def`],
      approvedFolderAllowRules: { [OLD]: ['Bash(ls)'] },
    };

    await move('config.json');

    const id = world().fold.newId;
    expect(values.cloud).toEqual({ credits: { agents: [id, 'keep'], offer: 'none' } });
    expect(values.extensions).toEqual({ forwardAgents: { 'mini-app': [id] }, enabled: [] });
    expect(values.harness).toEqual({
      approvedFolderConfig: [`${id}@folder-config-abc`],
      refusedFolderConfig: [],
      approvedFolderConfigParts: { [id]: { hooks: 'h', mcpJson: 'm', manifest: 'f' } },
    });
    expect(values.permissions).toEqual({
      approvedFolderAllows: [`${id}@folder-allows-abc`],
      refusedFolderAllows: [`${id}@folder-allows-def`],
      approvedFolderAllowRules: { [id]: ['Bash(ls)'] },
    });
  });

  it("moves the agent's MCP sign-ins, and leaves another agent's", async () => {
    const store = new ExtensionSecretStore('mcp-oauth', world().home);
    await store.set(`${OLD}:mail:tokens`, '{"access_token":"made-up"}');
    await store.set('01JQXYZ0THERAGENT000000000:mail:tokens', '{"access_token":"other"}');

    await move('extension-secrets/mcp-oauth.json');

    expect(await store.get(`${world().fold.newId}:mail:tokens`)).toBe('{"access_token":"made-up"}');
    expect(await store.has(`${OLD}:mail:tokens`)).toBe(false);
    expect(await store.has('01JQXYZ0THERAGENT000000000:mail:tokens')).toBe(true);
  });

  it("moves the agent's direct-message setting in each space", async () => {
    const file = path.join(world().home, 'communities', 'remote', 'agent-dms.json');
    writeJson(file, { 'space\u0000owner': [OLD, '01JQXYZ0THERAGENT000000000'] });

    await move('agent-dms.json');

    expect(readJson(file)).toEqual({
      'space\u0000owner': ['01JQXYZ0THERAGENT000000000', world().fold.newId].sort(),
    });
  });

  it("renames the agent's own browser profile folder, sign-ins and all", async () => {
    const from = path.join(world().home, 'browser-profiles', `agent-${OLD}`);
    mkdirSync(from, { recursive: true });
    writeFileSync(path.join(from, 'Cookies'), 'made-up');

    await move('browser-profiles/agent-<id>');

    const to = path.join(world().home, 'browser-profiles', `agent-${world().fold.newId}`);
    expect(readdirSync(to)).toEqual(['Cookies']);
    expect(existsSync(from)).toBe(false);
  });

  it('moves the browser folder over an empty one an earlier start made under the new id (N-b)', async () => {
    const root = path.join(world().home, 'browser-profiles');
    const from = path.join(root, `agent-${OLD}`);
    const to = path.join(root, `agent-${world().fold.newId}`);
    mkdirSync(from, { recursive: true });
    mkdirSync(to, { recursive: true });
    writeFileSync(path.join(from, 'Cookies'), 'made-up');

    await move('browser-profiles/agent-<id>');

    expect(readdirSync(to)).toEqual(['Cookies']);
    expect(existsSync(from)).toBe(false);
  });
});

describe('Relay', () => {
  it("moves the agent's mail with its owner, and only its own mailbox", async () => {
    const mailboxes = path.join(world().ctx.relayDir, 'mailboxes');
    const mine = path.join(mailboxes, `relay.agent.helpers.${OLD}`);
    mkdirSync(path.join(mine, 'new'), { recursive: true });
    writeFileSync(path.join(mine, 'new', 'm1.json'), '{}');
    writeFileSync(path.join(mine, '.owner'), 'relay.human.console.person');
    mkdirSync(path.join(mailboxes, `relay.agent.helpers.not-${OLD}`, 'new'), { recursive: true });

    await move('relay/mailboxes/<subject>');

    const theirs = path.join(mailboxes, `relay.agent.helpers.${world().fold.newId}`);
    expect(readdirSync(path.join(theirs, 'new'))).toEqual(['m1.json']);
    expect(readFileSync(path.join(theirs, '.owner'), 'utf-8')).toBe('relay.human.console.person');
    expect(readdirSync(mailboxes).sort()).toEqual(
      [`relay.agent.helpers.${world().fold.newId}`, `relay.agent.helpers.not-${OLD}`].sort()
    );
  });

  it('points the access rules, the session and the chat bindings at the new id', async () => {
    const relay = world().ctx.relayDir;
    writeJson(path.join(relay, 'access-rules.json'), [
      { from: `relay.agent.helpers.${OLD}`, to: 'relay.agent.>', action: 'allow', priority: 1 },
    ]);
    writeJson(path.join(relay, 'agent-sessions.json'), { [OLD]: { sdkSessionId: 's' } });
    writeJson(path.join(relay, 'bindings.json'), { bindings: [{ id: 'b', agentId: OLD }] });

    await move('relay/access-rules.json');
    await move('agent-sessions.json');
    await move('bindings.json');

    const id = world().fold.newId;
    expect(readJson(path.join(relay, 'access-rules.json'))).toEqual([
      { from: `relay.agent.helpers.${id}`, to: 'relay.agent.>', action: 'allow', priority: 1 },
    ]);
    expect(readJson(path.join(relay, 'agent-sessions.json'))).toEqual({
      [id]: { sdkSessionId: 's' },
    });
    expect(readJson(path.join(relay, 'bindings.json'))).toEqual({
      bindings: [{ id: 'b', agentId: id }],
    });
  });

  it("keeps a person's deny binding the new id when the rules could not move (S-1)", async () => {
    const relay = world().ctx.relayDir;
    writeJson(path.join(relay, 'access-rules.json'), [
      { from: 'relay.human.>', to: `relay.agent.helpers.${OLD}`, action: 'deny', priority: 10 },
    ]);
    const acl = new AccessControl(relay);
    try {
      const id = world().fold.newId;
      expect(acl.checkAccess('relay.human.console.a', `relay.agent.helpers.${id}`).allowed).toBe(
        false
      );
      expect(acl.checkAccess('relay.human.console.a', `relay.agent.helpers.${OTHER}`).allowed).toBe(
        true
      );
    } finally {
      acl.close();
    }
  });
});

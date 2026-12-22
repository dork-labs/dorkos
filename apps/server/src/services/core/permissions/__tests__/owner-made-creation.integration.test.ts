/**
 * Where the owner-made record is written, and where it is not (spec
 * `fewer-asks` §7.3, Security's tests): the real creation pipeline, a real
 * `MeshCore` with its discovery and reconciler, the real `create_agent`
 * handler, and the record on disk. Nothing an agent can put in a manifest
 * (a forged or edited `createdBy`) reaches the record.
 *
 * Real config and filesystem, sealed in one temp tree like
 * `agent-creator-usage-event.test.ts`.
 *
 * @vitest-environment node
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { MeshCore } from '@dorkos/mesh';
import { RelayCore } from '@dorkos/relay';
import { createTestDb } from '@dorkos/test-utils/db';
import { createAgentWorkspace } from '../../agent-creator.js';
import { initConfigManager } from '../../config-manager.js';
import { initBoundary } from '../../../../lib/boundary.js';
import { runWithAuditActor } from '../../../record/audit/audit-context.js';
import { createCreateAgentHandler } from '../../operator/agent-tools/create-agent-tool.js';
import { markRunningTurnOutsider } from '../../turn-power/turn-levels.js';
import { ensureDorkBot } from '../../../mesh/ensure-dorkbot.js';
import { decideRegistration, registrationAllowed } from '../../auth/registration-policy.js';
import type { AgentToolDeps } from '../../agent-tool-kit/agent-tool-kit.js';
import { OwnerMadeRecord } from '../owner-made-record.js';
import { ownerMadeRecord, setOwnerMadeRecord } from '../../owner-made.js';
import { PERSON_ONLY_DATA_PATHS } from '../../protected-paths/protected-paths.js';

/** The id the owner is known by in these tests; any string a manifest could carry. */
const OWNER_ID = 'install:test-install';

let tmpRoot: string;
let dorkHome: string;
let relay: RelayCore;
let mesh: MeshCore;
let record: OwnerMadeRecord;

beforeEach(async () => {
  tmpRoot = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'owner-made-int-')));
  dorkHome = path.join(tmpRoot, 'dork-home');
  await fs.mkdir(dorkHome);
  await fs.mkdir(path.join(tmpRoot, 'fake-home'));
  vi.stubEnv('DORK_HOME', dorkHome);
  vi.stubEnv('HOME', path.join(tmpRoot, 'fake-home'));
  initConfigManager(dorkHome);
  await initBoundary(tmpRoot);
  relay = new RelayCore({ dataDir: path.join(tmpRoot, 'relay') });
  mesh = new MeshCore({ db: createTestDb(), relayCore: relay, defaultScanRoot: tmpRoot });
  record = new OwnerMadeRecord({
    file: path.join(dorkHome, 'permissions', 'owner-made-agents.json'),
    logger: { warn: vi.fn() },
    // As boot wires it: the registry's agent in a folder.
    agentAt: (folder) => mesh.getByPath(folder),
  });
  setOwnerMadeRecord(record);
});

afterEach(async () => {
  setOwnerMadeRecord(undefined);
  mesh.close();
  await relay.close();
  vi.unstubAllEnvs();
  await fs.rm(tmpRoot, { recursive: true, force: true });
});

const dirFor = (name: string) => path.join(tmpRoot, 'agents', name);

/** Rewrite one field of an agent's manifest on disk, as an agent's own file tools could. */
async function editManifest(dir: string, edit: Record<string, unknown>): Promise<void> {
  const file = path.join(dir, '.dork', 'agent.json');
  const manifest = JSON.parse(await fs.readFile(file, 'utf8')) as Record<string, unknown>;
  await fs.writeFile(file, JSON.stringify({ ...manifest, ...edit }, null, 2));
}

/**
 * The real `create_agent` handler, run as the named agent the registry's scope
 * would name, from a turn on its own chat (marked first when asked).
 */
async function createAgentAs(
  caller: { id: string; dir: string },
  name: string,
  opts: { marked?: boolean } = {}
): Promise<string> {
  const deps = {
    meshCore: mesh,
    coreReach: { createAgentWorkspace, agentCreationRefusal: () => undefined },
  } as unknown as AgentToolDeps;
  const sessionId = `chat-of-${name}`;
  if (opts.marked) markRunningTurnOutsider(sessionId, caller.dir);
  const result = await runWithAuditActor(
    { actor: { accountId: caller.id, kind: 'agent', name: 'Caller' }, surface: 'mcp' },
    () =>
      createCreateAgentHandler(deps)(
        { name, directory: dirFor(name) },
        { sessionId, agentPath: caller.dir }
      )
  );
  const text = (result as { content: { text: string }[] }).content[0]?.text ?? '{}';
  return (JSON.parse(text) as { id: string }).id;
}

/** An agent a person made, as a creator. */
async function personMade(name: string): Promise<{ id: string; dir: string }> {
  const made = await createAgentWorkspace({ name, directory: dirFor(name) }, mesh, {
    madeByPerson: true,
  });
  return { id: made.manifest.id, dir: dirFor(name) };
}

describe('who writes the owner-made record', () => {
  it('records the agent a person makes', async () => {
    const made = await createAgentWorkspace({ name: 'scout', directory: dirFor('scout') }, mesh, {
      madeByPerson: true,
    });
    expect(record.isOwnerMade(made.manifest.id)).toBe(true);
  });

  it('records an agent made with create_agent by an owner-made agent, and not by any other', async () => {
    const lead = await personMade('lead');
    const stranger = await createAgentWorkspace(
      { name: 'stranger', directory: dirFor('stranger') },
      mesh
    );

    const worker = await createAgentAs(lead, 'worker');
    const strangersChild = await createAgentAs(
      { id: stranger.manifest.id, dir: dirFor('stranger') },
      'strangers-child'
    );

    expect(record.isOwnerMade(worker)).toBe(true);
    expect(record.isOwnerMade(stranger.manifest.id)).toBe(false);
    expect(record.isOwnerMade(strangersChild)).toBe(false);
  });

  it('makes but does not record an agent created with create_agent in a marked turn', async () => {
    const lead = await personMade('lead-marked');

    const child = await createAgentAs(lead, 'read-outside', { marked: true });

    expect(mesh.get(child)).toBeDefined();
    expect(record.isOwnerMade(child)).toBe(false);
  });

  it('records nothing for an agent DorkOS could not name', async () => {
    const child = await createAgentAs(
      { id: 'unregistered:0123456789abcdef', dir: dirFor('nobody') },
      'orphan'
    );
    expect(record.isOwnerMade(child)).toBe(false);
  });

  it('records nothing for an agent when the caller did not check its turn', async () => {
    const lead = await personMade('lead-unchecked');
    const made = await runWithAuditActor(
      { actor: { accountId: lead.id, kind: 'agent', name: 'Lead' }, surface: 'http' },
      () => createAgentWorkspace({ name: 'unchecked', directory: dirFor('unchecked') }, mesh)
    );
    expect(record.isOwnerMade(made.manifest.id)).toBe(false);
  });

  it('never takes a person from the audit scope: only the create route says a person asked', async () => {
    // A scope that names the owner records nothing: only the create route's
    // person bar says a person made an agent.
    const made = await runWithAuditActor(
      { actor: { accountId: OWNER_ID, kind: 'person', name: 'Owner' }, surface: 'app' },
      () => createAgentWorkspace({ name: 'quiet', directory: dirFor('quiet') }, mesh)
    );
    expect(record.isOwnerMade(made.manifest.id)).toBe(false);
  });

  it('does not count an adopted folder whose manifest names the owner as its creator', async () => {
    // A folder the agent's tools (or a cloned repo) wrote, claiming the owner made it.
    const dir = dirFor('forged');
    await createAgentWorkspace({ name: 'forged', directory: dir }, undefined);
    await editManifest(dir, { id: '01KQ0000000000000000000000', createdBy: OWNER_ID });

    await mesh.syncFromDisk(dir);

    expect(mesh.get('01KQ0000000000000000000000')?.createdBy).toBe(OWNER_ID);
    expect(record.isOwnerMade('01KQ0000000000000000000000')).toBe(false);
  });

  it('does not count a marketplace install, even when its caller says a person asked', async () => {
    const dir = dirFor('packaged');
    await fs.mkdir(path.join(dir, '.dork'), { recursive: true });
    const fresh = await createAgentWorkspace(
      { name: 'packaged', directory: dir, skipTemplateDownload: true },
      mesh,
      { marketplace: true, madeByPerson: true }
    );
    await editManifest(dir, { createdBy: OWNER_ID });
    const adopted = await createAgentWorkspace(
      { name: 'packaged', directory: dir, skipTemplateDownload: true },
      mesh,
      { marketplace: true, madeByPerson: true }
    );

    expect(adopted.manifest.id).toBe(fresh.manifest.id);
    expect(record.isOwnerMade(fresh.manifest.id)).toBe(false);
  });

  it('keeps its answer when the reconciler syncs an edited createdBy into the registry', async () => {
    const mine = await createAgentWorkspace({ name: 'mine', directory: dirFor('mine') }, mesh, {
      madeByPerson: true,
    });
    const theirs = await createAgentWorkspace(
      { name: 'theirs', directory: dirFor('theirs') },
      mesh
    );
    await editManifest(dirFor('mine'), { createdBy: 'someone-else' });
    await editManifest(dirFor('theirs'), { createdBy: OWNER_ID });

    await mesh.reconcileOnStartup();

    // The registry took both edits; the record took neither.
    expect(mesh.get(theirs.manifest.id)?.createdBy).toBe(OWNER_ID);
    expect(mesh.get(mine.manifest.id)?.createdBy).toBe('someone-else');
    expect(record.isOwnerMade(theirs.manifest.id)).toBe(false);
    expect(record.isOwnerMade(mine.manifest.id)).toBe(true);
  });

  it('stops counting a removed agent, so a folder reusing its id is a newcomer', async () => {
    // The line `startup/steps/core-routes.ts` adds to the unregister cascade.
    mesh.onUnregister((agentId) => ownerMadeRecord()?.forget(agentId));
    const made = await createAgentWorkspace({ name: 'gone', directory: dirFor('gone') }, mesh, {
      madeByPerson: true,
    });
    expect(record.isOwnerMade(made.manifest.id)).toBe(true);

    await mesh.unregister(made.manifest.id);

    expect(record.isOwnerMade(made.manifest.id)).toBe(false);
  });

  it('does not follow its id to another folder, with no unregister on the way', async () => {
    const made = await createAgentWorkspace({ name: 'home', directory: dirFor('home') }, mesh, {
      madeByPerson: true,
    });
    const manifestFile = path.join(dirFor('home'), '.dork', 'agent.json');
    const manifest = await fs.readFile(manifestFile, 'utf8');
    // The first folder loses its manifest and a copy turns up elsewhere: mesh calls it a move.
    await fs.rm(manifestFile);
    const copy = path.join(tmpRoot, 'scratch', 'copy');
    await fs.mkdir(path.join(copy, '.dork'), { recursive: true });
    await fs.writeFile(path.join(copy, '.dork', 'agent.json'), manifest);

    await mesh.syncFromDisk(copy);

    expect(mesh.getByPath(copy)?.id).toBe(made.manifest.id);
    expect(record.isOwnerMade(made.manifest.id)).toBe(false);
  });
});

describe('what an agent cannot reach', () => {
  it("keeps the record's file where no agent's file or shell tools may write, at any level", () => {
    const file = 'permissions/owner-made-agents.json';
    const guarded = PERSON_ONLY_DATA_PATHS.some(
      (entry) =>
        entry.root === 'data' &&
        entry.deny === 'write' &&
        entry.belowFull === undefined &&
        (entry.kind === 'file' ? entry.path === file : file.startsWith(`${entry.path}/`))
    );
    expect(guarded).toBe(true);
  });

  it('is written by the two creation paths alone: no route, tool or other module calls it', async () => {
    const serverSrc = path.resolve(import.meta.dirname, '../../../..');
    const writers: string[] = [];
    for await (const entry of fs.glob('**/*.ts', { cwd: serverSrc })) {
      if (entry.includes('__tests__')) continue;
      const text = await fs.readFile(path.join(serverSrc, entry), 'utf8');
      if (/\.recordCreation\(/.test(text)) writers.push(entry);
    }
    // The creation pipeline, and DorkBot's mint at boot (`ensureDorkBot`'s callback).
    expect(writers.sort()).toEqual([
      'services/core/agent-creator.ts',
      'startup/steps/search-relay-mesh.ts',
    ]);
  });

  // Security pin: the person bar is "a person", not "the owner". That is the same thing only
  // while an install holds one account. If this fails, make the bar owner-only first.
  it('stays one account per install, so the person bar can only be the owner', () => {
    const roles = ['computer', 'hub', 'agent-computer'] as const;
    const callers = [
      'in-process',
      'provisioning',
      { kind: 'this-computer', route: 'local' },
      { kind: 'other-device', route: 'tunnel', reason: 'not-loopback' },
      { kind: 'relayed', route: 'relay' },
      { kind: 'hub', route: 'hub' },
    ] as unknown as Parameters<typeof registrationAllowed>[1][];
    for (const role of roles) {
      for (const caller of callers) {
        const mode = decideRegistration({ caller, hasUsers: true, role });
        expect(registrationAllowed(mode, caller), `${role} lets a second account in`).toBe(false);
      }
    }
  });
});

describe('DorkBot', () => {
  it('is recorded as DorkOS-made when it is minted, and the agents it makes follow the agent rule', async () => {
    let minted: string | undefined;
    // The callback `startup/steps/search-relay-mesh.ts` passes.
    await ensureDorkBot(mesh, dorkHome, (agentId, folder) => {
      minted = agentId;
      ownerMadeRecord()?.recordCreation(agentId, { kind: 'dorkos' }, folder);
    });
    expect(minted).toBeDefined();
    const dorkbot = { id: minted ?? '', dir: path.join(dorkHome, 'agents', 'dorkbot') };
    expect(record.isOwnerMade(dorkbot.id)).toBe(true);

    expect(record.isOwnerMade(await createAgentAs(dorkbot, 'helper'))).toBe(true);
    expect(record.isOwnerMade(await createAgentAs(dorkbot, 'marked', { marked: true }))).toBe(
      false
    );
  });

  it('is not recorded when it already existed', async () => {
    await ensureDorkBot(mesh, dorkHome);
    const told = vi.fn();
    await ensureDorkBot(mesh, dorkHome, told);
    expect(told).not.toHaveBeenCalled();
  });
});

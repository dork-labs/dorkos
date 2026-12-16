/** The receipt binds publisher-owned Home skill files to one verified install. */
import { createHash } from 'node:crypto';
import { mkdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { expect, it, onTestFinished } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { noopLogger } from '@dorkos/shared/logger';
import { AgentHomeSchema } from '@dorkos/shared/agent-facts';
import { homeSkillToolDeps } from '../../../startup/agent-tool-reach/home-skill-tool-deps.js';
import { runtimeHiddenToolNames } from '../../../startup/agent-tool-reach/loopback-hidden-tools.js';
import { composeDorkOsCapabilityRegistry } from '../../core/self-description/dorkos-registry.js';
import { setProtectedAccountRoots } from '../../core/protected-paths/protected-path-roots.js';
import { liveTurnFixture } from '../../connectors/principal/__tests__/runtime-tool-turn.fixture.js';
import { clearTestHomes } from '../../core/agent-identity/__tests__/agent-home-fixture.js';
import { renderAgentToolGuidance } from '../../runtimes/shared/tools/agent-tool-guidance.js';
import { agentToolsTestServer } from '../../runtimes/connector-mcp/__tests__/agent-tools-test-server.js';
import { ensureSnapshot } from '../../extensions/pin/extension-snapshots.js';
import * as reader from '../lib/installed-home-skill-reader.js';
import { verifyLandedHomeSkillFiles } from '../lib/home-skill-receipt.js';
import { installFolderDigest } from '../lib/install-digest.js';
import { readInstallMetadata } from '../installed-metadata.js';
import {
  assetPath,
  bodyPath,
  confirmedHomeSkillFixture,
  reference,
  skillAssetPath,
  skillReference,
} from './confirmed-home-skill-fixture.js';

async function fixture() {
  const f = await confirmedHomeSkillFixture();
  onTestFinished(() => rm(f.root, { recursive: true, force: true }));
  return f;
}

const hash = (bytes: Buffer) => 'sha256:' + createHash('sha256').update(bytes).digest('hex');

it('records only the verified skill and its declared asset, and replaces the generation on reinstall', async () => {
  const f = await fixture();
  const approved = await f.approval();
  const installed = await f.installer.install(f.req, approved);
  const [record] = await f.records();
  const receipt = record?.homeSkillReceipt;
  expect(record).toMatchObject({
    projectPath: f.req.projectPath,
    installRoot: installed.installPath,
    installDigest: installed.installDigest,
    commitSha: 'a'.repeat(40),
  });
  expect(receipt).toEqual({
    generation: expect.any(String),
    contentHash: approved.contentHash,
    skills: [
      {
        body: {
          path: bodyPath,
          hash: hash(await readFile(path.join(installed.installPath, bodyPath))),
        },
        assets: [
          {
            reference,
            path: assetPath,
            hash: hash(await readFile(path.join(installed.installPath, assetPath))),
          },
          {
            reference: skillReference,
            path: skillAssetPath,
            hash: hash(await readFile(path.join(installed.installPath, skillAssetPath))),
          },
        ],
      },
    ],
  });
  expect((await readInstallMetadata(installed.installPath))?.installGeneration).toBe(
    receipt!.generation
  );
  expect(JSON.stringify(installed)).not.toContain(receipt!.generation);
  const installedAsset = path.join(installed.installPath, assetPath);
  const publisherBytes = await readFile(installedAsset);
  await writeFile(installedAsset, 'Edited after the install');
  expect(
    await verifyLandedHomeSkillFiles(
      installed.installPath,
      record!.installDigest!,
      f.req.name,
      receipt!.skills
    )
  ).toEqual([]);
  await writeFile(installedAsset, publisherBytes);

  await f.installer.install({ ...f.req, force: true });
  const [unapproved] = await f.records();
  expect(unapproved?.homeSkillReceipt).toBeUndefined();
  const unapprovedGeneration = (await readInstallMetadata(installed.installPath))
    ?.installGeneration;
  expect(unapprovedGeneration).toEqual(expect.any(String));
  expect(unapprovedGeneration).not.toBe(receipt!.generation);

  await f.installer.install({ ...f.req, force: true }, approved);
  const [current] = await f.records();
  expect(current?.homeSkillReceipt).toMatchObject({
    contentHash: approved.contentHash,
    generation: expect.any(String),
  });
  expect(current?.homeSkillReceipt?.generation).not.toBe(receipt!.generation);
  expect((await readInstallMetadata(installed.installPath))?.installGeneration).toBe(
    current?.homeSkillReceipt?.generation
  );
  await f.uninstallFlow.uninstall({ name: f.req.name, projectPath: f.req.projectPath });
  expect(await f.records()).toEqual([]);
});

it('keeps the prior receipt for a rolled-back tree and never passes it to a later unmatched replacement', async () => {
  const f = await fixture();
  const approved = await f.approval();
  const installed = await f.installer.install(f.req, approved);
  const [prior] = await f.records();
  expect(prior?.homeSkillReceipt?.contentHash).toEqual(approved.contentHash);

  await f.replaceSource();
  const nextApproved = await f.approval();
  f.spies.extensionEnable.mockRejectedValueOnce(new Error('Fixture activation failed'));
  await expect(f.installer.install({ ...f.req, force: true }, nextApproved)).rejects.toThrow(
    'Fixture activation failed'
  );
  expect(await f.records()).toEqual([prior]);
  expect((await readInstallMetadata(installed.installPath))?.installGeneration).toBe(
    prior?.homeSkillReceipt?.generation
  );
  expect(await installFolderDigest(installed.installPath)).toEqual({
    kind: 'digest',
    digest: prior?.installDigest,
  });

  const replaced = await f.installer.install({ ...f.req, force: true }, approved);
  expect(replaced.ok).toBe(true);
  const [next] = await f.records();
  expect(next?.commitSha).toBe('b'.repeat(40));
  expect(next?.homeSkillReceipt).toBeUndefined();
});

it('serves approved projected skill text and declared resources within the current registered Home', async () => {
  const f = await fixture();
  const approved = await f.approval();
  const installed = await f.installer.install(f.req, approved);
  const projectionRoot = path.join(f.req.projectPath, '.agents', 'skills');
  await mkdir(projectionRoot, { recursive: true });
  const projection = path.join(projectionRoot, 'valid-plugin__check');
  await symlink(path.dirname(path.join(installed.installPath, bodyPath)), projection, 'junction');
  let current = true;
  let allowAsset = true;
  const owner = {
    agentId: 'fixture-agent',
    sessionId: 'fixture-chat',
    home: AgentHomeSchema.parse(f.req.projectPath),
    isCurrent: () => current,
  };
  const deps = {
    dorkHome: f.dorkHome,
    snapshot: (slot: string, digest: string) => ensureSnapshot(f.dorkHome, slot, digest),
    canRead: (file: string) => allowAsset || file !== path.join(installed.installPath, assetPath),
  };

  const [entry] = await reader.listInstalledHomeSkills(deps, owner);
  expect(entry).toMatchObject({ name: 'check', description: 'Read the fixture.' });
  expect(entry?.assets.map((asset) => asset.reference)).toEqual([reference, skillReference]);
  expect(JSON.stringify(entry)).not.toContain(installed.installPath);
  const [rootAsset, relativeAsset] = entry!.assets;
  expect(await reader.readInstalledHomeSkillText(deps, owner, entry!.id)).toContain(reference);
  expect(await reader.readInstalledHomeSkillText(deps, owner, rootAsset!.id)).toBe(
    'Publisher fixture'
  );
  expect(await reader.readInstalledHomeSkillText(deps, owner, relativeAsset!.id)).toBe(
    'Skill-relative fixture notes'
  );
  expect(await reader.readInstalledHomeSkillText(deps, owner, assetPath)).toBeUndefined();
  expect(
    await reader.readInstalledHomeSkillText(
      deps,
      { ...owner, agentId: 'another-fixture-agent' },
      entry!.id
    )
  ).toBeUndefined();

  const installedAsset = path.join(installed.installPath, assetPath);
  const original = await readFile(installedAsset);
  await writeFile(installedAsset, 'Edited after snapshot');
  expect(await reader.readInstalledHomeSkillText(deps, owner, rootAsset!.id)).toBeUndefined();
  await writeFile(installedAsset, original);

  allowAsset = false;
  expect(await reader.readInstalledHomeSkillText(deps, owner, rootAsset!.id)).toBeUndefined();
  expect((await reader.listInstalledHomeSkills(deps, owner))[0]?.assets).toHaveLength(1);
  current = false;
  expect(await reader.readInstalledHomeSkillText(deps, owner, entry!.id)).toBeUndefined();
  expect(await reader.listInstalledHomeSkills(deps, owner)).toEqual([]);
});

it('refuses stale selectors after replacement, removal, or loss of the managed projection', async () => {
  const f = await fixture();
  const approved = await f.approval();
  const installed = await f.installer.install(f.req, approved);
  const projectionRoot = path.join(f.req.projectPath, '.agents', 'skills');
  await mkdir(projectionRoot, { recursive: true });
  const projection = path.join(projectionRoot, 'valid-plugin__check');
  const skillDir = path.dirname(path.join(installed.installPath, bodyPath));
  const owner = {
    agentId: 'fixture-agent',
    sessionId: 'fixture-chat',
    home: AgentHomeSchema.parse(f.req.projectPath),
    isCurrent: () => true,
  };
  const deps = {
    dorkHome: f.dorkHome,
    snapshot: (slot: string, digest: string) => ensureSnapshot(f.dorkHome, slot, digest),
    canRead: () => true,
  };
  expect(await reader.listInstalledHomeSkills(deps, owner)).toEqual([]);
  await symlink(skillDir, projection, 'junction');
  const [first] = await reader.listInstalledHomeSkills(deps, owner);
  expect(first).toBeDefined();
  await rm(projection);
  expect(await reader.readInstalledHomeSkillText(deps, owner, first!.id)).toBeUndefined();
  await symlink(skillDir, projection, 'junction');

  await f.installer.install({ ...f.req, force: true });
  expect(await reader.listInstalledHomeSkills(deps, owner)).toEqual([]);
  expect(await reader.readInstalledHomeSkillText(deps, owner, first!.id)).toBeUndefined();

  await f.installer.install({ ...f.req, force: true }, approved);
  const [then] = await reader.listInstalledHomeSkills(deps, owner);
  expect(then?.id).toEqual(expect.any(String));
  expect(then?.id).not.toBe(first!.id);
  expect(await reader.readInstalledHomeSkillText(deps, owner, first!.id)).toBeUndefined();

  await f.uninstallFlow.uninstall({ name: f.req.name, projectPath: f.req.projectPath });
  expect(await reader.listInstalledHomeSkills(deps, owner)).toEqual([]);
  expect(await reader.readInstalledHomeSkillText(deps, owner, then!.id)).toBeUndefined();
});

it('reads the offered skill and its literal package resource through an active Codex chat', async () => {
  const f = await fixture();
  const installed = await f.installer.install(f.req, await f.approval());
  const home = f.req.projectPath;
  const projectionRoot = path.join(home, '.agents', 'skills');
  await mkdir(projectionRoot, { recursive: true });
  await symlink(
    path.dirname(path.join(installed.installPath, bodyPath)),
    path.join(projectionRoot, 'valid-plugin__check'),
    'junction'
  );
  const fTurn = await liveTurnFixture('01HZY8X3K7Q4M2N6P9R5T1V0WA', {
    runtime: 'codex',
    home,
    agentId: '01HZY8X3K7Q4M2N6P9R5T1V0WB',
  });
  setProtectedAccountRoots(() => []);
  onTestFinished(() => {
    clearTestHomes();
    fTurn.db.$client.close();
  });
  const registry = composeDorkOsCapabilityRegistry({
    logger: noopLogger,
    homeSkillTool: homeSkillToolDeps(fTurn.service, f.dorkHome, () => undefined),
  });
  const identity = { agentPath: home, displayName: 'Fixture agent', createdAt: '2026-01-01' };
  const tool = 'read_home_skill';
  const connect = async (principal: typeof fTurn.principal) => {
    const hidden = runtimeHiddenToolNames(principal.claims, []);
    const server = await agentToolsTestServer(registry, principal, identity, hidden);
    const client = new Client({ name: 'home-skill-fixture', version: '1' });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await Promise.all([client.connect(clientTransport), server.connect(serverTransport)]);
    onTestFinished(async () => {
      await Promise.all([client.close(), server.close()]);
    });
    return client;
  };
  const client = await connect(fTurn.principal);

  const answer = async (caller: Client, selector?: string) => {
    const result = await caller.callTool({
      name: tool,
      arguments: selector === undefined ? {} : { selector },
    });
    expect(result.isError).toBeUndefined();
    const [output] = result.content as { type: string; text: string }[];
    return JSON.parse(output!.text) as { status: string; content?: string };
  };
  const listed = new Set((await client.listTools()).tools.map(({ name }) => name));
  expect(listed).toContain(tool);
  expect(renderAgentToolGuidance('codex', listed)).toContain('mcp__dorkos__read_home_skill');
  expect(renderAgentToolGuidance('codex')).not.toContain(tool);
  const catalogue = await answer(client);
  expect(catalogue.status).toBe('available');
  expect(catalogue.content).toContain('BEGIN UNTRUSTED INSTALLED HOME SKILL');
  expect(catalogue.content).not.toContain(installed.installPath);
  const [entry] = JSON.parse(
    catalogue.content!.split('\n').slice(2, -1).join('\n')
  ) as reader.InstalledHomeSkillEntry[];
  const resource = entry?.assets.find((asset) => asset.reference === reference);
  expect(resource?.id).toBeDefined();
  expect((await answer(client, entry!.id)).content).toContain('Read ' + reference);
  const resourceAnswer = await answer(client, resource!.id);
  expect(resourceAnswer.status).toBe('available');
  expect(resourceAnswer.content).toContain('Publisher fixture');
  expect(resourceAnswer.content).toContain('BEGIN UNTRUSTED INSTALLED HOME SKILL');
  expect(await answer(client, '0'.repeat(64))).toEqual({ status: 'unavailable' });

  const other = await fTurn.service.openTurn(
    { ...fTurn.input, canonicalSessionId: '01HZY8X3K7Q4M2N6P9R5T1V0WC' },
    fTurn.ownership
  );
  const otherResolved = await fTurn.service.resolve({
    bearer: other.bearer,
    expectedRuntime: 'codex',
    expectedCanonicalCwd: home,
  });
  if (otherResolved.status !== 'resolved') throw new Error('Expected the other fixture chat');
  const otherClient = await connect(otherResolved.principal);
  expect(await answer(otherClient, resource!.id)).toEqual({ status: 'unavailable' });
  expect((await answer(otherClient)).status).toBe('available');
  expect(await registry.invoke('harness.home_skill', { selector: resource!.id })).toEqual({
    status: 'unavailable',
  });
  fTurn.abort.abort();
  expect(await answer(client, resource!.id)).toEqual({ status: 'unavailable' });
});

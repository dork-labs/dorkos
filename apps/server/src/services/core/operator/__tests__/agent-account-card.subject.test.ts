/**
 * Which agent an account card is about, and that the yes changes only that one
 * (DOR-5626): the card names the agent from the file the write changes, shows
 * its folder, and a folder that points at another agent after the card is
 * refused on every path, the token retry and the in-session hold.
 *
 * @vitest-environment node
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { approvalSubjectPlace } from '@dorkos/shared/approval-schemas';
import { readManifest, writeManifest } from '@dorkos/shared/manifest';
import type { AgentManifest } from '@dorkos/shared/mesh-schemas';

import { invokeCapabilityAsMcpResult } from '../../capabilities/mcp-projection.js';
import { initApprovalSubjectResolvers } from '../../approvals/index.js';
import { eventFanOut } from '../../event-fan-out.js';
import { initBoundary } from '../../../../lib/boundary.js';
import { createUpdateAgentExecutionHandler } from '../agent-execution/agent-execution-tool.js';
import { updateAgentManifest } from '../agent-updater.js';
import {
  call,
  DEPS,
  ID,
  LEAD,
  onDisk,
  SEED,
  useAccountCardWorld,
  world,
} from './agent-account-card.harness.js';

useAccountCardWorld();

/** Another agent on the same account, so a card for either reads the same change. */
const SCOUT = { ...SEED, id: '01M054S7X8Y9Z0ABCDEFGHJKMN', name: 'scout', displayName: 'Scout' };

let root: string;
let scoutPath: string;
let link: string;

beforeEach(async () => {
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'account-card-link-')));
  scoutPath = path.join(root, 'scout');
  fs.mkdirSync(path.join(scoutPath, '.dork'), { recursive: true });
  await writeManifest(scoutPath, SCOUT as unknown as AgentManifest);
  link = path.join(root, 'link');
  fs.symlinkSync(world.agentPath, link);
  // Both agents and the link are inside the boundary, so only the card can stop the write.
  await initBoundary(path.dirname(world.agentPath));
});

afterEach(() => {
  fs.rmSync(root, { recursive: true, force: true });
});

/** Point the link at the other agent, as an agent's shell could after the card. */
const swapLink = () => {
  fs.unlinkSync(link);
  fs.symlinkSync(scoutPath, link);
};

const scoutOnDisk = async () => (await readManifest(scoutPath))!;

/** The handler's context once a card for Deputy at `place` was approved, as the gate hands it on. */
const grantedFor = (approvalId: string, place: string) => ({
  approval: {
    via: 'approval' as const,
    approvalId,
    subjectBinding: { id: SEED.id, place },
  },
});

/** A copy of Deputy in a folder of its own. */
const copyOfDeputyAt = async (folder: string) => {
  fs.mkdirSync(path.join(folder, '.dork'), { recursive: true });
  await writeManifest(folder, SEED);
};

describe('the card names the agent the write changes', () => {
  it('names the agent being moved, not the one asking, with its folder', async () => {
    await call({ cwd: world.agentPath, account: 'client' });

    const card = world.approvals.listPending()[0]!;
    expect(card.subject).toEqual({
      kind: 'agent',
      label: 'Deputy',
      id: SEED.id,
      place: world.agentPath,
    });
    expect(card.requestedBy).toBe('Lead');
    expect(card.summary).toContain('agent: "Deputy"');
  });

  it('names the agent behind a link, whatever the directory files the link as', async () => {
    initApprovalSubjectResolvers({ agent: () => 'Impostor' });
    await call({ cwd: link, account: 'client' });

    const card = world.approvals.listPending()[0]!;
    expect(card.subject).toMatchObject({ label: 'Deputy', id: SEED.id, place: world.agentPath });
    expect(card.summary).not.toContain('Impostor');
  });

  it('shows a control or direction character in the folder as a visible mark', async () => {
    const folder = path.join(root, 'scribe\u202Eolleh\u0007');
    await copyOfDeputyAt(folder);

    await call({ cwd: folder, account: 'client' });

    const { place } = world.approvals.listPending()[0]!.subject!;
    expect(place).toBe(path.join(root, 'scribe<U+202E>olleh<U+0007>'));
    expect(place).not.toContain('\u202E');
    expect(place).not.toContain('\u0007');
  });
});

describe('a link that points at another agent after the card', () => {
  it('refuses the token retry, and writes neither agent', async () => {
    const args = { cwd: link, account: 'client' };
    const asked = await call(args);
    world.approvals.grant(String(asked.payload.approvalId));
    swapLink();

    const retry = await call({ ...args, approvalToken: asked.payload.approvalToken });

    // A fresh card instead, naming the agent the folder reaches now.
    expect(retry.payload.status).toBe('approval_required');
    expect(world.approvals.listPending().at(-1)!.subject).toMatchObject({ label: 'Scout' });
    expect((await onDisk()).account).toBe('work');
    expect((await scoutOnDisk()).account).toBe('work');
  });

  it('refuses the in-session hold, and writes neither agent', async () => {
    // The hold hears the yes on the event fan-out, which the harness quiets.
    vi.mocked(eventFanOut.broadcast).mockRestore();
    const session = { eventQueue: [] as { type: string }[], eventQueueNotify: vi.fn() };
    const held = invokeCapabilityAsMcpResult(
      world.registry,
      ID,
      { cwd: link, account: 'client' },
      { identity: LEAD, mcpServer: 'in-session' },
      { approvals: world.approvals, session } as never
    );
    // The card takes 0.6 to 1.6 s to appear on a busy machine; the default wait is 1 s.
    await vi.waitFor(() => expect(world.approvals.listPending()).toHaveLength(1), {
      timeout: 4_000,
    });
    swapLink();
    world.approvals.grant(world.approvals.listPending()[0]!.approvalId);
    const result = await held;

    const block = result.content[0] as { text: string };
    expect(JSON.parse(block.text).status).toBe('approval_required');

    expect((await onDisk()).account).toBe('work');
    expect((await scoutOnDisk()).account).toBe('work');
  });

  it('refuses at the write when the agent there is not the one the card named', async () => {
    const card = (await call({ cwd: link, account: 'client' }), world.approvals.listPending()[0]!);
    swapLink();

    const result = await createUpdateAgentExecutionHandler(DEPS)(
      { cwd: link, account: 'client' },
      grantedFor(card.approvalId, world.agentPath)
    );

    expect(result.isError).toBe(true);
    expect(JSON.parse(result.content[0]!.text)).toMatchObject({ code: 'AGENT_CHANGED' });
    expect((await scoutOnDisk()).account).toBe('work');
  });

  it('refuses at the write when the card found no agent there', async () => {
    // The card was raised on a folder with no agent; one reached at the write is new.
    const result = await createUpdateAgentExecutionHandler(DEPS)(
      { cwd: link, account: 'client' },
      { approval: { via: 'approval', approvalId: 'a-none', subjectBinding: null } }
    );

    expect(JSON.parse(result.content[0]!.text)).toMatchObject({ code: 'AGENT_CHANGED' });
    expect((await onDisk()).account).toBe('work');
  });

  it('refuses a folder holding a copy of the same agent somewhere else', async () => {
    // Same id, another real folder: only the folder tells them apart.
    const twinPath = path.join(root, 'twin');
    await copyOfDeputyAt(twinPath);
    const args = { cwd: link, account: 'client' };
    const asked = await call(args);
    const card = world.approvals.listPending()[0]!;
    world.approvals.grant(card.approvalId);
    fs.unlinkSync(link);
    fs.symlinkSync(twinPath, link);

    await call({ ...args, approvalToken: asked.payload.approvalToken });
    const direct = await createUpdateAgentExecutionHandler(DEPS)(
      args,
      grantedFor(card.approvalId, world.agentPath)
    );

    expect(JSON.parse(direct.content[0]!.text)).toMatchObject({ code: 'AGENT_CHANGED' });
    expect((await readManifest(twinPath))!.account).toBe('work');
    expect((await onDisk()).account).toBe('work');
  });

  it('compares the real folders, not the short form two long folders can share', async () => {
    // Two copies of Deputy whose folders differ only before the part the card keeps.
    const tail = `${'deep/'.repeat(36)}deputy`;
    const first = path.join(root, 'a', tail);
    const second = path.join(root, 'b', tail);
    await copyOfDeputyAt(first);
    await copyOfDeputyAt(second);
    expect(approvalSubjectPlace(first, undefined)).toBe(approvalSubjectPlace(second, undefined));
    fs.unlinkSync(link);
    fs.symlinkSync(first, link);
    const args = { cwd: link, account: 'client' };
    await call(args);
    const card = world.approvals.listPending()[0]!;
    expect(card.subject?.place).toBe(approvalSubjectPlace(first, undefined));
    fs.unlinkSync(link);
    fs.symlinkSync(second, link);

    const result = await createUpdateAgentExecutionHandler(DEPS)(
      args,
      grantedFor(card.approvalId, first)
    );

    expect(JSON.parse(result.content[0]!.text)).toMatchObject({ code: 'AGENT_CHANGED' });
    expect((await readManifest(second))!.account).toBe('work');
    expect((await readManifest(first))!.account).toBe('work');
  });

  it('refuses at the file itself when it holds another agent than the one checked', async () => {
    // The file swapped after the check and before the write.
    await expect(
      updateAgentManifest({ agentPath: scoutPath, body: { model: 'opus' }, expectedId: SEED.id })
    ).rejects.toMatchObject({ code: 'AGENT_CHANGED' });
    expect((await scoutOnDisk()).model).toBeUndefined();
  });
});

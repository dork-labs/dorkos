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
    await vi.waitFor(() => expect(world.approvals.listPending()).toHaveLength(1));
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
      { approval: { via: 'approval', approvalId: card.approvalId, subject: card.subject } }
    );

    expect(result.isError).toBe(true);
    expect(JSON.parse(result.content[0]!.text)).toMatchObject({ code: 'AGENT_CHANGED' });
    expect((await scoutOnDisk()).account).toBe('work');
  });

  it('refuses a folder holding a copy of the same agent somewhere else', async () => {
    // Same id, another real folder: only the folder tells them apart.
    const twinPath = path.join(root, 'twin');
    fs.mkdirSync(path.join(twinPath, '.dork'), { recursive: true });
    await writeManifest(twinPath, SEED);
    const args = { cwd: link, account: 'client' };
    const asked = await call(args);
    const card = world.approvals.listPending()[0]!;
    world.approvals.grant(card.approvalId);
    fs.unlinkSync(link);
    fs.symlinkSync(twinPath, link);

    await call({ ...args, approvalToken: asked.payload.approvalToken });
    const direct = await createUpdateAgentExecutionHandler(DEPS)(args, {
      approval: { via: 'approval', approvalId: card.approvalId, subject: card.subject },
    });

    expect(JSON.parse(direct.content[0]!.text)).toMatchObject({ code: 'AGENT_CHANGED' });
    expect((await readManifest(twinPath))!.account).toBe('work');
    expect((await onDisk()).account).toBe('work');
  });

  it('refuses at the file itself when it holds another agent than the one checked', async () => {
    // The file swapped after the check and before the write.
    await expect(
      updateAgentManifest({ agentPath: scoutPath, body: { model: 'opus' }, expectedId: SEED.id })
    ).rejects.toMatchObject({ code: 'AGENT_CHANGED' });
    expect((await scoutOnDisk()).model).toBeUndefined();
  });
});

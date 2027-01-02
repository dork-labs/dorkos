/**
 * The real computer entry on a wire to a {@link TestHome}, with one agent
 * synced and one fake runtime that asks once and then waits. What the turn
 * tests of that entry start from.
 */
import { generateKeyPairSync } from 'node:crypto';
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, vi } from 'vitest';
import { FakeAgentRuntime } from '@dorkos/test-utils';
import type { StreamEvent } from '@dorkos/shared/types';
import { env } from '../../../env.js';
import { startComputer, type ComputerEntry } from '../../../computer-entry.js';
import { AGENT } from '../../../services/core/session-relay/rules-copy/__tests__/rules-fixture.js';
import { createSpaceDouble } from '../../../startup/compose/__tests__/space-double.js';
import type { ComputerWireOptions } from '../../../startup/compose/computer-wire.js';
import { TestHome } from './home.js';

/** The input of the one thing the runtime's turn asks for. */
export const INPUT = JSON.stringify({ command: 'ls /tides' });
const mutableEnv = env as { -readonly [K in keyof typeof env]: (typeof env)[K] };

/** One computer entry, its home, and what its runtime was given. */
export interface TurnRig {
  /** The temporary folder everything is in. */
  root: string;
  /** The folder this computer chose for the agent. */
  agentHome: string;
  /** The one runtime the entry has. */
  runtime: FakeAgentRuntime;
  /** The home end of the wire. */
  home: TestHome;
  /** The ports the entry was started with. */
  agentPorts: NonNullable<ComputerWireOptions['agentPorts']>;
  /** Every message the runtime was given the words of. */
  heard: string[];
  /** Lets the runtime's turn finish. */
  finish: () => void;
  /** Stops the entry and takes the folder away. */
  close: () => Promise<void>;
}

/**
 * Start a computer entry with its agent synced and leased.
 *
 * @param leaseMs - How long each lease the home grants lasts
 */
export async function openTurnRig(leaseMs = 300_000): Promise<TurnRig> {
  const savedBoundary = env.DORKOS_BOUNDARY;
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'computer-entry-')));
  mkdirSync(join(root, 'dork'), { recursive: true });
  vi.stubEnv('HOME', join(root, 'home'));
  vi.stubEnv('CLAUDE_CONFIG_DIR', join(root, 'home', '.claude'));
  mutableEnv.DORKOS_BOUNDARY = root;

  const heard: string[] = [];
  let finish!: () => void;
  const finished = new Promise<void>((resolve) => (finish = resolve));
  const turn = async function* (words: string): AsyncGenerator<StreamEvent> {
    heard.push(words);
    yield {
      type: 'approval_required',
      data: {
        toolCallId: 'ask-tide',
        toolName: 'Bash',
        input: INPUT,
        timeoutMs: 600_000,
        startedAt: Date.now(),
        hasSuggestions: false,
      },
    };
    await finished;
    yield { type: 'done', data: {} };
  };
  // Twice: a start that could not be saved uses the first up without running it.
  const runtime = new FakeAgentRuntime('test-mode').withScenarios([turn, turn]);
  runtime.getInternalSessionId.mockReturnValue(undefined);
  runtime.approveTool.mockReturnValue(true);

  const home = new TestHome(generateKeyPairSync('ed25519').privateKey, join(root, 'dork'));
  home.leaseMs = leaseMs;
  await home.pin();
  const { spaceTurns, turnStartHooks } = createSpaceDouble({
    id: AGENT,
    name: 'tide-reader',
    home: root,
  }).ports;
  const agentPorts = { spaceTurns, turnStartHooks };
  const entry: ComputerEntry = await startComputer({
    home: 'wire',
    wire: { connect: home.connect, agentPorts },
    dorkHome: join(root, 'dork'),
    port: 0,
    runtimes: [runtime],
    onRefused: 'throw',
  });
  await vi.waitFor(() => expect(home.status()).toBeDefined(), 10_000);
  const agentHome = await home.syncAgent();
  await home.leased();
  const close = async () => {
    finish();
    home.close();
    await entry.stop();
    mutableEnv.DORKOS_BOUNDARY = savedBoundary;
    vi.unstubAllEnvs();
    rmSync(root, { recursive: true, force: true });
  };
  return { root, agentHome, runtime, home, agentPorts, heard, finish, close };
}

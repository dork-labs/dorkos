/**
 * The four paths that start a turn on their own, with no run id of their own (Security's
 * condition C3): `fleet/resume-launch.ts`, `fleet/carry-over-launch.ts` and
 * `fleet/continue-on-model.ts` fall back to `dispatchSessionMessage`, and
 * `runtime-turns/wake-cut-short-work.ts` calls `dispatchMessage`. Each turn gets its run from
 * the dispatcher's run record, and that run's id reaches the runtime; when the record refuses
 * the run, the registration seam refuses the turn and the runtime never starts.
 *
 * Through the real dispatcher and the real seam, on a fake runtime registered WITHOUT the test
 * setup's made-up run ids, with a run record that accepts or refuses.
 */
import fs from 'node:fs';
import path from 'node:path';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
// A launch reads the rooms folder through the agent facts port, wired as boot does.
import '../../../core/agent-identity/__tests__/wire-test-facts.js';
import { FakeAgentRuntime } from '@dorkos/test-utils';
import { createTestDb } from '@dorkos/test-utils/db';
import type { MessageOpts } from '@dorkos/shared/agent-runtime';
import type { StreamEvent } from '@dorkos/shared/types';
import { lexWithoutComments } from '../../../../../../../scripts/lib/code-only.mjs';

import { initBoundary } from '../../../../lib/boundary.js';
import { runtimeRegistry } from '../../../core/runtime-registry.js';
import { dispatchSessionMessage } from '../../launch/launch-session.js';
import { dispatchMessage } from '../../message-dispatcher.js';
import { getOrCreateProjector } from '../../session-state-projector.js';
import { setTurnFactsSink } from '../../turn-port/facts.js';
import type { DispatcherRunFeed } from '../../turn-port/facts.js';
// Hands the computer a room seat's required launch, as each boot does.
import '../../../rooms/reseat/required-launch-store.js';

const SESSION = '00000000-0000-4000-8000-0000000000c3';

/** A run record that accepts each run with a fresh id, or refuses every one. */
function runRecord(accepts: boolean): { feed: DispatcherRunFeed; accepted: string[] } {
  const accepted: string[] = [];
  const answers: Partial<Record<keyof DispatcherRunFeed, unknown>> = {
    accept: () => {
      if (!accepts) throw new Error('the record refused the run');
      const id = `run-c3-${accepted.length + 1}`;
      accepted.push(id);
      return id;
    },
    launchBegins: () => ({ kind: 'starting' }),
    queueRowTaken: () => true,
    runStarting: () => true,
    liveRunOf: () => undefined,
    stopAsked: () => false,
    anyStopAsked: () => false,
    stopMark: () => 0,
    outcomeUnknownAfterDeadBoot: () => false,
  };
  const feed = new Proxy({} as DispatcherRunFeed, {
    get: (_target, prop) => answers[prop as keyof DispatcherRunFeed] ?? (() => undefined),
  });
  return { feed, accepted };
}

let home: string;
let runtime: FakeAgentRuntime;

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), 'run-record-paths-'));
  // The chat's folder is inside the boundary, as on a real computer.
  await initBoundary(home);
  runtime = new FakeAgentRuntime('fake-c3');
  runtime.withScenarios(
    Array.from(
      { length: 4 },
      () =>
        async function* (): AsyncGenerator<StreamEvent> {
          yield { type: 'done', data: { sessionId: SESSION } } as StreamEvent;
        }
    )
  );
  runtimeRegistry.setDb(createTestDb());
  // Registered as boot registers it: no made-up run ids.
  runtimeRegistry.register(runtime);
  runtimeRegistry.setDefault('fake-c3');
});

afterEach(async () => {
  setTurnFactsSink(undefined);
  await rm(home, { recursive: true, force: true });
});

/** The fleet paths' launch: `dispatchSessionMessage`, as each one's fallback calls it. */
function viaSessionDispatch(): Promise<'ok' | 'failed'> {
  return new Promise((resolve, reject) => {
    const mesh = { listWithPaths: () => [{ id: 'agent-c3', name: 'c3', projectPath: home }] };
    dispatchSessionMessage({
      sessionId: SESSION,
      origin: { kind: 'resume' },
      request: { content: 'carry on', agentPath: home },
      clientId: 'fleet:c3',
      meshCore: mesh as never,
      roomSessionPlace: undefined,
      onSettled: (outcome) => resolve(outcome),
    }).catch(reject);
  });
}

/** The wake's launch: `dispatchMessage`, as `wake-cut-short-work.ts` calls it. */
function viaDispatch(): Promise<'ok' | 'failed'> {
  return new Promise((resolve, reject) => {
    dispatchMessage({
      sessionId: SESSION,
      content: 'carry on',
      clientId: 'runtime:wake',
      turnStarter: 'agent',
      origin: { kind: 'resume' },
      runtime: runtimeRegistry.get('fake-c3'),
      projector: getOrCreateProjector(SESSION),
      cwd: home,
      onSettled: (outcome: 'ok' | 'failed') => resolve(outcome),
    } as never).catch(reject);
  });
}

/** The run id each start of the runtime was handed. */
const sentRunIds = () =>
  runtime.sendMessage.mock.calls.map((call) => (call[2] as MessageOpts | undefined)?.runId);

const PATHS = [
  ['fleet/resume-launch.ts', 'dispatchSessionMessage', viaSessionDispatch],
  ['fleet/carry-over-launch.ts', 'dispatchSessionMessage', viaSessionDispatch],
  ['fleet/continue-on-model.ts', 'dispatchSessionMessage', viaSessionDispatch],
  ['runtime-turns/wake-cut-short-work.ts', 'dispatchMessage', viaDispatch],
] as const;

describe('a turn a path starts on its own carries its run, or is refused (C3)', () => {
  it.each(PATHS)('%s: launches through %s and names no run of its own', (file, entry) => {
    const source = lexWithoutComments(
      fs.readFileSync(path.resolve(__dirname, '../..', file), 'utf8')
    ).code;
    const call = source.slice(source.indexOf(`await ${entry}({`));
    expect(call.length, `${file} launches through ${entry}`).toBeGreaterThan(0);
    // Its own options end at the first closing `});`: no `runId` stand-in among them.
    expect(call.slice(0, call.indexOf('});'))).not.toMatch(/\brunId\b/);
  });

  it.each(PATHS)('%s: the run the record accepts reaches the runtime', async (_file, _e, start) => {
    const { feed, accepted } = runRecord(true);
    setTurnFactsSink({ report: () => {}, dispatcher: feed });
    await start();
    expect(accepted).toHaveLength(1);
    expect(sentRunIds()).toEqual(accepted);
  });

  it.each(PATHS)('%s: with the record refusing, the turn is refused', async (_file, _e, start) => {
    setTurnFactsSink({ report: () => {}, dispatcher: runRecord(false).feed });
    expect(await start()).toBe('failed');
    // The seam refused before the runtime was asked to start.
    expect(runtime.sendMessage).not.toHaveBeenCalled();
  });
});

/**
 * The beat cadence's "something it owns is in flight" (§3.2), read from the
 * run record (spec `turns-survive-restarts` §3.4.1, T17b 1b). A chat with no
 * stored agent path still counts when its folder is in the agent's home, as
 * the folder lookup over live projectors always counted it. The beat launcher's
 * busy and last-failure reads come from the same record.
 */
import { afterEach, beforeEach, expect, it } from 'vitest';
import { ulid } from 'ulidx';
import { createTestDb } from '@dorkos/test-utils/db';
import type { RunFact } from '@dorkos/shared/turn-port';
import {
  getRunRecord,
  installRunRecord,
  uninstallRunRecord,
  type RunRecord,
} from '../../runs/index.js';
import { createRunFactsSink } from '../../runs/run-facts-sink.js';
import {
  folderAgentField,
  holdRun,
  releaseRun,
  setRunAgentResolver,
} from '../../session/turn-port/facts.js';
import { createBeatTurnLauncher, ownTurnRunning } from '../beat-launch.js';

const ANA = '01KPRTANAAGENT000000000000';
/** Made-up homes, mapped as the home resolver maps a worktree or subfolder to its agent. */
const homeOf = (cwd: string) => (cwd.startsWith('/agents/ana') ? ANA : undefined);

let record: RunRecord;
let report: (fact: RunFact) => void;
const held: string[] = [];

/** A turn starting in `cwd`, as the computer side reports it: caller-opened with no agent named, or runtime-opened. */
function startIn(cwd: string, openedBy: 'caller' | 'runtime', agentId?: string): string {
  const chat = `chat-${held.length}`;
  const runId =
    openedBy === 'caller'
      ? record.store.create({ chatKey: chat, status: 'queued', openedBy: 'caller', origin: null })
          .id
      : ulid();
  holdRun(runId);
  held.push(runId);
  report({
    kind: 'started',
    runId,
    sessionId: chat,
    openedBy,
    runtime: 'claude-code',
    runtimeTurnRef: 1,
    ...(agentId !== undefined ? { agentId } : {}),
    ...folderAgentField(cwd),
  });
  return runId;
}

beforeEach(() => {
  installRunRecord(createTestDb(), { epoch: '01BOOTEPOCHOWNTURN00000000' });
  record = getRunRecord()!;
  report = createRunFactsSink(record.store).report;
  setRunAgentResolver(homeOf);
});

afterEach(() => {
  for (const runId of held.splice(0)) releaseRun(runId);
  setRunAgentResolver(undefined);
  uninstallRunRecord();
});

it.each([
  ['a worktree of the agent’s home, from the chat box', '/agents/ana/.worktrees/fix', 'caller'],
  ['a chat made by the API with no agent path', '/agents/ana', 'caller'],
  ['an old chat bound before agent paths were kept', '/agents/ana/notes', 'caller'],
  ['a turn the agent opened by itself in a subfolder', '/agents/ana/sub', 'runtime'],
] as const)('counts %s as the agent’s own running turn', (_, cwd, openedBy) => {
  expect(ownTurnRunning(record.port, ANA)).toBe(false);
  startIn(cwd, openedBy);
  expect(ownTurnRunning(record.port, ANA)).toBe(true);
});

it('does not count a turn in no agent’s folder, and keeps the named agent first', () => {
  startIn('/tmp/scratch', 'caller');
  expect(ownTurnRunning(record.port, ANA)).toBe(false);
  // Named as another agent, in Ana's folder: shown under the agent it was named as.
  startIn('/agents/ana', 'caller', '01KPRTB0AGENT0000000000000');
  expect(ownTurnRunning(record.port, ANA)).toBe(false);
});

it('the beat launcher reads a chat’s busy state and its last failure from its runs', () => {
  const launcher = createBeatTurnLauncher(() => record.port);
  const runId = startIn('/agents/ana', 'caller');
  expect(launcher.isBusy('chat-0')).toBe(true);
  expect(launcher.lastError('chat-0')).toBeNull();
  report({ kind: 'ended', runId, ending: 'failed', failure: 'The model is overloaded.' });
  expect(launcher.isBusy('chat-0')).toBe(false);
  expect(launcher.lastError('chat-0')).toBe('The model is overloaded.');
  expect(launcher.lastError('a-chat-with-no-runs')).toBeNull();
});

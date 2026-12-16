/**
 * What a schedule file's agent lets it have (DOR-3425): the agent's level, on the
 * runtime it runs on, or nothing at all. The level is the computer's answer to
 * `launchFacts` (spec `turns-survive-restarts` §3.4.1, T17c), stubbed here.
 *
 * @module services/tasks/sync/__tests__/file-agent-level
 */
import { afterEach, describe, it, expect, beforeEach, vi } from 'vitest';
import { installReads } from '../../../runs/__tests__/computer-reads.fixture.js';
import type { ComputerLaunchReads } from '@dorkos/shared/turn-launch-facts';
import { levelOfMode } from '@dorkos/shared/permission-semantics';
import type { LaunchFactsQuestion } from '@dorkos/shared/turn-launch-facts';
import { CLAUDE_CODE_CAPABILITIES } from '../../../runtimes/claude-code/runtime-constants.js';
import { CODEX_CAPABILITIES } from '../../../runtimes/codex/runtime-constants.js';

const capabilities = vi.hoisted(() => vi.fn());

vi.mock('../../../core/agent-defaults/agent-execution-defaults.js', async (importOriginal) => ({
  ...(await importOriginal<
    typeof import('../../../core/agent-defaults/agent-execution-defaults.js')
  >()),
  readAgentExecutionDefaults: async () => ({ runtime: 'claude-code' }),
}));
vi.mock('../../scheduled-run-power.js', () => ({
  capabilitiesForTaskRuntime: capabilities,
  taskRuntimeName: (runtime: string | null | undefined) => runtime || 'claude-code',
}));

const { fileAgentLevel } = await import('../file-agent-level.js');

const ROOT = { agentId: 'agent-1', projectPath: '/home/u/agent' };

/** The computer, answering what a new chat of the agent would start at. */
const asked: LaunchFactsQuestion[] = [];
let answer: () => Promise<unknown>;
function computerAnswers(modeLevel: ReturnType<typeof levelOfMode>): void {
  answer = async () => ({ modeLevel });
}

describe('fileAgentLevel', () => {
  beforeEach(() => {
    asked.length = 0;
    capabilities.mockReset();
    capabilities.mockReturnValue(CLAUDE_CODE_CAPABILITIES);
    installReads({
      launchFacts: async (question: LaunchFactsQuestion) => {
        asked.push(question);
        return answer();
      },
    } as ComputerLaunchReads);
  });
  afterEach(() => installReads(undefined));

  it('gives an agent at Full a bypass', async () => {
    computerAnswers(levelOfMode(CLAUDE_CODE_CAPABILITIES.permissionModes, 'bypassPermissions'));
    expect(await fileAgentLevel(ROOT, null)).toEqual({
      bypassAs: 'bypassPermissions',
      full: true,
    });
    expect(asked).toEqual([{ agent: ROOT.projectPath, runtime: 'claude-code' }]);
  });

  it('gives an agent at Ask its own Ask', async () => {
    computerAnswers(levelOfMode(CLAUDE_CODE_CAPABILITIES.permissionModes, 'default'));
    expect(await fileAgentLevel(ROOT, null)).toEqual({ bypassAs: 'default', full: false });
  });

  it('answers in the runtime’s own mode ids', async () => {
    capabilities.mockReturnValue(CODEX_CAPABILITIES);
    const full = CODEX_CAPABILITIES.permissionModes.values.find(
      (mode) => mode.asks === 'never' && mode.reach === 'everything'
    )!;
    computerAnswers(levelOfMode(CODEX_CAPABILITIES.permissionModes, full.id));
    expect(await fileAgentLevel(ROOT, 'codex')).toEqual({ bypassAs: full.id, full: true });
    expect(asked).toEqual([{ agent: ROOT.projectPath, runtime: 'codex' }]);
  });

  it('has nothing to give a root no agent owns', async () => {
    expect(await fileAgentLevel({}, null)).toBeNull();
    expect(await fileAgentLevel({ projectPath: '/somewhere' }, null)).toBeNull();
    expect(asked).toEqual([]);
  });

  it('has nothing to give when nothing set a level, the computer gives no answer, or it cannot be read', async () => {
    computerAnswers(undefined);
    expect(await fileAgentLevel(ROOT, null)).toBeNull();

    installReads(undefined);
    expect(await fileAgentLevel(ROOT, null)).toBeNull();

    installReads({
      launchFacts: async () => {
        throw new Error('manifest unreadable');
      },
    } as ComputerLaunchReads);
    expect(await fileAgentLevel(ROOT, null)).toBeNull();
  });
});

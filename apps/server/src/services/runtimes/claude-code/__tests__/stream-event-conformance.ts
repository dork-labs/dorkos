import type { query, SDKMessage } from '@anthropic-ai/claude-agent-sdk';
import type { AgentRuntime } from '@dorkos/shared/agent-runtime';
import type { MockedFunction } from 'vitest';
import {
  sdkCompaction,
  sdkSimpleText,
  sdkTaskNotification,
  sdkTaskStarted,
  wrapSdkQuery,
} from './sdk-scenarios.js';

/** Script a compaction and a local agent lifecycle at Claude's native stream boundary. */
export function claudeStreamEventConformance(
  mockedQuery: Pick<MockedFunction<typeof query>, 'mockImplementationOnce'>,
  makeRuntime: () => AgentRuntime
) {
  function runWith(turn: AsyncGenerator<SDKMessage>) {
    mockedQuery.mockImplementationOnce(
      () => wrapSdkQuery(turn) as unknown as ReturnType<typeof query>
    );
    return makeRuntime();
  }
  return {
    makeCompactingRuntime: () => runWith(sdkCompaction()),
    subagentTurn: () => {
      const taskId = 'claude-conformance-helper';
      const description = 'Review the sample project';
      const parentReply = 'Parent reply from Claude';
      async function* turn() {
        for await (const message of sdkSimpleText(parentReply)) {
          if (message.type === 'stream_event') {
            yield sdkTaskStarted(taskId, description, undefined, { task_type: 'local_agent' });
            yield sdkTaskNotification(taskId, 'completed', 'Review complete');
          }
          yield message;
        }
      }
      return { runtime: runWith(turn()), taskId, description, parentReply };
    },
  };
}

import { describe, expect, it } from 'vitest';
import { RunningChatsResponseSchema } from '../running-chats.js';

const empty = { total: 0, agents: [], unassigned: { count: 0, privateCount: 0, chats: [] } };

describe('running-chats capacity contract', () => {
  it('keeps both real limits even when no chat is visible', () => {
    const capacity = [
      {
        runtime: 'claude-code',
        used: 12,
        size: 12,
        sizedBy: 'setting',
        setting: 'runtimes.claudeCode.maxWarmProcesses',
        records: 50,
        busyRecords: 50,
        recordAlarmAt: 48,
        likelyLeak: true,
      },
    ];
    const agentChats = { used: 8, size: 8, setting: 'runtimes.maxAgentChats' };
    const parsed = RunningChatsResponseSchema.parse({ ...empty, capacity, agentChats });
    expect(parsed.capacity).toEqual(capacity);
    expect(parsed.agentChats).toEqual(agentChats);
  });

  it('accepts readers and backends that do not report a limit', () => {
    expect(RunningChatsResponseSchema.parse(empty)).toEqual(empty);
  });
});

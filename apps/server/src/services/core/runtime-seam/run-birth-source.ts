import type { DbTransaction, SessionBirthAllocation, sessionMetadata } from '@dorkos/db';

/** The mode a new chat starts with, and whether a person chose it. */
export type StartingMode = Partial<
  Pick<typeof sessionMetadata.$inferInsert, 'permissionMode' | 'permissionModeByPerson'>
>;

/** The exact scheduled run that reserved its own new chat. */
export interface TaskRunBirthWriteContext {
  kind: 'task-run';
  runId: string;
  scheduleId: string;
  sessionId: string;
  runtime: string;
  /** The chat's first turn runs on another computer, so no runtime is written here. */
  elsewhere?: true;
  allocationCreatedAt: string;
  /** The task store rechecks the run on this exact transaction. */
  sourceIsCurrent: (tx: DbTransaction, context: TaskRunBirthWriteContext) => boolean;
  /** The mode of the chat a schedule started over from, read in the write that makes the new one. */
  startingMode?: (tx: DbTransaction) => StartingMode;
}

/** A local heartbeat's selected day chat and its admitted run. */
interface HeartbeatBirthWriteContext {
  kind: 'heartbeat';
  sessionId: string;
  runtime: string;
  agentPath: string;
  allocationCreatedAt: string;
  sourceIsCurrent(tx: DbTransaction, agentId: string, chatDate: string): boolean;
}

/** The extension message that opened its registered agent's kept chat. */
interface AgentSendBirthWriteContext {
  kind: 'agent-send';
  sessionId: string;
  agentPath: string;
  allocationCreatedAt: string;
  sourceIsCurrent(tx: DbTransaction): boolean;
}

/** Local agent starts whose first binding needs their leased worker's evidence. */
export type AgentRunBirth = HeartbeatBirthWriteContext | AgentSendBirthWriteContext;

/** The run owners that can consume a reserved chat at first binding. */
export type RunBirth = AgentRunBirth | TaskRunBirthWriteContext;

/** Match the reserved owner before asking it to verify its still-current run. */
export function currentRunBirth(
  tx: DbTransaction,
  context: RunBirth,
  source: SessionBirthAllocation['internalSource']
): boolean {
  if (!source || !('mintedSessionId' in source) || context.sessionId !== source.mintedSessionId)
    return false;
  switch (context.kind) {
    case 'task-run':
      return (
        source.kind === 'task-run' &&
        source.runId === context.runId &&
        context.sourceIsCurrent(tx, context)
      );
    case 'heartbeat':
      return (
        source.kind === 'heartbeat' && context.sourceIsCurrent(tx, source.agentId, source.chatDate)
      );
    case 'agent-send':
      return (
        source.kind === 'server-mint' &&
        source.owner === 'agent-send' &&
        context.sourceIsCurrent(tx)
      );
  }
}

import type { DbTransaction, SessionBirthAllocation } from '@dorkos/db';

/** The exact scheduled run that reserved its own new chat. */
export interface TaskRunBirthWriteContext {
  kind: 'task-run';
  runId: string;
  scheduleId: string;
  sessionId: string;
  runtime: string;
  allocationCreatedAt: string;
  /** The task store rechecks the run on this exact transaction. */
  sourceIsCurrent: (tx: DbTransaction, context: TaskRunBirthWriteContext) => boolean;
}

/** A local heartbeat's selected day chat and its admitted run. */
export interface HeartbeatBirthWriteContext {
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

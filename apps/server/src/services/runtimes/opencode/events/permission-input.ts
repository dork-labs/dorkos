/** The latest complete input behind an OpenCode permission request. */
import type { ToolPart } from '@opencode-ai/sdk';

/** Keep the call's identity with its arguments, without retaining tool output. */
export interface NativeToolInput {
  messageID: string;
  tool: string;
  status: ToolPart['state']['status'];
  input: Record<string, unknown>;
}

/** A fresh pending part invalidates any previous input for this call id. */
export function noteToolInput(inputs: Map<string, NativeToolInput>, part: ToolPart): void {
  const { sessionID, callID, messageID, tool, state } = part;
  const key = JSON.stringify([sessionID, callID]);
  if (state.status === 'pending') inputs.delete(key);
  else inputs.set(key, { messageID, tool, status: state.status, input: state.input });
}

/** Only a running search may omit its path to search the session folder. */
export function searchRootFor(
  permission: string,
  call: NativeToolInput | undefined,
  metadata: Record<string, unknown>
): string | undefined {
  if (permission !== 'grep' && permission !== 'glob') return;
  if (call?.status !== 'running' || call.tool !== permission) return;
  const { input } = call;
  if (!input || typeof input !== 'object' || Array.isArray(input)) return;
  if (typeof input.pattern !== 'string') return;
  const root = Object.hasOwn(input, 'path') ? input.path : '.';
  if (typeof root !== 'string' || !root) return;
  if (metadata.path !== undefined && metadata.path !== root) return;
  if (metadata.pattern !== undefined && metadata.pattern !== input.pattern) return;
  return root;
}

/** The shell guard needs the actual running command and its own starting folder. */
export function shellInputFor(
  call: NativeToolInput | undefined,
  metadata?: Record<string, unknown>
) {
  if (call?.status !== 'running' || call.tool !== 'bash') return;
  const { input } = call;
  if (!input || typeof input !== 'object' || Array.isArray(input)) return;
  const { command } = input;
  if (typeof command !== 'string' || !command.trim() || command.includes('\0')) return;
  if (metadata && metadata.command !== command) return;
  const hasFolder = Object.hasOwn(input, 'workdir');
  if (hasFolder && (typeof input.workdir !== 'string' || input.workdir.includes('\0'))) return;
  const folder = hasFolder ? (input.workdir as string) : null;
  if (metadata?.workdir !== undefined && metadata.workdir !== folder) return;
  return { command, dorkosWorkdir: folder };
}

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
export function searchRootFor(permission: string, call?: NativeToolInput): string | undefined {
  if (permission !== 'grep' && permission !== 'glob') return;
  if (call?.status !== 'running' || call.tool !== permission) return;
  const { input } = call;
  if (!input || typeof input !== 'object' || Array.isArray(input)) return;
  if (typeof input.pattern !== 'string') return;
  if (!Object.hasOwn(input, 'path')) return '.';
  if (typeof input.path === 'string' && input.path.length > 0) return input.path;
}

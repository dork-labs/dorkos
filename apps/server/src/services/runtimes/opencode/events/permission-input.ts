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

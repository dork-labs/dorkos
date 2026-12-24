/**
 * The tools port's sub-call door, for tests that call the browser seat's
 * handlers directly: it runs the internal canvas and rooms capabilities in process, as an
 * inner call (`subCallOf` set), and hands its answer back as the port does,
 * as plain JSON (spec `computer-side-starts-alone` §5.11). The caller's
 * identity and folder, when the test names them, ride the inner context as the
 * port's do, and the rooms read a chat's room turn off the trigger's record.
 */
import type { ToolsPortOutcome } from '@dorkos/shared/tools-port';
import { CapabilityToolError } from '../../../core/capabilities/capability-definition.js';
import type { AgentIdentity } from '../../../core/agent-identity/agent-identity-service.js';
import { canvasSeatDomain } from '../../../canvas/seat/session-document-capability.js';
import { roomsSeatDomain } from '../../../rooms/seat/room-canvas-state-capability.js';
import { setSeatRoomTurnReader } from '../../../rooms/seat/seat-room-turn.js';
import { uiTurnFacts } from '../ui-turn-facts.js';

// The room write reads a chat's room turn off the trigger's record, as startup wires it.
setSeatRoomTurnReader((sessionId) => uiTurnFacts.read(sessionId).roomTurn);

const INNER = [...canvasSeatDomain.capabilities, ...roomsSeatDomain.capabilities];

/**
 * A caller context with the sub-call door added.
 *
 * @param context - The caller facts the test passes.
 */
export function withInnerReads<
  T extends { sessionId?: string; identity?: AgentIdentity; cwd?: string },
>(context: T): T & { subCall: (tool: string, input: unknown) => Promise<ToolsPortOutcome> } {
  return {
    ...context,
    subCall: async (tool, input) => {
      const capability = INNER.find((entry) => entry.id === tool);
      if (!capability) return { ok: false, code: 'tool_not_found', message: 'No such tool.' };
      try {
        const output = await capability.invoke({} as never, capability.input.parse(input), {
          ...(context.sessionId !== undefined ? { sessionId: context.sessionId } : {}),
          ...(context.identity !== undefined ? { identity: context.identity } : {}),
          ...(context.cwd !== undefined ? { cwd: context.cwd } : {}),
          subCallOf: 'call-under-test',
        });
        return { ok: true, output: JSON.parse(JSON.stringify(output)) };
      } catch (error) {
        // A refusal reaches the outer handler as the port hands it on: the payload's own code, and
        // the payload as text.
        if (!(error instanceof CapabilityToolError)) throw error;
        const code = (error.payload as { code?: unknown }).code;
        return {
          ok: false,
          code: typeof code === 'string' ? code : 'tool_error',
          message: JSON.stringify(error.payload),
        };
      }
    },
  };
}

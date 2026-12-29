/**
 * What Claude Code's own approval card says beyond the call as the model sent it: the file a canvas
 * read opens, and the level a chat started from an API key's work will run at.
 *
 * @module services/runtimes/claude-code/tool-gate/cards/card-details
 */
import type { InSessionContext } from '@dorkos/shared/agent-facts';
import {
  IN_SESSION_TOOL_PREFIX,
  inSessionToolName,
} from '../../../../core/tool-names/tool-names.js';
import { inSessionCallerFacts, runtimeFacts } from '../../../agent-facts.js';
import { startCardLevel } from '../../../start-card.js';
import { sessionTurnFactsOf } from '../../mcp-tools/session-turn-facts.js';

/** The tool that starts a chat, as Claude Code names it. */
const START_TOOL = inSessionToolName('session_start');

/**
 * Whether a tool starts a chat. Checked before anything is awaited, so every other tool reaches its
 * card in the same tick.
 *
 * @param toolName - The tool, as Claude Code names it.
 */
export function isStartTool(toolName: string): boolean {
  return toolName === START_TOOL;
}

/**
 * A start's input as its card shows it: at the level the new chat will run at when an API key's
 * limit sets it, and as asked otherwise. The tool still runs with the input the model sent.
 *
 * @param session - The live session the call runs in.
 * @param input - The tool's input.
 * @param resolveIdentity - The session's identity resolver, as the tool's own call reads it.
 * @param sentSessionId - The id the turn was sent under.
 */
export async function shownStartInput(
  session: object,
  input: Record<string, unknown>,
  resolveIdentity: () => Promise<unknown>,
  sentSessionId: string | undefined
): Promise<Record<string, unknown>> {
  try {
    const live = session as Parameters<typeof sessionTurnFactsOf>[0];
    const context = (await resolveIdentity()) as InSessionContext | undefined;
    const mode = await startCardLevel(input, {
      ...inSessionCallerFacts(context, live, sentSessionId),
      sessionTurnFacts: sessionTurnFactsOf(live, sentSessionId),
    });
    return mode === undefined ? input : { ...input, permissionMode: mode };
  } catch {
    return input;
  }
}

/**
 * The file a `read_canvas_document` call would read, so its card names it rather
 * than an opaque document id (DOR-4060). `undefined` for any other tool, or a
 * document that names no file.
 *
 * @param toolName - The tool being asked about.
 * @param input - Its arguments.
 * @param sessionId - The chat whose canvas the document is on.
 */
export function canvasReadTarget(
  toolName: string,
  input: Record<string, unknown>,
  sessionId: string | undefined
): string | undefined {
  if (toolName !== `${IN_SESSION_TOOL_PREFIX}read_canvas_document` || sessionId === undefined)
    return undefined;
  return typeof input.documentId === 'string'
    ? runtimeFacts().documentFilePath(sessionId, input.documentId)
    : undefined;
}

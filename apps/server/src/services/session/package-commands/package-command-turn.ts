/** Verified package-command choices for the ordinary person message path. */
import {
  PackageCommandUnavailableError,
  type AgentRuntime,
  type PackageCommandInvocation,
} from '@dorkos/shared/agent-runtime';
import { resolveCommandIntent } from '@dorkos/shared/command-intents';
import type { SendMessageRequest, StreamEvent } from '@dorkos/shared/types';
import { installedCommandNotStarted, PACKAGE_COMMAND_MESSAGE } from '../launch/turn-not-started.js';
import type { PackageCommandChoice, QueuedPackageCommand } from './queue-package-command.js';
import { knownSessionCwd } from '../resolution/resolve-read-cwd.js';
import { verifyPackageCommandAttachments } from '../../../lib/uploads/package-command-attachments.js';

export const PACKAGE_COMMAND_UNAVAILABLE = 'PACKAGE_COMMAND_UNAVAILABLE';

/** The launch's refusal for a person's installed command that cannot run here (DOR-4440). */
export const PACKAGE_COMMAND_REFUSAL = {
  refused: PACKAGE_COMMAND_UNAVAILABLE,
  message: PACKAGE_COMMAND_MESSAGE,
} as const;

function commandWords(content: string): { name: string; arguments: string } | undefined {
  const match = /^\/(\S+)(?:\s+([\s\S]*))?$/u.exec(content.trim());
  const name = match?.[1];
  if (!name || resolveCommandIntent(name)) return;
  return { name, arguments: match?.[2]?.trim() ?? '' };
}

/** Accept only a bounded choice whose native name and verified install revision agree. */
async function preparePackageCommand(
  runtime: AgentRuntime,
  request: NonNullable<SendMessageRequest['packageCommand']>,
  cwd: string | undefined,
  content: string
): Promise<PackageCommandChoice | 'unavailable' | undefined> {
  const words = commandWords(content);
  const reference = words ? await runtime.resolvePackageCommand?.(cwd, words.name) : undefined;
  if (words && reference && (request.kind === 'typed' || request.reference === reference)) {
    const uploads = request.kind === 'selected' ? request.attachments : undefined;
    const verified = uploads?.length
      ? await verifyPackageCommandAttachments(cwd, uploads)
      : undefined;
    if (uploads?.length && !verified) return 'unavailable';
    return {
      reference,
      name: words.name,
      ...(request.kind === 'selected' && { explicitlySelected: true }),
      ...(verified && { attachments: verified.attachments }),
    };
  }
  return request.kind === 'selected' ? 'unavailable' : undefined;
}

/**
 * Whether the server itself can say a person typed this message in their chat
 * box: a person's own launcher, an `interactive` turn, in a chat no agent
 * placed. Only then may words that start with a command run it (DOR-4440); an
 * agent's, a mini app's, a bridged or a room's message stays plain words.
 *
 * @param launcher - Who launched it (`SessionLauncher.kind`).
 * @param origin - The turn's origin kind.
 * @param forAgent - The agent a placement names, if any.
 */
export function personTypedIt(
  launcher: string | undefined,
  origin: string,
  forAgent: string | undefined
): boolean {
  return launcher === 'person' && origin === 'interactive' && forAgent === undefined;
}

/**
 * Accept typed commands only from the person who sent an ordinary message in
 * this chat. The runtime is asked only for a message that names a command or
 * reads like one.
 *
 * @param runtime - The chat's runtime, read only when needed.
 * @param personal - Whether this is the person's own message in this chat.
 * @param cwd - The folder the turn runs in.
 * @param request - The message's words and the choice it names, if any.
 * @returns The verified choice, `unavailable` for a named one that cannot run, or nothing.
 */
export async function acceptPersonPackageCommand(
  runtime: () => AgentRuntime,
  personal: boolean,
  cwd: string | undefined,
  request: Pick<SendMessageRequest, 'content' | 'packageCommand'>
): Promise<PackageCommandChoice | 'unavailable' | undefined> {
  const choice = request.packageCommand;
  if (!personal) return choice?.kind === 'selected' ? 'unavailable' : undefined;
  if (!choice && !request.content.startsWith('/')) return;
  return preparePackageCommand(runtime(), choice ?? { kind: 'typed' }, cwd, request.content);
}

/**
 * Recheck a queued choice under the ordinary turn's handoff, using its current
 * runtime-owned directory when known.
 */
export async function prepareQueuedPackageCommand(
  runtime: AgentRuntime,
  sessionId: string,
  content: string,
  fallbackCwd: string | undefined,
  selected: QueuedPackageCommand
): Promise<PackageCommandInvocation | undefined> {
  const words = commandWords(content);
  if (selected === 'invalid' || !words || words.name !== selected.name) return;
  // The chat's own folder as the server holds it, read again after the check.
  const currentCwd = async () => (await knownSessionCwd(sessionId)) ?? fallbackCwd;
  const cwd = await currentCwd();
  const choice = await preparePackageCommand(
    runtime,
    { kind: 'selected', reference: selected.reference },
    cwd,
    content
  );
  if (!choice || choice === 'unavailable' || (await currentCwd()) !== cwd) return;
  return {
    reference: choice.reference,
    name: choice.name,
    arguments: words.arguments,
    ...(selected.explicitlySelected && { selectedInput: content }),
    ...(selected.attachments && { attachments: selected.attachments }),
  };
}

/** Re-check a queued choice at hand-over (`TriggerTurnDeps.preparePackageCommand`). */
export type PreparePackageCommand = (
  sessionId: string,
  content: string,
  cwd: string | undefined,
  packageCommand: QueuedPackageCommand
) => Promise<PackageCommandInvocation | undefined>;

/**
 * A runtime's turn for an installed command, with the runtime's refusal of the
 * command (`PackageCommandUnavailableError`) shown as the chat's "isn't
 * available" line, never as a failed turn or as the words sent plainly.
 *
 * @param sessionId - The chat.
 * @param turn - The runtime's turn.
 */
export async function* packageCommandTurn(
  sessionId: string,
  turn: AsyncGenerator<StreamEvent>
): AsyncGenerator<StreamEvent> {
  try {
    yield* turn;
  } catch (error) {
    if (!(error instanceof PackageCommandUnavailableError)) throw error;
    yield* installedCommandNotStarted(sessionId);
  }
}

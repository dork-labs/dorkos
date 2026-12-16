/**
 * What a space-side file asks the computer about how a turn would start (spec
 * `turns-survive-restarts` §3.4.1, T17c): `launchFacts`, `folderMayHoldTurns`
 * and `chatBusy`, and the one slot they are read through.
 *
 * A port in the import boundary's sense (`eslint-rules/import-boundary.js`,
 * `PORTS`): tasks, the work queue, to-dos, the relay, extensions and the rooms
 * all ask the computer before they start something, and it imports no domain,
 * only types from `packages/shared`. Startup puts this computer's face in the
 * slot (`startup/steps/session-services.ts`); another computer's face would
 * answer from its own status, and no caller changes. Each read passes the
 * question on and answers plain data; a face that lacks one gives no answer,
 * and the caller takes the fallback its row in the half page names.
 *
 * @module services/core/computer-reads/computer-reads
 */
import type {
  ComputerLaunchReads,
  FolderAnswer,
  LaunchFacts,
  LaunchFactsQuestion,
} from '@dorkos/shared/turn-launch-facts';

let source: (() => ComputerLaunchReads | undefined) | undefined;

/**
 * Point the reads at a computer face, or clear them.
 *
 * @param next - Where the face is found when a read is asked, or `undefined`.
 */
export function setComputerReads(next: (() => ComputerLaunchReads | undefined) | undefined): void {
  source = next;
}

/**
 * What a turn would start with on this computer.
 *
 * @param question - What to settle.
 * @returns The facts, or `undefined` when the face gives no answer.
 */
export async function launchFacts(question: LaunchFactsQuestion): Promise<LaunchFacts | undefined> {
  return source?.()?.launchFacts?.(question);
}

/**
 * Whether a folder may hold turns. A face with no answer refuses it.
 *
 * @param folder - The folder.
 * @param agentFolder - The calling agent's own home, when known.
 */
export function folderMayHoldTurns(folder: string, agentFolder?: string): FolderAnswer {
  return source?.()?.folderMayHoldTurns?.(folder, agentFolder) ?? 'no';
}

/**
 * Whether anything at all is running in a chat on this computer.
 *
 * @param chat - The chat, by any id it has held.
 * @returns Yes or no, or `undefined` when the face gives no answer.
 * @throws When the computer could not read it; each caller keeps today's answer.
 */
export async function chatBusy(chat: string): Promise<boolean | undefined> {
  return source?.()?.chatBusy?.(chat);
}

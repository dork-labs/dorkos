/**
 * What a shell command refused for a held-only folder tells the agent (DOR-5023): the same words
 * the file tools give for the same folder, so the agent reads one rule whichever way it tried.
 * Server side only: the guard's own process never loads these.
 *
 * @module services/runtimes/claude-code/folder-settings/held-folder-words
 */
import { ownExtensionsReadOnlyMessage } from './agent-extensions-deny.js';
import { devLinkReadOnlyMessage } from './dev-link-deny.js';
import type { ShellCheckAnswer } from '../shell-guard/shell-check.js';

/**
 * The words for a write the guard refused because the turn is held, or `undefined` when the
 * refusal was for some other reason. Another agent's mini apps are refused on every turn's file
 * tools, with no words of their own, so they keep the guard's usual words.
 *
 * @param about - What the refused write was about.
 */
export function heldFolderWords(about: ShellCheckAnswer['about']): string | undefined {
  if (about === 'dev-link') return devLinkReadOnlyMessage();
  if (about === 'own-mini-apps') return ownExtensionsReadOnlyMessage();
  return undefined;
}

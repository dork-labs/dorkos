/**
 * The installed package commands one OpenCode folder offers, before any runtime
 * exposure (DOR-4440). The verified text comes through the shared
 * package-command source; this module only places it in OpenCode's terms: the
 * nearest project root, the flat native name, and the description and template.
 *
 * @module services/runtimes/opencode/messaging/package-command-catalog
 */
import { realpath, stat } from 'node:fs/promises';
import { opencodePackageCommandName, opencodePackageCommandParts } from '@dorkos/harness';
import { verifiedPackageCommands } from '../../shared/package-commands/package-command-source.js';
import { openCodeProjectChain } from './project-instructions.js';

/** The exact origin and normalized content shared by the menu and the turn. */
export interface OpenCodePackageCommand {
  /** Native key without the leading slash used in the chat menu. */
  readonly name: string;
  /** The package the command comes from. */
  readonly packageName: string;
  /** The command's own name inside its package. */
  readonly command: string;
  readonly description: string | undefined;
  readonly template: string;
  /** The project folder whose installs offer it. */
  readonly projectRoot: string;
  /** The opaque name of the installed revision it was read from. */
  readonly revision: string;
}

/**
 * The verified commands for a folder, read again each time. The nearest
 * project or worktree root must match exactly, and a name two installs both
 * claim in the native flat namespace is offered by neither.
 *
 * @param cwd - The chat's folder.
 */
export async function readOpenCodePackageCommands(
  cwd: string | undefined
): Promise<readonly OpenCodePackageCommand[]> {
  if (!cwd) return [];
  const directory = await realpath(cwd).catch(() => undefined);
  if (!directory || !(await stat(directory).catch(() => undefined))?.isDirectory()) return [];
  const [projectRoot] = openCodeProjectChain(directory);
  if (!projectRoot) return [];
  const names = new Map<string, OpenCodePackageCommand | null>();
  for (const verified of await verifiedPackageCommands(projectRoot)) {
    const { description, template } = opencodePackageCommandParts(verified.text);
    if (template.trim().length === 0) continue;
    const name = opencodePackageCommandName(verified.packageName, verified.command);
    const entry: OpenCodePackageCommand = {
      name,
      packageName: verified.packageName,
      command: verified.command,
      description,
      template,
      projectRoot,
      revision: verified.revision,
    };
    names.set(name, names.has(name) ? null : entry);
  }
  // The folder must still be the one these installs were read for.
  const currentDirectory = await realpath(cwd).catch(() => undefined);
  if (currentDirectory !== directory || openCodeProjectChain(directory)[0] !== projectRoot)
    return [];
  return [...names.values()]
    .filter((entry): entry is OpenCodePackageCommand => entry !== null)
    .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
}

/**
 * How each kind of DorkOS install is named in an update message, and how a
 * person updates it.
 *
 * Every place that mentions an update reads this one table, chosen by how the
 * server was installed (`ServerConfig.installKind`), never by which window is
 * asking: a phone connected to the Mac app hears about the Mac app.
 *
 * @module entities/config/lib/install-update
 */
import type { InstallKind, ServerConfig } from '@dorkos/shared/types';

/** What to say about updates for one kind of install. */
export interface InstallUpdateInfo {
  /** The product, before a version number: "Mac app" in "Mac app 0.165.0". */
  name: string;
  /** The install as the subject of a sentence: "The Mac app" is up to date. */
  subject: string;
  /** The command that updates it, or `null` when no one command does. */
  command: string | null;
  /** What to do instead, when there is no command. */
  instruction: string | null;
}

const INSTALLS: Record<InstallKind, InstallUpdateInfo> = {
  'desktop-mac': {
    name: 'Mac app',
    subject: 'The Mac app',
    command: null,
    instruction: 'Install it from the app on your Mac.',
  },
  'desktop-windows': {
    name: 'Windows app',
    subject: 'The Windows app',
    command: null,
    instruction: 'Install it from the app on your PC.',
  },
  npm: {
    name: 'DorkOS',
    subject: 'DorkOS on npm',
    command: 'npm update -g dorkos',
    instruction: null,
  },
  homebrew: {
    name: 'DorkOS',
    subject: 'DorkOS on Homebrew',
    command: 'brew upgrade dorkos',
    instruction: null,
  },
  docker: {
    name: 'DorkOS',
    subject: 'DorkOS on Docker',
    command: null,
    instruction: 'Pull the new Docker image to update.',
  },
  dev: { name: 'DorkOS', subject: 'DorkOS', command: null, instruction: null },
  unknown: {
    name: 'DorkOS',
    subject: 'DorkOS',
    command: null,
    instruction: 'Update it the way you installed it.',
  },
};

/**
 * What to say about updates on this install.
 *
 * A server too old to send `installKind` is read as npm, which is what the app
 * always assumed before. A newer server's kind that this page can't name reads
 * as unknown.
 *
 * @param config - The server config, or `undefined` while it loads.
 */
export function installUpdateInfo(
  config: Pick<ServerConfig, 'installKind'> | undefined
): InstallUpdateInfo {
  return INSTALLS[config?.installKind ?? 'npm'] ?? INSTALLS.unknown;
}

/**
 * The same, for a desktop window's own app, which its updater answers for.
 *
 * @param platform - The shell's `process.platform`.
 */
export function desktopUpdateInfo(platform: NodeJS.Platform | undefined): InstallUpdateInfo {
  return INSTALLS[platform === 'win32' ? 'desktop-windows' : 'desktop-mac'];
}

/**
 * The places in a person's home folder whose contents run later, on their own:
 * shell startup files, git and SSH config, and login items. Server only. Shared
 * by the web approvals' folders (`relay-protected-roots.ts`) and the rule for
 * where a chat may start (`launch-caller.ts`), which may not import each other.
 *
 * @module shared/run-later-places
 */
import path from 'node:path';

/**
 * `$XDG_CONFIG_HOME` when set, which OpenCode, git, systemd and fish read
 * their config from instead of `~/.config`.
 *
 * @returns The absolute folder, or `null` when the variable is unset.
 */
export function xdgConfigHome(): string | null {
  // eslint-disable-next-line no-restricted-syntax -- XDG_CONFIG_HOME belongs to OpenCode, git, systemd and fish, not a DorkOS setting env.ts models
  const xdg = process.env.XDG_CONFIG_HOME;
  return xdg !== undefined && xdg !== '' ? xdg : null;
}

/**
 * Every config folder a program reads: `~/.config` always, and `$XDG_CONFIG_HOME` when set.
 *
 * @param home - The home folder.
 * @param xdg - `$XDG_CONFIG_HOME`, or `null` when unset.
 */
export function configDirs(home: string, xdg: string | null): string[] {
  return [path.join(home, '.config'), ...(xdg !== null ? [xdg] : [])];
}

/**
 * The places in the home folder whose contents run later, outside the one
 * run the owner read: shell startup files, git's global config and hooks,
 * SSH config and keys, and login items on macOS and Linux.
 *
 * | Place                                  | Why                                       |
 * | -------------------------------------- | ----------------------------------------- |
 * | `~/.gitconfig`, `~/.config/git/`       | can name programs git runs, global hooks  |
 * | `~/.zshrc`, `~/.zshenv`, `~/.zprofile` | run by every zsh                          |
 * | `~/.bashrc`, `~/.bash_profile`         | run by every bash                         |
 * | `~/.profile`                           | run at login                              |
 * | `~/.ssh/`                              | `config` runs commands; keys grant access |
 * | `~/Library/LaunchAgents/`              | macOS runs these at login                 |
 * | `~/.config/systemd/user/`              | Linux runs these as services              |
 * | `~/.config/autostart/`                 | Linux desktops run these at login         |
 * | `~/.config/fish/`                      | run by every fish shell                   |
 *
 * @param home - The home folder.
 * @param xdg - `$XDG_CONFIG_HOME`, or `null` when unset.
 * @returns Absolute files and folders, refused like the protected roots.
 */
export function homeRunLaterPlaces(home: string, xdg: string | null): string[] {
  return [
    ...['.gitconfig', '.zshrc', '.zshenv', '.zprofile', '.bashrc', '.bash_profile', '.profile'].map(
      (name) => path.join(home, name)
    ),
    path.join(home, '.ssh'),
    path.join(home, 'Library', 'LaunchAgents'),
    ...configDirs(home, xdg).flatMap((config) =>
      ['git', path.join('systemd', 'user'), 'autostart', 'fish'].map((rest) =>
        path.join(config, rest)
      )
    ),
  ];
}

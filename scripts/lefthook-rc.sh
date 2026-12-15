# Sourced by every git hook before lefthook runs (`rc:` in lefthook.yml). A POSIX sh
# fragment, not a program: it only changes PATH, and only when node or pnpm is missing.
#
# WHY. A git hook gets the PATH of whatever started git. A login shell puts node and pnpm
# there (nvm, Homebrew), but an agent's shell may not load the login files: after the
# Dec 14 2026 macOS update, chats ran `git commit` with no node and no pnpm on PATH, and
# every hook failed (`pnpm: command not found`, `env: node: No such file or directory`).
# The workaround was a hand-made lefthook-local.yml per worktree. This file is the
# tracked fix: it looks in the usual install places, so the same hooks run either way.
#
# WHAT IT LOOKS AT, in order, appending only folders that hold the missing tool:
#   node  nvm's newest install of the .nvmrc major (NVM_DIR, else ~/.nvm), then
#         Volta, fnm's default, Homebrew (/opt/homebrew, /usr/local)
#   pnpm  node's own folder (corepack shims), PNPM_HOME, ~/Library/pnpm,
#         ~/.local/share/pnpm, then Homebrew
# A PATH that already has both is left exactly as it was. Nothing here can fail a
# hook: if no folder has the tool, the hook runs and reports the missing tool itself.
# Fixtures: scripts/test-lefthook-rc.sh.

dorkos_rc_has() {
  command -v "$1" >/dev/null 2>&1
}

# Adds $1 at the END of PATH when it holds an executable $2 and $2 is still missing. The end,
# so the folder fills the gap without shadowing a tool the PATH already had (git, lefthook).
dorkos_rc_try() {
  if [ -n "$1" ] && [ -x "$1/$2" ] && ! dorkos_rc_has "$2"; then
    PATH="$PATH:$1"
    export PATH
  fi
}

# Prints nvm's newest installed version folder for one major (v24.19.0 over v24.9.1).
dorkos_rc_nvm_bin() {
  dorkos_rc_versions="$1/versions/node"
  [ -d "$dorkos_rc_versions" ] || return 0
  dorkos_rc_newest=$(ls "$dorkos_rc_versions" 2>/dev/null | grep -E "^v$2\\." | sort -t . -k 2,2n -k 3,3n | tail -n 1)
  [ -n "$dorkos_rc_newest" ] && printf '%s\n' "$dorkos_rc_versions/$dorkos_rc_newest/bin"
  return 0
}

if ! dorkos_rc_has node || ! dorkos_rc_has pnpm; then
  dorkos_rc_major=24
  if [ -r .nvmrc ]; then
    dorkos_rc_major=$(tr -dc '0-9.' <.nvmrc | cut -d . -f 1)
    [ -n "$dorkos_rc_major" ] || dorkos_rc_major=24
  fi
  dorkos_rc_try "$(dorkos_rc_nvm_bin "${NVM_DIR:-$HOME/.nvm}" "$dorkos_rc_major")" node
  dorkos_rc_try "$HOME/.volta/bin" node
  dorkos_rc_try "${FNM_DIR:-$HOME/.local/share/fnm}/aliases/default/bin" node
  # DORKOS_RC_TEST_SYSTEM_DIRS is for the fixtures only, which must not find this computer's Homebrew.
  for dorkos_rc_dir in ${DORKOS_RC_TEST_SYSTEM_DIRS-/opt/homebrew/bin /usr/local/bin}; do
    dorkos_rc_try "$dorkos_rc_dir" node
  done

  if dorkos_rc_has node; then
    dorkos_rc_try "$(dirname "$(command -v node)")" pnpm
  fi
  dorkos_rc_try "${PNPM_HOME:-}" pnpm
  dorkos_rc_try "$HOME/Library/pnpm" pnpm
  dorkos_rc_try "$HOME/.local/share/pnpm" pnpm
  for dorkos_rc_dir in ${DORKOS_RC_TEST_SYSTEM_DIRS-/opt/homebrew/bin /usr/local/bin}; do
    dorkos_rc_try "$dorkos_rc_dir" pnpm
  done
fi

unset dorkos_rc_major dorkos_rc_versions dorkos_rc_newest dorkos_rc_dir
unset -f dorkos_rc_has dorkos_rc_try dorkos_rc_nvm_bin

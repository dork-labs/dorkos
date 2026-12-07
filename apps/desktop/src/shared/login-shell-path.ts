/**
 * The delimiter the login-shell PATH probe wraps its answer in.
 *
 * It lives here, apart from the probe itself (`main/shell-path.ts`), because
 * three places have to agree on it and only one of them can import Electron:
 * the probe that builds the shell command, its unit tests, and
 * `scripts/smoke-packaged.ts`, which launches the packaged app against a fake
 * login shell and needs to speak the same protocol. A copy in the smoke script
 * could drift from the probe and the smoke would go quietly green against a
 * shell nobody was reading.
 *
 * Why a delimiter at all: the probe runs the user's shell *interactively*,
 * because that is the only way to see a PATH exported from `~/.zshrc` — and an
 * interactive shell prints whatever that person's rc files print, all of it on
 * the same stdout as the answer. Marking both ends is what lets the parser find
 * the answer inside the noise.
 *
 * What sits between the markers is the shell's whole `env` dump, from which the
 * probe reads `PATH` and a few switches — see {@link LOGIN_SHELL_PROBE_SCRIPT}
 * for why it asks that way rather than interpolating `$PATH`.
 *
 * @module shared/login-shell-path
 */

/** Wraps the `env` dump the login-shell probe prints, on both sides. */
export const LOGIN_SHELL_PATH_MARKER = '__dorkos_path__';

/**
 * The one command the probe runs in the user's shell.
 *
 * It asks for the whole exported environment rather than for `$PATH`, and that
 * is not incidental. Interpolating the variable means writing it in the shell's
 * own syntax, and the syntaxes disagree in a way that fails *quietly*: fish
 * keeps `PATH` as a list, so `"$PATH"` there expands space-separated, which
 * parses as a single junk entry. `env` sidesteps the question entirely — it
 * prints what a child process spawned from that shell would actually receive,
 * colon-joined in every shell including fish. Shells that reject the flags
 * (tcsh/csh do) print no marker and the probe falls back cleanly.
 *
 * `env -0` ends each variable with a NUL instead of a line break, so a value
 * that holds a line break cannot pass for a second variable (DOR-5052). macOS
 * and GNU `env` both take `-0`; an `env` that refuses it prints nothing on
 * stdout, and the plain `env` after `||` answers instead.
 */
export const LOGIN_SHELL_PROBE_SCRIPT = `printf %s '${LOGIN_SHELL_PATH_MARKER}'; env -0 2>/dev/null || env; printf %s '${LOGIN_SHELL_PATH_MARKER}'`;

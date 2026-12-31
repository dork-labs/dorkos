/**
 * Routes the commands about signing in and the computer password:
 * `dorkos sign-in`, `dorkos sign-out` and `dorkos computer password`, plus the
 * old names for them, `dorkos cloud` and `dorkos auth`.
 *
 * `cli.ts` hands every one of those first words here before its strict
 * top-level `parseArgs`, so their own flags are not rejected. An old name prints
 * one line on stderr with the new name, then runs the same code as the new one.
 *
 * The dispatchers are imported only when used: they load the database, the sign-in
 * library and server modules.
 *
 * @module commands/sign-in-routes
 */
import fs from 'node:fs';
import type { CredentialPrompt } from './auth-commands.js';
import type { AccountSeams } from './cloud-dispatcher.js';

/** What a test puts in place of the network, the browser and a typed password. */
interface SignInRouteSeams {
  /** Where an email or password that no flag gave comes from. */
  credentials?: () => CredentialPrompt;
  /** The account service and the browser. */
  account?: AccountSeams;
}

const isHelp = (word: string | undefined): boolean => word === '--help' || word === '-h';

/** `dorkos computer password …`; `dorkos computer` alone prints the same help. */
async function runComputer(
  dorkHome: string,
  words: string[],
  seams: SignInRouteSeams
): Promise<number> {
  const { refuseUnknownPasswordCommand, runComputerPassword } =
    await import('./auth-dispatcher.js');
  const [subject, ...rest] = words;
  if (subject === 'password') return runComputerPassword(dorkHome, rest, seams.credentials);
  if (subject === undefined || isHelp(subject)) return runComputerPassword(dorkHome, ['--help']);
  return refuseUnknownPasswordCommand();
}

/** `dorkos sign-in …` and `dorkos sign-out …`. */
async function runAccount(
  dorkHome: string,
  command: 'sign-in' | 'sign-out',
  args: string[],
  seams: SignInRouteSeams
): Promise<number> {
  fs.mkdirSync(dorkHome, { recursive: true });
  const { runSignIn, runSignOut } = await import('./cloud-dispatcher.js');
  const run = command === 'sign-in' ? runSignIn : runSignOut;
  return run(dorkHome, args, seams.account);
}

/**
 * Say an old name's new name. Both are written out in this file: nothing a
 * person typed is ever printed, because a password can be on that line.
 */
function sayNewName(oldName: string, newName: string): void {
  console.error(`\`${oldName}\` is now \`${newName}\`.`);
}

/**
 * The old names under `dorkos auth`.
 *
 * @deprecated since 0.169, remove in 0.189. Use `dorkos computer password`.
 */
async function runOldAuthName(
  dorkHome: string,
  words: string[],
  seams: SignInRouteSeams
): Promise<number> {
  const [subcommand, ...args] = words;
  if (subcommand === 'enable') {
    sayNewName('dorkos auth enable', 'dorkos computer password set');
    return runComputer(dorkHome, ['password', 'set', ...args], seams);
  }
  if (subcommand === 'reset-password') {
    sayNewName('dorkos auth reset-password', 'dorkos computer password reset');
    return runComputer(dorkHome, ['password', 'reset', ...args], seams);
  }
  sayNewName('dorkos auth', 'dorkos computer password');
  if (subcommand === undefined || isHelp(subcommand)) return runComputer(dorkHome, [], seams);
  const { refuseUnknownPasswordCommand } = await import('./auth-dispatcher.js');
  return refuseUnknownPasswordCommand();
}

/**
 * The old names under `dorkos cloud`. `logout` and `status` have never read the
 * words after them, so those words are left out rather than refused.
 *
 * @deprecated since 0.169, remove in 0.189. Use `dorkos sign-in` and `dorkos sign-out`.
 */
async function runOldCloudName(
  dorkHome: string,
  words: string[],
  seams: SignInRouteSeams
): Promise<number> {
  const [subcommand, ...args] = words;
  const wantsHelp = isHelp(args[0]);
  if (subcommand === 'login') {
    sayNewName('dorkos cloud login', 'dorkos sign-in');
    return runAccount(dorkHome, 'sign-in', wantsHelp ? ['--help'] : args, seams);
  }
  if (subcommand === 'logout') {
    sayNewName('dorkos cloud logout', 'dorkos sign-out');
    return runAccount(dorkHome, 'sign-out', wantsHelp ? ['--help'] : [], seams);
  }
  if (subcommand === 'status') {
    sayNewName('dorkos cloud status', 'dorkos sign-in --status');
    return runAccount(dorkHome, 'sign-in', wantsHelp ? ['--help'] : ['--status'], seams);
  }
  sayNewName('dorkos cloud', 'dorkos sign-in');
  if (subcommand === undefined || isHelp(subcommand) || wantsHelp) {
    return runAccount(dorkHome, 'sign-in', ['--help'], seams);
  }
  console.error('Unknown command.');
  console.error('Usage: dorkos sign-in [--name <name>] [--status], or dorkos sign-out');
  return 1;
}

/**
 * Run a command whose first word is `computer`, `sign-in`, `sign-out`, or one
 * of the old `auth` and `cloud`.
 *
 * @param dorkHome - The resolved `~/.dork` data directory (set by `cli.ts`).
 * @param words - The command as typed, from its first word on.
 * @param seams - Stand-ins for the network, the browser and typed input, for tests.
 * @returns The intended process exit code.
 */
export async function runSignInRoute(
  dorkHome: string,
  words: string[],
  seams: SignInRouteSeams = {}
): Promise<number> {
  const [first, ...rest] = words;
  switch (first) {
    case 'computer':
      return runComputer(dorkHome, rest, seams);
    case 'sign-in':
    case 'sign-out':
      return runAccount(dorkHome, first, rest, seams);
    case 'auth':
      return runOldAuthName(dorkHome, rest, seams);
    case 'cloud':
      return runOldCloudName(dorkHome, rest, seams);
    default:
      throw new Error('Not a sign-in command.');
  }
}

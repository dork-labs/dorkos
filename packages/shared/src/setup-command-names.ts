/**
 * The names and word shapes `setup-command-text.ts` goes by: variables, programs,
 * files, hosts and the shapes services give their keys.
 *
 * @module shared/setup-command-names
 */
import { SECRET_NAME_PATTERN } from './global-mcp-schemas.js';
import { isSecretName } from './secret-text.js';

/** Variables that load code or choose a program, shown with any key in them replaced. */
export const RUN_NAMES =
  /^(?:NODE_(?:OPTIONS|PATH|TLS_REJECT_UNAUTHORIZED|EXTRA_CA_CERTS)|BASH_ENV|CLAUDE_CODE_SHELL(?:_PREFIX)?|ENV|PATH|SHELL|PS4|EDITOR|VISUAL|PAGER|(?:LD|DYLD)_\w+|PYTHON(?:STARTUP|PATH|HOME)|PERL5(?:OPT|LIB|DB)|RUBY(?:OPT|LIB)|(?:JAVA_TOOL|JDK_JAVA|_JAVA)_OPTIONS|GIT_(?:SSH|EXEC_PATH|EDITOR|PAGER|ASKPASS|CONFIG\w*)|\w+_COMMAND)$/i;
/** Variables that say where traffic or packages go, shown by scheme and host. */
export const HOST_NAMES = /(?:^|_)(?:BASE_URL|PROXY|REGISTRY|INDEX_URL)$/i;
/** Package manager settings, which may do either. */
export const PACKAGE_NAMES = /^(?:NPM|PNPM|YARN)_CONFIG_\w+$/i;

/** Programs that take a header after `-H` and a sign-in after `-u`. */
export const HTTP_PROGRAMS = new Set(['curl', 'wget', 'http', 'https', 'xh', 'mcp-remote']);
/** Programs that take `NAME=value` after `-e`. */
export const CONTAINER_PROGRAMS = new Set(['docker', 'podman', 'nerdctl', 'container']);
/** Programs whose `-p` takes a password glued to it. */
export const DATABASE_PROGRAMS = new Set([
  'mysql',
  'mysqldump',
  'mysqladmin',
  'mariadb',
  'mariadb-dump',
]);
/** Programs that run the first plain word they are given, whatever flags come before it. */
export const RUNNERS = new Set(
  'npx npm pnpm pnpx yarn bun bunx deno node nodejs tsx ts-node uv uvx pip pipx python python3 ruby perl php sh bash zsh dash fish'.split(
    ' '
  )
);
/** Shells, whose `-c` takes a whole command. */
export const SHELLS = new Set(['sh', 'bash', 'zsh', 'dash', 'fish', 'ksh']);
/** Words a {@link RUNNERS} program takes before the thing it runs. */
export const RUN_WORDS = new Set(['run', 'exec', 'dlx', 'x', 'tool']);
/** Words before the program itself. */
export const WRAPPERS = new Set(
  'sudo env exec time timeout nohup command nice xargs cmd eval if while until then do else elif !'.split(
    ' '
  )
);

const ANCHORED_PATH = /^(?:\.{1,2}|~)?(?:\/[\w.@-]+)+\/?$/;
const FILE_NAME =
  /^[\w@.-]+(?:\/[\w@.-]+)*\.(?:sh|bash|zsh|[cm]?[jt]sx?|py|rb|pl|php|exe|bat|cmd|ps1|command|jar|wasm|json|ya?ml|toml|env|txt|pem|key|conf)$/i;
const SCOPED_PACKAGE = /^@[\w.~-]+\/[\w.~-]+(?:@[\w.^~-]+)?$/;
/** A host name, with or without a port. */
export const HOST = /^(?:[a-z0-9-]{1,63}\.)+[a-z][a-z0-9-]{0,62}(?::\d{1,5})?$/;

/** Whether a setting, variable, header or flag name says its value is private. */
export function namesPrivateValue(name: string): boolean {
  return isSecretName(name) || SECRET_NAME_PATTERN.test(name);
}

/** Whether a long run reads as generated: letters and digits mixed all the way along. */
function looksGenerated(run: string): boolean {
  if (!/\d/.test(run)) return false;
  const changes = (run.match(/\d[A-Za-z]|[A-Za-z]\d/g) ?? []).length;
  if (/^[a-z][a-z0-9]{0,7}_/.test(run)) return changes >= 3;
  return changes >= 4 && /[a-z]/.test(run) && /[A-Z]/.test(run);
}

/** Whether a word names a file or a package, which a person has to see. */
export function namesFile(word: string): boolean {
  if (SCOPED_PACKAGE.test(word)) return true;
  const isFile = FILE_NAME.test(word);
  if (!isFile && !ANCHORED_PATH.test(word)) return false;
  // A build tool may put a hash in a file's name, and which file it is still matters.
  const folders = isFile ? word.split('/').slice(0, -1) : word.split('/');
  return !folders.some((part) => part.length >= 20 && looksGenerated(part));
}

/** Shapes services give their keys, each one unbroken run. `keep` decides on the whole match. */
const KEY_SHAPES: readonly [RegExp, (run: string) => boolean][] = [
  [
    /(?<![A-Za-z0-9_])(?:(?:sk|pk|rk)[-_]|gh[opsu]_|github_pat_|glpat-|npm_|xox[a-z]-|xapp-|ntn_|secret_|AIza)[\w.-]{10,512}/g,
    (run) => /\d/.test(run) && (/[A-Z]/.test(run) || (run.match(/\d[a-z]/g) ?? []).length > 1),
  ],
  [/\b(?:AKIA|ASIA|AGPA|AIDA|AROA|ANPA)[0-9A-Z]{16}\b/g, () => true],
  [/(?<=\bbot)\d{5,20}:[\w-]{30,128}/g, () => true],
  [/(?<![A-Za-z0-9_])eyJ[\w-]{10,2048}\.[\w-]{10,2048}\.[\w-]{10,2048}/g, () => true],
  [/[A-Za-z0-9_-]{20,}/g, looksGenerated],
  [
    /(?<![\w+/=.-])[A-Za-z0-9+/]{40,}={0,2}(?![\w.-])/g,
    (run) => run.split('/').some((part) => part.length >= 16 && looksGenerated(part)),
  ],
];

/** Replace each run shaped like a key, wherever it stands in one word. */
export function maskKeyShapes(word: string, standIn: string): string {
  if (namesFile(word)) return word;
  return KEY_SHAPES.reduce(
    (text, [shape, isKey]) => text.replace(shape, (run) => (isKey(run) ? standIn : run)),
    word
  );
}

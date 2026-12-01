/**
 * DorkOS Publish: what a page may hold. The served types, the secret-name
 * rules and the check a file list must pass, which the service applies at
 * step one and a caller may apply before it sends. Re-exported from
 * `publish.ts`.
 */
import { z } from 'zod';

// ---------------------------------------------------------------------------

/**
 * The file types a page may serve, by extension (lowercased, the last one),
 * with the content type each is served as. Any other type is refused with
 * `not_publishable` `content_type_refused`, and a file whose stated
 * `contentType` differs from its extension's with `content_type_mismatch`.
 * Source maps are not on it: one can carry the source of the files it was
 * built from.
 */
export const PUBLISH_SERVED_TYPES: Readonly<Record<string, string>> = Object.freeze({
  '.html': 'text/html; charset=utf-8',
  '.htm': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.avif': 'image/avif',
  '.ico': 'image/x-icon',
  '.bmp': 'image/bmp',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
  '.txt': 'text/plain; charset=utf-8',
  '.wasm': 'application/wasm',
  '.pdf': 'application/pdf',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
});

/**
 * The content type a path is served as, or `undefined` when its type is not
 * on {@link PUBLISH_SERVED_TYPES}.
 *
 * @param path - A page-relative path.
 */
export function publishContentTypeFor(path: string): string | undefined {
  const name = path.slice(path.lastIndexOf('/') + 1).toLowerCase();
  const dot = name.lastIndexOf('.');
  if (dot <= 0) return undefined;
  return PUBLISH_SERVED_TYPES[name.slice(dot)];
}

/** Extensions of files that hold keys, certificates or infrastructure secrets. */
const SECRET_EXTENSIONS = [
  '.pem',
  '.key',
  '.p12',
  '.pfx',
  '.jks',
  '.keystore',
  '.tfvars',
  '.tfstate',
] as const;

/** Private SSH key names. Their `.pub` halves are public. */
const SSH_KEY_PREFIXES = ['id_rsa', 'id_ed25519', 'id_ecdsa', 'id_dsa'] as const;

/** Whole names that hold a token or a password. */
const SECRET_FILE_NAMES: ReadonlySet<string> = new Set([
  '.netrc',
  '.npmrc',
  '.pypirc',
  '.envrc',
  '.dev.vars',
  '.git-credentials',
  '.pgpass',
  'application_default_credentials.json',
  'credentials',
  'credentials.json',
]);

/** Names that hold a secret only at a known spot. */
const SECRET_PATH_TAILS = ['.docker/config.json', '.kube/config'] as const;

/** `.env.*` names that are templates, not secrets. */
const ENV_TEMPLATES: ReadonlySet<string> = new Set(['.env.example', '.env.sample']);

/**
 * The secret-name rules a page's files are checked against, by name only.
 * A file one matches is refused with `not_publishable` `secret_name`, the same
 * rules DorkOS applies before it copies a file.
 */
export const PUBLISH_SECRET_NAME_RULES = Object.freeze({
  extensions: SECRET_EXTENSIONS,
  sshKeyPrefixes: SSH_KEY_PREFIXES,
  names: [...SECRET_FILE_NAMES],
  pathTails: SECRET_PATH_TAILS,
  envTemplates: [...ENV_TEMPLATES],
});

/**
 * Whether a page-relative path's name says it holds a secret.
 *
 * @param path - A page-relative, `/`-separated path.
 */
export function isPublishSecretName(path: string): boolean {
  const lower = path.slice(path.lastIndexOf('/') + 1).toLowerCase();
  if (lower === '.env') return true;
  if (lower.startsWith('.env.') && !ENV_TEMPLATES.has(lower)) return true;
  if (SECRET_EXTENSIONS.some((ext) => lower.endsWith(ext))) return true;
  if (!lower.endsWith('.pub') && SSH_KEY_PREFIXES.some((key) => lower.startsWith(key))) return true;
  if (SECRET_FILE_NAMES.has(lower)) return true;
  if (lower.endsWith('.json') && lower.includes('service-account')) return true;
  const rel = path.toLowerCase();
  return SECRET_PATH_TAILS.some((tail) => rel === tail || rel.endsWith(`/${tail}`));
}

/** The longest page-relative path, in characters. */
export const PUBLISH_PATH_MAX_CHARS = 512 as const;

/**
 * Why a file list cannot be published. Sent as `reason` on `not_publishable`,
 * with `path` naming the first file refused where there is one.
 */
export const PublishNotPublishableReasonSchema = z
  .enum([
    'no_index_file',
    'path_invalid',
    'path_duplicate',
    'path_hidden',
    'path_reserved',
    'node_modules',
    'source_map',
    'secret_name',
    'content_type_refused',
    'content_type_mismatch',
  ])
  .describe(
    'Why a file list cannot be published (path_invalid: absolute, a dot or empty segment, a backslash, a control character, ? or #, a lone surrogate, or too long): no index.html at its top, a path that is malformed, repeated, hidden, reserved or under node_modules, a source map, a name that says it holds a secret, or a type not served or not matching its extension.'
  );

/** Why a file list cannot be published. */
export type PublishNotPublishableReason = z.infer<typeof PublishNotPublishableReasonSchema>;

/**
 * The first reason a file list cannot be published, with the path it is
 * about, or `undefined` when every file may be published. The service checks
 * the same rules at step one, so a caller may check before it sends.
 *
 * @param files - The file list a caller would send.
 */
export function publishRefusal(
  files: readonly { path: string; contentType: string }[]
): { reason: PublishNotPublishableReason; path?: string } | undefined {
  const seen = new Set<string>();
  for (const file of files) {
    const { path } = file;
    const parts = path.split('/');
    if (
      path.length === 0 ||
      path.length > PUBLISH_PATH_MAX_CHARS ||
      path.startsWith('/') ||
      path.includes('\\') ||
      hasUnservableCharacter(path) ||
      parts.some((part) => part === '' || part === '.' || part === '..')
    ) {
      return { reason: 'path_invalid', path };
    }
    if (seen.has(path)) return { reason: 'path_duplicate', path };
    seen.add(path);
    if (parts.includes('node_modules')) return { reason: 'node_modules', path };
    if (parts.some((part) => part.startsWith('.'))) return { reason: 'path_hidden', path };
    if (parts[0] === '_dorkos') return { reason: 'path_reserved', path };
    if (path.toLowerCase().endsWith('.map')) return { reason: 'source_map', path };
    if (isPublishSecretName(path)) return { reason: 'secret_name', path };
    const type = publishContentTypeFor(path);
    if (type === undefined) return { reason: 'content_type_refused', path };
    if (file.contentType !== type) return { reason: 'content_type_mismatch', path };
  }
  if (!seen.has('index.html')) return { reason: 'no_index_file' };
  return undefined;
}

/**
 * Whether a path holds a character no served file may have: a control
 * character (a newline among them), which would make two file lists share a
 * digest; `?` or `#`, which a link can never reach; or half of a surrogate
 * pair, which is not well-formed Unicode and has no one way to be written as
 * UTF-8.
 *
 * @param path - A page-relative path.
 */
function hasUnservableCharacter(path: string): boolean {
  for (const char of path) {
    // A code point, so a whole pair reads above 0xffff and a lone half inside the range.
    const code = char.codePointAt(0)!;
    if (code < 0x20 || code === 0x7f || char === '?' || char === '#') return true;
    if (code >= 0xd800 && code <= 0xdfff) return true;
  }
  return false;
}

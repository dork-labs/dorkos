/**
 * The checks a copy asks of a file by its name alone (spec `publish-and-share`
 * §5.2): a secret name, a hidden or tool path, a name DorkOS keeps, a source
 * map, and a type the content host does not serve.
 *
 * Every rule reads the name the way a Mac disk does: Unicode NFC, then lower
 * case. So `.ENV`, `Deploy.PEM` and `APP.JS.MAP` are caught like their plain
 * spellings. Every rule today is plain ASCII, which no Unicode form changes, so
 * NFC alters no answer yet; it is there for a rule that is not ASCII.
 *
 * Last, a name a link can't reach (`?`, `#`, a control character, half a
 * surrogate pair, or a path over the contract's length) is left out on its
 * own, before the contract's `publishRefusal` would refuse the whole list.
 *
 * @module services/publishing-copy/name-rules
 */
import {
  PUBLISH_PATH_MAX_CHARS,
  isPublishSecretName,
  publishContentTypeFor,
} from '@dork-labs/cloud-api';
import type { PublishCopyLeftOutReason } from './types.js';

/** The folder name tools keep their downloads in. */
const TOOL_FOLDER = 'node_modules';

/** The top folder the content host keeps for itself (spec §6.3). */
const RESERVED_TOP = '_dorkos';

/** The content type a doc's markdown source is read as. Never served. */
export const MARKDOWN_CONTENT_TYPE = 'text/markdown; charset=utf-8';

/** Markdown extensions a doc source may have. */
const MARKDOWN_EXTENSIONS = ['.md', '.markdown'] as const;

/**
 * A page-relative path as the rules compare it: NFC, lower case.
 *
 * @param rel - A `/`-separated page-relative path.
 */
export function ruleName(rel: string): string {
  return rel.normalize('NFC').toLowerCase();
}

/**
 * Whether a folder is left out whole, never walked into: one whose name starts
 * with `.` or is `node_modules`.
 *
 * @param name - The folder's own name.
 */
export function isHiddenOrToolFolder(name: string): boolean {
  const rule = ruleName(name);
  return rule.startsWith('.') || rule === TOOL_FOLDER;
}

/**
 * The content type a kept file is copied as, or `undefined` when its type is
 * not served. A doc's markdown source counts only when `allowMarkdown` is set.
 *
 * @param rel - A page-relative path.
 * @param allowMarkdown - Whether markdown is read as a doc's source.
 */
export function copyContentType(rel: string, allowMarkdown: boolean): string | undefined {
  const rule = ruleName(rel);
  if (allowMarkdown && MARKDOWN_EXTENSIONS.some((ext) => rule.endsWith(ext))) {
    return MARKDOWN_CONTENT_TYPE;
  }
  return publishContentTypeFor(rule);
}

/**
 * Whether a page-relative path is one no link can reach, by the contract's own
 * `path_invalid` rules (`publishRefusal`): longer than
 * `PUBLISH_PATH_MAX_CHARS`, or holding a control character, `?`, `#`, or half
 * of a surrogate pair.
 *
 * @param rel - A page-relative path, as the disk spells it.
 */
export function isUnreachableName(rel: string): boolean {
  if (rel.length > PUBLISH_PATH_MAX_CHARS) return true;
  for (const char of rel) {
    // A code point, so a whole pair reads above 0xffff and a lone half inside the range.
    const code = char.codePointAt(0) ?? 0;
    if (code < 0x20 || code === 0x7f || char === '?' || char === '#') return true;
    if (code >= 0xd800 && code <= 0xdfff) return true;
  }
  return false;
}

/**
 * Why a file is left out by its name, in the order of §5.2 from the secret
 * name on, then a name a link can't reach, or `null` when its name passes.
 * The protected list is asked before this, on the real path.
 *
 * @param rel - A page-relative path.
 * @param allowMarkdown - Whether markdown is read as a doc's source.
 */
export function nameRefusal(rel: string, allowMarkdown: boolean): PublishCopyLeftOutReason | null {
  const rule = ruleName(rel);
  const parts = rule.split('/');
  if (isPublishSecretName(rule)) return 'secret_name';
  if (parts.some((part) => part.startsWith('.') || part === TOOL_FOLDER)) return 'hidden_or_tool';
  if (parts[0] === RESERVED_TOP) return 'reserved_name';
  if (rule.endsWith('.map')) return 'source_map';
  if (copyContentType(rel, allowMarkdown) === undefined) return 'not_web_file';
  if (isUnreachableName(rel)) return 'bad_name';
  return null;
}

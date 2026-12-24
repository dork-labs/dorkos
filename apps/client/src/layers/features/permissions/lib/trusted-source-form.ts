/**
 * What the "Trusted sources" add control sends: the person's answers, turned into an entry and
 * checked against the same shape the server holds it to (`TrustedSourceAddSchema`) before it
 * leaves the app. An MCP server is sent as the candidate the server issued, never an endpoint.
 *
 * @module features/permissions/lib/trusted-source-form
 */
import {
  TRUSTED_CODE_HOSTS,
  TrustedSourceAddSchema,
  type TrustedSourceAdd,
} from '@dorkos/shared/permissions';
import {
  TRUSTED_SOURCE_BAD_FOLDER,
  TRUSTED_SOURCE_BAD_HOST,
  TRUSTED_SOURCE_BAD_PATH,
  TRUSTED_SOURCE_PICK_ACCOUNT,
  TRUSTED_SOURCE_PICK_MCP,
} from './trusted-sources-copy';

/** The kinds a person can pick. */
export type PickableTrustedSourceKind = 'connection' | 'host' | 'mcp-server' | 'local-path';

/** The add control's answers. */
export interface TrustedSourceForm {
  kind: PickableTrustedSourceKind;
  /** The picked connection, for `connection`. */
  connection?: { connectionId: string; toolkit: string } | undefined;
  /** What the person typed for a host. */
  host: string;
  /** What the person typed for an owner or repo, read only on a code host. */
  path: string;
  /** What the person typed for a folder. */
  folder: string;
  /** The picked MCP server's candidate id, for `mcp-server`. */
  candidate?: string | undefined;
}

/** The names a toolkit may carry into an entry, for its label. */
const TOOLKIT_NAME = /^[\w.-]{1,80}$/;

/**
 * A typed host as the list holds it: trimmed, lowercase, with no scheme or trailing slash.
 *
 * @param typed - What the person typed.
 */
function normalizeHost(typed: string): string {
  return typed
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//, '')
    .replace(/\/+$/, '');
}

/**
 * Whether a host takes an owner or repo after it.
 *
 * @param typed - What the person typed for the host.
 */
export function isCodeHost(typed: string): boolean {
  return TRUSTED_CODE_HOSTS.includes(normalizeHost(typed));
}

/**
 * Build the entry the form names, or say what to fix.
 *
 * @param form - The add control's answers.
 */
export function trustedSourceFromForm(
  form: TrustedSourceForm
): { entry: TrustedSourceAdd } | { error: string } {
  switch (form.kind) {
    case 'connection': {
      if (!form.connection) return { error: TRUSTED_SOURCE_PICK_ACCOUNT };
      const { connectionId, toolkit } = form.connection;
      return checked(
        {
          kind: 'connection',
          connectionId,
          ...(TOOLKIT_NAME.test(toolkit) ? { toolkit } : {}),
        },
        TRUSTED_SOURCE_PICK_ACCOUNT
      );
    }
    case 'host': {
      const host = normalizeHost(form.host);
      const path = form.path.trim().replace(/^\/+|\/+$/g, '');
      if (!TrustedSourceAddSchema.safeParse({ kind: 'host', host }).success) {
        return { error: TRUSTED_SOURCE_BAD_HOST };
      }
      return checked(
        { kind: 'host', host, ...(path && isCodeHost(host) ? { path } : {}) },
        TRUSTED_SOURCE_BAD_PATH
      );
    }
    case 'mcp-server':
      return checked({ kind: 'mcp-server', candidate: form.candidate }, TRUSTED_SOURCE_PICK_MCP);
    case 'local-path':
      return checked({ kind: 'local-path', path: form.folder.trim() }, TRUSTED_SOURCE_BAD_FOLDER);
  }
}

/** The entry when it fits the shape the server holds it to, otherwise the sentence to show. */
function checked(
  candidate: unknown,
  error: string
): { entry: TrustedSourceAdd } | { error: string } {
  const parsed = TrustedSourceAddSchema.safeParse(candidate);
  return parsed.success ? { entry: parsed.data } : { error };
}

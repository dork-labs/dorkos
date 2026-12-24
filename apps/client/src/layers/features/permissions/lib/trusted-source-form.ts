/**
 * What the "Trusted sources" add control sends: the person's answers, turned into an entry and
 * checked against the same shape the server holds it to (`TrustedSourceAddSchema`) before it
 * leaves the app. An MCP server is sent as the candidate the server issued, never an endpoint.
 *
 * @module features/permissions/lib/trusted-source-form
 */
import {
  connectionScopeValue,
  NARROWABLE_TOOLKIT_SCOPES,
  TRUSTED_CODE_HOSTS,
  TrustedSourceAddSchema,
  type TrustedSourceAdd,
} from '@dorkos/shared/permissions';
import {
  TRUSTED_SOURCE_BAD_CHANNEL,
  TRUSTED_SOURCE_BAD_FOLDER,
  TRUSTED_SOURCE_BAD_HOST,
  TRUSTED_SOURCE_BAD_PATH,
  TRUSTED_SOURCE_BAD_REPO,
  TRUSTED_SOURCE_PICK_ACCOUNT,
  TRUSTED_SOURCE_PICK_MCP,
  TRUSTED_SOURCE_PICK_TEAM,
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
  /**
   * The one place a connection is narrowed to, for an app that can narrow: a Linear team's id
   * and name, or a typed GitHub repo or Slack channel id. Empty or absent: the whole account.
   */
  scope?: { value: string; label?: string | undefined } | undefined;
}

/** The names a toolkit may carry into an entry, for its label. */
const TOOLKIT_NAME = /^[\w.-]{1,80}$/;

/** The apps a connection can be narrowed in. */
export type NarrowableToolkit = keyof typeof NARROWABLE_TOOLKIT_SCOPES;

/**
 * The app a connection can be narrowed in, or `undefined` for any other app.
 *
 * @param toolkit - The connection's app.
 */
export function narrowableToolkit(toolkit: string | undefined): NarrowableToolkit | undefined {
  const app = toolkit?.toLowerCase();
  return app && Object.hasOwn(NARROWABLE_TOOLKIT_SCOPES, app)
    ? (app as NarrowableToolkit)
    : undefined;
}

/** What to say when a typed place isn't one, by app. */
const BAD_SCOPE: Readonly<Record<NarrowableToolkit, string>> = {
  linear: TRUSTED_SOURCE_PICK_TEAM,
  github: TRUSTED_SOURCE_BAD_REPO,
  slack: TRUSTED_SOURCE_BAD_CHANNEL,
};

/** A connection entry, narrowed when the form names a place in an app that can narrow. */
function connectionEntry(
  connection: { connectionId: string; toolkit: string },
  scope: TrustedSourceForm['scope']
): { entry: TrustedSourceAdd } | { error: string } {
  const { connectionId, toolkit } = connection;
  const entry = {
    kind: 'connection',
    connectionId,
    ...(TOOLKIT_NAME.test(toolkit) ? { toolkit } : {}),
  };
  const app = narrowableToolkit(toolkit);
  const typed = scope?.value.trim() ?? '';
  if (!app || typed === '') return checked(entry, TRUSTED_SOURCE_PICK_ACCOUNT);
  const kind = NARROWABLE_TOOLKIT_SCOPES[app];
  const value = connectionScopeValue(
    kind,
    app === 'github' ? typed.replace(/^\/+|\/+$/g, '') : typed
  );
  if (value === undefined) return { error: BAD_SCOPE[app] };
  const label = scope?.label?.trim();
  return checked(
    {
      ...entry,
      toolkit: app,
      scope: { kind, value, ...(label ? { label: label.slice(0, 120) } : {}) },
    },
    BAD_SCOPE[app]
  );
}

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
    case 'connection':
      return form.connection
        ? connectionEntry(form.connection, form.scope)
        : { error: TRUSTED_SOURCE_PICK_ACCOUNT };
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

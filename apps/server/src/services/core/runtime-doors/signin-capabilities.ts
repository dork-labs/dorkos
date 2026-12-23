/**
 * The person's Claude sign-in list (DOR-3245) as capabilities the mount serves, on the paths the
 * app always used under `/api/runtimes/claude-code/signins` (ADR 261123-170830, DOR-4978):
 *
 * | Capability                               | Path                                 |
 * | ---------------------------------------- | ------------------------------------ |
 * | `runtimes.claude_signins`                | `GET /signins`                       |
 * | `runtimes.add_never_use_organization`    | `POST /signins/organizations`        |
 * | `runtimes.remove_never_use_organization` | `DELETE /signins/organizations/{id}` |
 * | `runtimes.add_never_use_folder`          | `POST /signins/folders`              |
 * | `runtimes.remove_never_use_folder`       | `DELETE /signins/folders/{id}`       |
 * | `runtimes.confirm_signin`                | `PUT /signins/{id}/confirmation`     |
 *
 * **Only the install's owner** (`http.callerBar: 'account-owner'`): the bar the hand routes ran
 * (`refuseUnlessAccountOwner`), in their one sentence, before the input is read, on the REST path
 * and on `/invoke` alike. No agent, no API key, and with login on the owner's own browser
 * session. Below the mount a call has no pass and is refused. No MCP tool: these are a person's
 * own settings, never a limit on an agent's own work. No call takes a path or an identity from
 * the caller: both are read on the server.
 *
 * The sign-in policy and the account registry live on the computer side and are wired in by the
 * composition layer ({@link setSigninPort}), so this front-door module imports no runtime code.
 * Every answer carries `Cache-Control: no-store` (`http.noStore`).
 *
 * @module services/core/runtime-doors/signin-capabilities
 */
import { z } from 'zod';
import type { HttpSurface } from '@dorkos/shared/capabilities';

import {
  CapabilityToolError,
  defineCapability,
  type CapabilityDefinition,
} from '../capabilities/capability-definition.js';
import type { CapabilityHttpError } from '../capabilities/declarations/refusal-sentences.js';

/** Where a folder's sign-in stands, as every picker and the app read it. */
const SigninIdentitySchema = z.object({
  state: z.enum([
    'unreadable',
    'unconfirmed',
    'changed',
    'blocked',
    'confirmed',
    'grandfathered',
    'never-use',
  ]),
  email: z.string().optional().describe('The masked email of the sign-in.'),
  previousEmail: z.string().optional().describe('For `changed`: the masked email it had.'),
  orgChanged: z.boolean().optional().describe('For `changed`: whether the organization changed.'),
});

/** A folder's sign-in state, with masked emails only. */
export type SigninIdentity = z.infer<typeof SigninIdentitySchema>;

/** A folder a person told DorkOS never to touch. */
const NeverUseFolderSchema = z.object({
  accountId: z.string(),
  path: z.string(),
  label: z.string(),
});

/** An organization a person told DorkOS never to use. */
const NeverUseOrganizationSchema = z.object({ id: z.uuid(), label: z.string() });

/** One registered Claude account with its sign-in, as the list shows it. */
const SigninAccountSchema = z.object({
  accountId: z.string(),
  path: z.string(),
  name: z.string(),
  identity: SigninIdentitySchema,
  login: z
    .string()
    .optional()
    .describe(
      'An opaque key for the Claude login the folder holds, the same for two folders on one ' +
        'login and plan. It names no account, organization or email, and changes when the ' +
        'server restarts. Absent when the sign-in cannot be read.'
    ),
});

/** The person's whole sign-in list. */
const SigninListSchema = z.object({
  deniedOrganizations: z.array(NeverUseOrganizationSchema),
  folders: z.array(NeverUseFolderSchema),
  accounts: z.array(SigninAccountSchema),
});

/** The sign-in list as the computer side reads it. */
export type SigninList = z.infer<typeof SigninListSchema>;

/** What confirming one account's sign-in came to. */
export type SigninConfirmOutcome =
  | { readonly outcome: 'confirmed'; readonly identity: SigninIdentity }
  | { readonly outcome: 'not-registered' | 'keep-out-failed' | 'refused' };

/**
 * What the sign-in capabilities ask the computer that holds the sign-in policy. Every method
 * reads the policy and the registry on the server; none takes a path from the caller.
 */
export interface SigninPort {
  /** Whether the sign-in policy has loaded; until it has, every call says to try again. */
  ready(): boolean;
  /** Every registered account with its sign-in, and the two Never use lists. */
  list(): SigninList;
  /**
   * Never use one organization.
   *
   * @param orgId - The organization's id.
   * @param label - What the person calls it.
   */
  addOrganization(orgId: string, label: string): void;
  /**
   * Use one organization again.
   *
   * @param orgId - The organization's id.
   */
  removeOrganization(orgId: string): void;
  /**
   * Never use one registered account's folder.
   *
   * @param accountId - The account's registry id.
   * @returns `not-registered` when no registered account has that id.
   */
  addFolder(accountId: string): 'added' | 'not-registered';
  /**
   * Use one account's folder again.
   *
   * @param accountId - The account's registry id.
   */
  removeFolder(accountId: string): void;
  /**
   * Confirm a new sign-in, or keep a changed one: both bind what the server reads now.
   *
   * @param accountId - The account's registry id.
   */
  confirm(accountId: string): SigninConfirmOutcome;
}

/** Set by the running server; absent, every call says sign-in checks are not ready. */
let port: SigninPort | undefined;

/**
 * Teach the sign-in capabilities where the sign-in policy lives.
 *
 * @param next - The port; `undefined` leaves every call answering that it is not ready.
 */
export function setSigninPort(next: SigninPort | undefined): void {
  port = next;
}

/** The hand routes' sentences, kept. */
const SAYS = {
  notReady: 'Sign-in checks are not ready. Try again.',
  notRegistered: 'That account is not registered.',
  cantBeUsed: 'This sign-in can’t be used. Sign in again.',
  saveFailed: 'Couldn’t save. Try again.',
} as const;

/** The port, or the refusal while the policy has not loaded. */
function ready(): SigninPort {
  if (!port?.ready()) {
    throw new CapabilityToolError({ code: 'SIGNINS_NOT_READY', error: SAYS.notReady });
  }
  return port;
}

/** The owner bar and its one sentence, as the hand routes worded it, and no caching. */
const SIGNIN_BAR = {
  audience: 'person',
  callerBar: 'account-owner',
  accountOwnerCopy: {
    personOnly: 'Only you can change Claude sign-ins, in the app.',
    ownerOnly: 'Only you can change Claude sign-ins, in the app.',
  },
  noStore: true,
} as const satisfies Partial<HttpSurface>;

/** Why these are the person's own, for the catalog. */
const AREA_NOTE = 'a person’s own Claude sign-ins; agents never change them';

/** The `503` every sign-in call documents. */
const NOT_READY_ERROR: Record<503, CapabilityHttpError> = {
  503: {
    description: 'Sign-in checks have not loaded yet (`temporarily_unavailable`).',
    says: { SIGNINS_NOT_READY: { code: 'temporarily_unavailable', detail: SAYS.notReady } },
  },
};

/** The `404` for an account id no registered account has. */
const NOT_REGISTERED_ERROR: Record<404, CapabilityHttpError> = {
  404: {
    description: 'No registered account has that id (`not_found`).',
    says: { SIGNIN_ACCOUNT_NOT_REGISTERED: { code: 'not_found', detail: SAYS.notRegistered } },
  },
};

/** What a write answers with once saved. */
const SavedSchema = z.object({ ok: z.literal(true) });

/** `runtimes.claude_signins`: every registered Claude account's sign-in, and the Never use lists. */
const claudeSigninsCapability = defineCapability({
  id: 'runtimes.claude_signins',
  title: 'Read Claude sign-ins',
  description:
    'Every registered Claude account with the sign-in its folder holds (masked email only), ' +
    'and the organizations and folders DorkOS must never use. A folder on the Never use list ' +
    'is never read. Only the owner of this DorkOS, in the DorkOS app.',
  tier: 'observe',
  area: null,
  areaNote: AREA_NOTE,
  input: z.object({}),
  output: SigninListSchema,
  surfaces: { http: { method: 'get', path: '/api/runtimes/claude-code/signins', ...SIGNIN_BAR } },
  httpErrors: NOT_READY_ERROR,
  invoke: async () => ready().list(),
});

/** `runtimes.add_never_use_organization`: never use one Claude organization. */
const addNeverUseOrganizationCapability = defineCapability({
  id: 'runtimes.add_never_use_organization',
  title: 'Never use a Claude organization',
  description:
    'Adds an organization to the Never use list: a sign-in in it can never be accepted, and ' +
    'no account signed in to it is picked. Only the owner of this DorkOS, in the DorkOS app.',
  tier: 'act',
  area: null,
  areaNote: AREA_NOTE,
  input: z
    .object({
      orgId: z.uuid().describe('The organization’s id.'),
      label: z.string().trim().min(1).max(80).describe('What you call it.'),
    })
    .strict(),
  output: SavedSchema,
  surfaces: {
    http: {
      method: 'post',
      path: '/api/runtimes/claude-code/signins/organizations',
      ...SIGNIN_BAR,
      inputRefusal: { detail: 'Enter an organization ID and a label.', issues: true },
    },
  },
  httpErrors: NOT_READY_ERROR,
  invoke: async (_deps, { orgId, label }) => {
    ready().addOrganization(orgId, label);
    return { ok: true as const };
  },
});

/** `runtimes.remove_never_use_organization`: use one Claude organization again. */
const removeNeverUseOrganizationCapability = defineCapability({
  id: 'runtimes.remove_never_use_organization',
  title: 'Use a Claude organization again',
  description:
    'Takes an organization off the Never use list. Only the owner of this DorkOS, in the ' +
    'DorkOS app.',
  tier: 'act',
  area: null,
  areaNote: AREA_NOTE,
  input: z.object({ id: z.uuid().describe('The organization’s id.') }).strict(),
  output: SavedSchema,
  surfaces: {
    http: {
      method: 'delete',
      path: '/api/runtimes/claude-code/signins/organizations/{id}',
      // The hand route read no query: only the path names the organization.
      query: [],
      ...SIGNIN_BAR,
      inputRefusal: { detail: 'Choose an organization from this list.' },
    },
  },
  httpErrors: NOT_READY_ERROR,
  invoke: async (_deps, { id }) => {
    ready().removeOrganization(id);
    return { ok: true as const };
  },
});

/** `runtimes.add_never_use_folder`: never use one registered account's folder. */
const addNeverUseFolderCapability = defineCapability({
  id: 'runtimes.add_never_use_folder',
  title: 'Never use a Claude account folder',
  description:
    'Adds a registered account’s folder to the Never use list, by its registry id: every ' +
    'account read and launch there stops. The folder is resolved on the server. Only the ' +
    'owner of this DorkOS, in the DorkOS app.',
  tier: 'act',
  area: null,
  areaNote: AREA_NOTE,
  input: z.object({ accountId: z.string().min(1).describe('The account’s registry id.') }).strict(),
  output: SavedSchema,
  surfaces: {
    http: {
      method: 'post',
      path: '/api/runtimes/claude-code/signins/folders',
      ...SIGNIN_BAR,
      inputRefusal: { detail: 'Choose an account from this computer.', issues: true },
    },
  },
  httpErrors: { ...NOT_READY_ERROR, ...NOT_REGISTERED_ERROR },
  invoke: async (_deps, { accountId }) => {
    if (ready().addFolder(accountId) === 'not-registered') {
      throw new CapabilityToolError({
        code: 'SIGNIN_ACCOUNT_NOT_REGISTERED',
        error: SAYS.notRegistered,
      });
    }
    return { ok: true as const };
  },
});

/** `runtimes.remove_never_use_folder`: use one account's folder again. */
const removeNeverUseFolderCapability = defineCapability({
  id: 'runtimes.remove_never_use_folder',
  title: 'Use a Claude account folder again',
  description:
    'Takes an account’s folder off the Never use list, by its registry id. Only the owner of ' +
    'this DorkOS, in the DorkOS app.',
  tier: 'act',
  area: null,
  areaNote: AREA_NOTE,
  input: z.object({ id: z.string().describe('The account’s registry id.') }).strict(),
  output: SavedSchema,
  surfaces: {
    http: {
      method: 'delete',
      path: '/api/runtimes/claude-code/signins/folders/{id}',
      query: [],
      ...SIGNIN_BAR,
      inputRefusal: { detail: 'Choose a folder from this list.', issues: true },
    },
  },
  httpErrors: NOT_READY_ERROR,
  invoke: async (_deps, { id }) => {
    ready().removeFolder(id);
    return { ok: true as const };
  },
});

/** `runtimes.confirm_signin`: confirm a new sign-in, or keep a changed one. */
const confirmSigninCapability = defineCapability({
  id: 'runtimes.confirm_signin',
  title: 'Confirm a Claude sign-in',
  description:
    'Confirms the sign-in a registered account’s folder holds now, or keeps a changed one. A ' +
    'folder confirmed for the first time starts kept out of automatic moves. A sign-in in an ' +
    'organization on the Never use list can never be confirmed (`409`). Answers with the ' +
    'sign-in as it stands. Only the owner of this DorkOS, in the DorkOS app.',
  tier: 'act',
  area: null,
  areaNote: AREA_NOTE,
  input: z.object({ id: z.string().describe('The account’s registry id.') }).strict(),
  output: z.object({ ok: z.literal(true), identity: SigninIdentitySchema }),
  surfaces: {
    http: {
      method: 'put',
      path: '/api/runtimes/claude-code/signins/{id}/confirmation',
      ...SIGNIN_BAR,
      inputRefusal: { detail: 'Choose a sign-in from this list.', issues: true },
    },
  },
  httpErrors: {
    ...NOT_READY_ERROR,
    ...NOT_REGISTERED_ERROR,
    409: {
      description: 'This sign-in can’t be used: its organization is on the Never use list.',
      says: { SIGNIN_REFUSED: { code: 'conflict', detail: SAYS.cantBeUsed } },
    },
    500: {
      description: 'A new account could not be kept out of automatic moves; nothing changed.',
      says: { SIGNIN_SAVE_FAILED: { code: 'internal_error', detail: SAYS.saveFailed } },
    },
  },
  invoke: async (_deps, { id }) => {
    const done = ready().confirm(id);
    if (done.outcome === 'confirmed') return { ok: true as const, identity: done.identity };
    if (done.outcome === 'not-registered') {
      throw new CapabilityToolError({
        code: 'SIGNIN_ACCOUNT_NOT_REGISTERED',
        error: SAYS.notRegistered,
      });
    }
    if (done.outcome === 'keep-out-failed') {
      throw new CapabilityToolError({ code: 'SIGNIN_SAVE_FAILED', error: SAYS.saveFailed });
    }
    throw new CapabilityToolError({ code: 'SIGNIN_REFUSED', error: SAYS.cantBeUsed });
  },
});

/** The person's Claude sign-in list; on every server, in the runtime reads' domain. */
export const signinCapabilities: readonly CapabilityDefinition[] = [
  claudeSigninsCapability,
  addNeverUseOrganizationCapability,
  removeNeverUseOrganizationCapability,
  addNeverUseFolderCapability,
  removeNeverUseFolderCapability,
  confirmSigninCapability,
];

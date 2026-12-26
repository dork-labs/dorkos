/**
 * The runtime setup writes a person makes, as capabilities the mount serves on the paths the app
 * always used (ADR 261123-170830, DOR-4978):
 *
 * | Capability                     | Path                                                          |
 * | ------------------------------ | ------------------------------------------------------------- |
 * | `runtimes.start_login`         | `POST /api/runtimes/{type}/login`                             |
 * | `runtimes.set_doe_inference`   | `PUT /api/runtimes/doe/inference`                             |
 * | `runtimes.check_account_usage` | `POST /api/runtimes/claude-code/accounts/{id}/usage-checks`   |
 * | `runtimes.dismiss_found_folder` | `POST /api/runtimes/claude-code/accounts/found/dismiss`      |
 *
 * Each keeps its hand route's own check, before the input is read, on the REST path and on
 * `/invoke`: starting a sign-in and the model setup are the `front-door` bar's subjects
 * (`lib/http/front-door-bar.ts`), and the two account writes are the `decision-authority` bar's
 * (`lib/http/decision-subject-bar.ts`). No agent passes any of them, and none has an MCP tool:
 * agents check an account with `accounts_probe`. No call takes an account's folder from the caller
 * but `path`, which must be one the found list offers now.
 *
 * @module services/core/runtime-doors/runtime-setup/runtime-setup-writes
 */
import { z } from 'zod';
import { AccountUsageSchema, DismissFoundFolderRequestSchema } from '@dorkos/shared/account-usage';
import { LOGIN_RUNTIME_TYPES } from '@dorkos/shared/agent-runtime';
import { DoeInferenceConfigSchema } from '@dorkos/shared/config-schema';

import {
  defineCapability,
  ownRefusals,
  type CapabilityDefinition,
} from '../../capabilities/capability-definition.js';
import { orUnexpectedFault, UNEXPECTED_FAULT_ERRORS } from '../chat-doors/unexpected-chat-fault.js';
import { SigninIdentitySchema } from '../signin-capabilities.js';
import { runtimeSetup } from './runtime-setup-port.js';

/** Why these sit in no permission area, for the catalog. */
const AREA_NOTE = 'a person’s own runtime settings; agents are refused';

const loginRefusals = ownRefusals({
  LOGIN_NOT_SUPPORTED: {
    status: 400,
    code: 'invalid_request',
    detail: 'This app does not support sign-in.',
    when: 'the runtime has no sign-in DorkOS can start',
  },
  LOGIN_ACCOUNT_UNUSABLE: {
    status: 400,
    code: 'invalid_request',
    detail: 'This account cannot be used. Choose another in Runtimes.',
    when: 'no registered account matches, or it is on the Never use list',
  },
  LOGIN_NO_ACCOUNTS: {
    status: 400,
    code: 'invalid_request',
    detail: 'This app does not use account folders.',
    when: 'an account was named for a runtime that has none',
  },
});

/** `runtimes.start_login`: run a vendor's own sign-in on this computer. */
const startLoginCapability = defineCapability({
  id: 'runtimes.start_login',
  title: 'Start a vendor sign-in',
  description:
    'The owner at this computer only: the vendor sign-in opens a browser here. Claude takes a ' +
    'registered accountId or a sessionId bound to a registered account; paths and unknown ' +
    'accounts are refused, and the default is never substituted. A Claude sign-in completed here ' +
    'is confirmed in the same step and returned as a masked identity. Codex accepts no accountId.',
  tier: 'act',
  area: null,
  areaNote: AREA_NOTE,
  input: z
    .object({
      runtime: z.string().describe('The runtime: `claude-code` or `codex`.'),
      accountId: z.string().min(1).optional().describe('A registered Claude account’s id.'),
      sessionId: z.string().min(1).optional().describe('Sign in to the account this chat is on.'),
    })
    .strict(),
  output: z.object({
    ok: z.boolean(),
    error: z.string().optional(),
    identity: SigninIdentitySchema.optional(),
  }),
  surfaces: {
    http: {
      method: 'post',
      path: '/api/runtimes/{type}/login',
      audience: 'person',
      callerBar: 'front-door',
      frontDoorSubject: "a runtime's sign-in",
      // Named apart from the path's segment, so a `type` in the body is refused, as by hand.
      params: { type: 'runtime' },
      inputRefusal: { detail: 'Choose an account from Runtimes.', issues: true },
    },
  },
  httpErrors: { ...loginRefusals.httpErrors, ...UNEXPECTED_FAULT_ERRORS },
  invoke: (_deps, { runtime: asked, ...pin }) =>
    orUnexpectedFault('runtimes.start_login', async () => {
      const runtime = LOGIN_RUNTIME_TYPES.find((each) => each === asked);
      if (!runtime) throw loginRefusals.refuse('LOGIN_NOT_SUPPORTED');
      const outcome = await runtimeSetup().startLogin(runtime, pin);
      if (outcome.kind === 'account-unusable') throw loginRefusals.refuse('LOGIN_ACCOUNT_UNUSABLE');
      if (outcome.kind === 'no-accounts') throw loginRefusals.refuse('LOGIN_NO_ACCOUNTS');
      return outcome.result;
    }),
});

/** A field the server keeps itself: a string that never passes, so the API document can name it. */
const serverOwned = () =>
  z
    .string()
    .refine(() => false, { message: 'The server keeps the saved key’s reference itself.' })
    .optional()
    .describe('Refused: the server keeps the saved key’s reference itself.');

/** The setup as a person may send it: the saved schema's checks, and never a key reference. */
const InferenceMetadataInputSchema = DoeInferenceConfigSchema.safeExtend({
  credentialRef: serverOwned(),
  credentialEndpoint: serverOwned(),
});

/** `runtimes.set_doe_inference`: change the DorkOS model's settings. */
const setDoeInferenceCapability = defineCapability({
  id: 'runtimes.set_doe_inference',
  title: 'Change the DorkOS model’s settings',
  description:
    'Saves the model settings without a key. A saved key stays when the source is still an API ' +
    'key at the same endpoint; a key reference sent here is refused. Only the owner, at this ' +
    'computer.',
  tier: 'act',
  area: null,
  areaNote: AREA_NOTE,
  input: InferenceMetadataInputSchema,
  output: z.object({ ok: z.literal(true) }),
  surfaces: {
    http: {
      method: 'put',
      path: '/api/runtimes/doe/inference',
      audience: 'person',
      callerBar: 'front-door',
      frontDoorSubject: 'model settings',
      inputRefusal: { detail: 'Check the model, endpoint, and token limits.', issues: true },
    },
  },
  httpErrors: UNEXPECTED_FAULT_ERRORS,
  invoke: (_deps, next) =>
    orUnexpectedFault('runtimes.set_doe_inference', async () => {
      runtimeSetup().saveInference(next);
      return { ok: true as const };
    }),
});

const usageRefusals = ownRefusals({
  USAGE_CHECK_NO_ACCOUNT: {
    status: 404,
    code: 'not_found',
    detail: 'No Claude Code account is called "{id}".',
    when: 'no Claude Code account has that id',
  },
  USAGE_CHECK_NOT_READY: {
    status: 503,
    code: 'temporarily_unavailable',
    detail: 'Account usage is not available yet.',
    when: 'the usage store is not running yet',
  },
});

/** `runtimes.check_account_usage`: read an idle Claude account's usage without a turn. */
const checkAccountUsageCapability = defineCapability({
  id: 'runtimes.check_account_usage',
  title: 'Check a Claude account’s usage without running a turn',
  description:
    'Starts Claude Code in the account’s own folder on a prompt that never sends a message, asks ' +
    'it for the account usage, and closes it: no turn runs, nothing is billed, and no transcript ' +
    'is kept. On demand only, one probe per account at a time and at most one a minute. `probe` ' +
    'says how it went: `ok` recorded new readings; `unavailable` (the account has no plan ' +
    'limits), `failed` (with a `reason`) and `throttled` recorded nothing. Only a person.',
  tier: 'act',
  area: null,
  areaNote: AREA_NOTE,
  input: z.object({
    id: z.string().describe('A registry id, or `default` for this computer’s own sign-in.'),
  }),
  output: z.object({
    account: AccountUsageSchema,
    probe: z.enum(['ok', 'unavailable', 'failed', 'throttled']),
    reason: z.string().optional(),
  }),
  surfaces: {
    http: {
      method: 'post',
      path: '/api/runtimes/claude-code/accounts/{id}/usage-checks',
      audience: 'person',
      callerBar: 'decision-authority',
      decisionSubject: "an account's usage check",
    },
  },
  httpErrors: { ...usageRefusals.httpErrors, ...UNEXPECTED_FAULT_ERRORS },
  invoke: (_deps, { id }) =>
    orUnexpectedFault('runtimes.check_account_usage', async () => {
      const outcome = await runtimeSetup().checkAccountUsage(id);
      if (outcome.kind === 'unknown-account') throw usageRefusals.refuse('USAGE_CHECK_NO_ACCOUNT');
      if (outcome.kind === 'not-ready') throw usageRefusals.refuse('USAGE_CHECK_NOT_READY');
      return outcome.check;
    }),
});

const dismissRefusals = ownRefusals({
  FOUND_FOLDER_NOT_OFFERED: {
    status: 400,
    code: 'invalid_request',
    detail: 'That folder is not one of the account folders found on this computer.',
    when: 'the found list does not offer that folder',
  },
  FOUND_FOLDER_NOT_HIDDEN: {
    status: 500,
    code: 'internal_error',
    detail: 'Could not hide that folder. Try again.',
    when: 'the folder could not be hidden',
  },
});

/** `runtimes.dismiss_found_folder`: stop offering one found Claude account folder. */
const dismissFoundFolderCapability = defineCapability({
  id: 'runtimes.dismiss_found_folder',
  title: 'Stop offering one found Claude account folder',
  description:
    'Adds the folder, in comparable form, to `runtimes.claudeCode.dismissedFolders` in one ' +
    'read-modify-write, so it stays hidden across restarts. A folder that is already registered ' +
    'or dismissed answers 204 as well. Only a person.',
  tier: 'act',
  area: null,
  areaNote: AREA_NOTE,
  input: DismissFoundFolderRequestSchema,
  // Nothing: the route answers 204 with no body.
  output: z.unknown(),
  surfaces: {
    http: {
      method: 'post',
      path: '/api/runtimes/claude-code/accounts/found/dismiss',
      success: 204,
      audience: 'person',
      callerBar: 'decision-authority',
      decisionSubject: 'which account folders are hidden',
      inputRefusal: { detail: 'Send the folder to hide as `path`.', issues: true },
    },
  },
  httpErrors: dismissRefusals.httpErrors,
  invoke: async (deps, { path }) => {
    const setup = runtimeSetup();
    let outcome: ReturnType<typeof setup.hideFoundFolder>;
    try {
      outcome = setup.hideFoundFolder(path);
    } catch (err) {
      // Logged as the hand route logged it; the answer is the fixed sentence.
      deps.logger.error('[Runtimes] Could not hide a Claude account folder', { err: String(err) });
      throw dismissRefusals.refuse('FOUND_FOLDER_NOT_HIDDEN');
    }
    if (outcome === 'not-found') throw dismissRefusals.refuse('FOUND_FOLDER_NOT_OFFERED');
    return undefined;
  },
});

/** The runtime setup writes; on every server, in the runtime reads' domain. */
export const runtimeSetupWriteCapabilities: readonly CapabilityDefinition[] = [
  startLoginCapability,
  setDoeInferenceCapability,
  checkAccountUsageCapability,
  dismissFoundFolderCapability,
];

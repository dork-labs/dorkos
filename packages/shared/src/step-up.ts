/**
 * "Confirm it's you": the step-up a person passes before one sensitive action
 * runs (DOR-3234). Unlike the once-per-browser confirmation in
 * `./person-session.ts`, this is per action: each proof covers exactly one
 * held action, once, for two minutes.
 *
 * The flow, end to end:
 *
 * 1. The app asks for a guarded action. The server does not run it: it holds
 *    it, and answers `428` with {@link STEP_UP_REQUIRED_CODE} and the held
 *    action's id ({@link StepUpRequiredBody}).
 * 2. The app reads the held action ({@link HeldStepUpView}): the sentence the
 *    server wrote about what will actually run, and how it may be confirmed.
 *    The app never sends the action itself, or its hash, again.
 * 3. The person confirms with their password ({@link StepUpPasswordBody}).
 *    Only once it passes does the server run the action it held, and it
 *    answers with that action's own result ({@link StepUpConfirmedBody}).
 *    A failed, cancelled or expired step-up writes nothing.
 *
 * The statement ({@link LocalStepUpStatementV1}) is what a held action is
 * bound to, and what a passkey will sign later. It never leaves this
 * computer, so it lives here, not in `@dork-labs/cloud-api`; its `t` and
 * `purpose` keep it apart from the relay's approval statement, and each
 * verifier refuses the other's.
 *
 * @module shared/step-up
 */
import { z } from 'zod';
import type { ProblemCode } from './problem.js';
import { extendZodWithOpenApiOnce } from './zod-openapi.js';

extendZodWithOpenApiOnce();

/** The base path of the step-up routes. */
export const STEP_UP_PATH = '/api/step-up';

/**
 * The header a step-up request carries its page's stamp in (DOR-5026): the
 * server writes one into each app page it sends, and checks it on confirm.
 */
export const PAGE_STAMP_HEADER = 'x-dorkos-page-stamp';

/** The `<meta name>` the app page carries its stamp under. */
export const PAGE_STAMP_META = 'dorkos-page-stamp';

/** The code a guarded action answers with while it waits for a step-up. */
export const STEP_UP_REQUIRED_CODE = 'step_up_required';

/** The statement type of a local step-up, distinct from the relay's approval statement. */
export const LOCAL_STEP_UP_STATEMENT_TYPE = 'dorkos.local.step-up.v1';

/** How long a held action waits for its step-up. */
export const STEP_UP_TTL_MS = 120_000;

/** The wrong passwords one held action takes before it is dropped. */
export const STEP_UP_MAX_PASSWORD_TRIES = 5;

/**
 * The actions a step-up guards (DOR-3212 threat model, plus DOR-3271's
 * Confirm). A new one is added here first, so every statement names a kind
 * the server knows.
 */
export const STEP_UP_ACTION_KINDS = [
  /** Make a lasting API key. */
  'api-key.create',
  /** Change a lasting API key. */
  'api-key.update',
  /** Start managed Remote Access. */
  'remote-access.enrolment',
  /** Enable or change Remote Access. */
  'remote-access.mode',
  /** Open the own tunnel. */
  'tunnel.start',
  /** Open network access. */
  'lan-access.enable',
  /** Reveal the local MCP credential. */
  'mcp-token.reveal',
  /** Replace the local MCP credential. */
  'mcp-token.rotate',
  /** Change lasting access or spending settings. */
  'config.front-door',
  /** Raise what agents may do (DOR-4355). */
  'permissions.raise',
  /** Raise or remove a space's monthly limit for teammates' turns (DOR-4355). */
  'community.teammate-spend',
  /** Link chat from the web. */
  'session-relay.link',
  /** Raise web chat access. */
  'session-relay.level',
  /** Resume web chat access. */
  'session-relay.resume',
  /** Begin adding an approval passkey. */
  'relay-passkey.enrol',
  /** Trust an installed extension source. */
  'extensions.trust-source',
  /** Turn on an extension (DOR-4355). */
  'extensions.enable',
  /** Give an agent a standing page-event route (DOR-4355). */
  'canvas.route-approve',
  /** Widen what agents may do with a connected app (DOR-4355). */
  'connection.grant',
  /** Save a key or secret a connected app uses (DOR-4355). */
  'connection.credential',
  /** Install, update or link code that runs in DorkOS (DOR-4355). */
  'marketplace.install',
  /** Add a place packages are installed from (DOR-4355). */
  'marketplace.source',
  /** Apply a Shape, which turns on its extensions and schedules (DOR-4355). */
  'shapes.apply',
  /** Run a workspace’s setup or removal commands (DOR-4355). */
  'workspace.setup',
  /** Let a schedule run with more permission (DOR-4355). */
  'tasks.arm',
  /** Widen which Claude accounts may run where (DOR-4355). */
  'accounts.eligibility',
  /** Connect a space account (DOR-4355). */
  'community.connect',
  /** Widen who in a space can wake your agents (DOR-4355). */
  'community.wake',
  /** Give an extension a secret (DOR-4355). */
  'extensions.secret',
  /** Raise what a chat connection may do, or point it elsewhere (DOR-4355). */
  'relay.binding',
  /** Let someone approve or message your agents on a chat app (DOR-4355). */
  'relay.allowlist',
  /** Remove a chat connection and forget its chats (DOR-4978). */
  'relay.connection-remove',
  /** Link this computer to an account. */
  'cloud.link',
  /** Open an account billing action. */
  'cloud.billing',
  /** Request account deletion. */
  'cloud.delete',
  /** Export account data. */
  'cloud.export',
  /** Assign an account seat. */
  'cloud.seats',
  /** Enable credits for a runtime. */
  'cloud.credits',
  /** Change account-hosted spaces. */
  'cloud.space',
  /** Sign out another device. */
  'devices.sign-out-one',
  /** Sign out every other device. */
  'devices.sign-out-others',
  /** Sign out every device through the auth API. */
  'devices.sign-out-all',
  /** Add or remove a second way to prove a sign-in from another device (DOR-3647). */
  'owner-factor.change',
  /** Allow an MCP server for every agent (DOR-3213). */
  'mcp-server.allow-global',
  /** Add a place usage data goes, or send to one more widely (DOR-5000). */
  'telemetry-destination.change',
  /** Link usage data to the person's account on the next link (DOR-5723). */
  'telemetry-account-link.change',
  /** Turn on the person's own browser for agents (DOR-3214). */
  'own-browser.enable',
  /** Add a site an agent may use in the person's own browser (DOR-3214). */
  'own-browser.add-site',
  /** Show a pairing code (DOR-3216). */
  'pairing-code.show',
  /** Bind a browser profile (DOR-3216). */
  'browser-profile.bind',
  /** Confirm a paused connection's setting (DOR-3271). */
  'connection.confirm-setting',
  /**
   * Add, save or test a connection with an `env:`/`keychain:` setting a
   * person gives it (DOR-3234): each approves or resolves that setting.
   */
  'connection.use-setting',
  /** Answer one remote approval, bound to the whole request. */
  'approval.grant',
  'approval.grant-always',
  /** Approve a mini app, or widen what it may reach (rooms, agents, an "Allow all" set). */
  'extension.grant',
  /** Change a mini app's project settings. */
  'extension.settings-change',
  /** Set a monthly spend limit, or raise it (DOR-4204 PR 2). */
  'spending.raise',
  /** Set a price per run for an app, or lower it (DOR-4204 PR 2). */
  'spending.price',
] as const;

/** One kind of guarded action. */
export const StepUpActionKindSchema = z.enum(STEP_UP_ACTION_KINDS);

/** One kind of guarded action. */
export type StepUpActionKind = z.infer<typeof StepUpActionKindSchema>;

/** The ways a step-up can be passed. Passkeys follow (DOR-3234 PR 3). */
export const StepUpMethodSchema = z.enum(['password']);

/** One way a step-up can be passed. */
export type StepUpMethod = z.infer<typeof StepUpMethodSchema>;

/**
 * What a held action is bound to: the action, the hash of exactly what will
 * run, and a nonce, for two minutes. Built and kept by the server only.
 */
export const LocalStepUpStatementV1Schema = z
  .object({
    t: z.literal(LOCAL_STEP_UP_STATEMENT_TYPE),
    purpose: z.literal('step-up'),
    /** The held action's id. */
    heldActionId: z.string().min(1).max(64),
    kind: StepUpActionKindSchema,
    /** What the action acts on, in the server's words (a server name, a site). */
    target: z.string().min(1).max(512),
    /** SHA-256 hex of the canonical action: kind, target and input. */
    inputSha256: z.string().regex(/^[0-9a-f]{64}$/),
    /** 32 random bytes, base64url. */
    nonce: z.string().min(43).max(64),
    issuedAt: z.string().datetime(),
    expiresAt: z.string().datetime(),
  })
  .strict();

/** What a held action is bound to. */
export type LocalStepUpStatementV1 = z.infer<typeof LocalStepUpStatementV1Schema>;

/**
 * A held action's request code: a read-aloud fingerprint of its binding hash,
 * three groups of four (`requestCodeForHash` on the server). Display only.
 */
export const StepUpRequestCodeSchema = z
  .string()
  .regex(/^[23456789ABCDEFGHJKMNPQRSTVWXYZ]{4}(?:-[23456789ABCDEFGHJKMNPQRSTVWXYZ]{4}){2}$/);

/** What a guarded action answers while it waits for a step-up. */
export const StepUpRequiredBodySchema = z
  .object({
    error: z.string(),
    code: z.literal(STEP_UP_REQUIRED_CODE),
    /** The held action to read and confirm. */
    heldActionId: z.string().min(1),
    expiresAt: z.string().datetime(),
    /**
     * The same 12 characters the sheet shows, so a page outside the app can say
     * which held action to confirm. This server always sends one.
     */
    requestCode: StepUpRequestCodeSchema.optional(),
  })
  // One named component, so every held write's 428 points at the same shape.
  .openapi('StepUpRequired');

/** What a guarded action answers while it waits for a step-up. */
export type StepUpRequiredBody = z.infer<typeof StepUpRequiredBodySchema>;

/** Why a held action cannot be confirmed by password from here, if it cannot. */
export const StepUpPasswordUnavailableSchema = z.enum([
  /** Plain HTTP from another device: the password would cross the network in the clear. */
  'insecure-connection',
  /** No owner account, or the owner has no password. */
  'no-password',
  /**
   * A loaded extension an agent can rewrite, or whose files changed since a
   * person approved them, runs in the app's page: it could draw a look-alike
   * sheet. Named in {@link HeldStepUpView.blockedBy}.
   */
  'extension-risk',
  /**
   * A risky mini app cleared after this sign-in began, so a page it opened may
   * still run that code: sign in again (Security's M1 on #3401, DOR-5086).
   */
  'stale-sign-in',
  /**
   * This page can't show it loaded after a risky mini app cleared: no page
   * stamp, an old one, or one for another sign-in. A reload brings a fresh
   * one (DOR-5026, DOR-5086).
   */
  'stale-page',
]);

/** Why a held action cannot be confirmed by password from here. */
export type StepUpPasswordUnavailable = z.infer<typeof StepUpPasswordUnavailableSchema>;

/** The two ways a confirm can come from before a risky mini app cleared. */
export type StepUpStaleConfirm = Extract<StepUpPasswordUnavailable, 'stale-sign-in' | 'stale-page'>;

/** One loaded extension that keeps step-up off, and why. */
export const StepUpExtensionRiskSchema = z.object({
  /** The extension's id, for Settings → Extensions. */
  id: z.string().min(1),
  /** What the person calls it. */
  name: z.string().min(1),
  /** `agent-folder`: an agent can rewrite it. `changed`: its files changed since a person approved them. */
  reason: z.enum(['agent-folder', 'changed']),
  /** For `agent-folder`: the agent whose folder it is in. */
  agentName: z.string().min(1).optional(),
});

/** One loaded extension that keeps step-up off. */
export type StepUpExtensionRisk = z.infer<typeof StepUpExtensionRiskSchema>;

/** A held action, as the sheet shows it. Every sentence is the server's. */
export const HeldStepUpViewSchema = z.object({
  heldActionId: z.string().min(1),
  /** Display only; the server always checks the full binding hash. Optional for older servers. */
  requestCode: StepUpRequestCodeSchema.optional(),
  kind: StepUpActionKindSchema,
  /** This sheet is being answered away from the desk, from the server's request facts. */
  answeringRemotely: z.boolean().optional(),
  /** What will actually run, e.g. "Add github (`@modelcontextprotocol/server-github`) for all your agents." */
  reason: z.string().min(1),
  /** Quiet extra lines, e.g. "Not pinned to a version. What runs can change later." */
  notes: z.array(z.string().min(1)),
  /** The notes to look at twice, which show in warning ink. Each one is in `notes` too, in its place. */
  warnings: z.array(z.string().min(1)).optional(),
  /** The confirm button's words, when the action's kind alone doesn't say what it does. */
  confirmLabel: z.string().min(1).max(60).optional(),
  expiresAt: z.string().datetime(),
  /** The ways this caller may confirm it, in the order to offer them. Empty when none. */
  methods: z.array(StepUpMethodSchema),
  /** Why the password is not offered, when it is not. */
  passwordUnavailable: StepUpPasswordUnavailableSchema.optional(),
  /** For `extension-risk`: the extensions to fix first, in Settings → Extensions. */
  blockedBy: z.array(StepUpExtensionRiskSchema).optional(),
  /**
   * When the confirm comes from before the last mini app risk cleared: which
   * part is too old (DOR-5086). Always set then, and the same as
   * `passwordUnavailable`.
   */
  stale: z.enum(['stale-sign-in', 'stale-page']).optional(),
  /** Wrong passwords left before the held action is dropped. */
  triesLeft: z.number().int().min(0),
});

/** A held action, as the sheet shows it. */
export type HeldStepUpView = z.infer<typeof HeldStepUpViewSchema>;

/** The body of a password confirm. */
export const StepUpPasswordBodySchema = z.object({
  /** The owner's password. Never logged or stored. */
  password: z.string().min(1).max(1024),
});

/** The body of a password confirm. */
export type StepUpPasswordBody = z.infer<typeof StepUpPasswordBodySchema>;

/**
 * The body of change-and-confirm, for an owner whose password is shorter than
 * the minimum: the current one is checked first, then replaced, then the held
 * action runs.
 */
export const StepUpChangePasswordBodySchema = z.object({
  currentPassword: z.string().min(1).max(1024),
  newPassword: z.string().min(1).max(1024),
});

/** The body of change-and-confirm. */
export type StepUpChangePasswordBody = z.infer<typeof StepUpChangePasswordBodySchema>;

/**
 * What a passed step-up answers: the held action ran, and this is its own
 * answer, status and body, as if it had run when first asked.
 */
export const StepUpConfirmedBodySchema = z.object({
  ok: z.literal(true),
  /** The held action's own HTTP status. */
  status: z.number().int().min(200).max(599),
  /** The held action's own response body. */
  result: z.unknown(),
});

/** What a passed step-up answers. */
export type StepUpConfirmedBody = z.infer<typeof StepUpConfirmedBodySchema>;

/**
 * Why a step-up was refused, as `code` on its problem document: each is a
 * code on `PROBLEM_CODE_LIST` (`./problem.ts`).
 */
export const STEP_UP_REFUSAL_CODES = [
  /** No such held action, or it already ran, expired or was cancelled. Sent as `404`. */
  'expired',
  /** A wrong password; `triesLeft` says how many this action still takes. */
  'wrong_password',
  /** The held action took its last wrong password and was dropped. */
  'too_many_tries',
  /** Too many wrong passwords lately, from anywhere: wait `retryAfterMs`, then try again. */
  'rate_limited',
  /** The password matched but is shorter than `minLength`: change it to go on. */
  'password_too_short',
  /** No password sent, or a new password too short or too long (`minLength`). */
  'invalid_request',
  'no_password',
  'insecure_connection',
  /** A loaded extension an agent can rewrite, or that changed since it was approved. */
  'extension_risk',
  /** A risky mini app cleared after this sign-in began: sign in again. */
  'stale_sign_in',
  /** This page can't show it loaded after a risky mini app cleared: reload it. */
  'stale_page',
  /** Not the app's own page, or a program rather than a person. */
  'person_only',
  /** Another browser held this action. */
  'held_by_another_browser',
  /** The stored request changed after this confirmation was held. */
  'precondition_failed',
] as const satisfies readonly ProblemCode[];

/** Why a step-up was refused. */
export type StepUpRefusalCode = (typeof STEP_UP_REFUSAL_CODES)[number];

/** Per-response facts used to explain a remote approval before a person taps Allow. */
export const ApprovalAnswerContextSchema = z.object({
  answerNeedsStepUp: z.boolean(),
  answeringFrom: z.string().optional(),
  onNetwork: z.boolean(),
});

/** Server-owned origin and confirmation requirement for this browser session. */
export type ApprovalAnswerContext = z.infer<typeof ApprovalAnswerContextSchema>;

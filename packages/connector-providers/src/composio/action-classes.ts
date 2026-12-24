import type { ConnectorOperationClassification } from '../connector-schemas.js';
import { normalizeSlug } from './slug.js';

/**
 * Whether otherwise clean deletes belong to Read and write. Flipping this
 * constant is the whole production change for the delete decision (DOR-4451).
 *
 * @internal Exported for testing.
 */
export const WRITE_INCLUDES_DELETES = false;

/**
 * Verified Composio money apps; every change needs a hand-picked action.
 *
 * @internal Exported for testing.
 */
export const MONEY_TOOLKITS: ReadonlySet<string> = new Set([
  // Ads.
  'adroll',
  'adtraction',
  'adyntel',
  'facebook',
  'google_adsense',
  'googleads',
  'googlesuper',
  'linkedin_ads',
  'metaads',
  'microsoft_advertising',
  'pinterest_ads',
  'reddit_ads',
  'snapchat',
  'tiktok_ads',
  'toneden',
  'vibe',
  'zernio_mcp',
  // Crypto, including market-data apps.
  'alpaca',
  'coinbase',
  'coinbase_agents_mcp',
  'coinbase_wallet_mcp',
  'coingecko',
  'coinmarketcal',
  'coinmarketcap',
  'coinranking',
  'currencyscoop',
  'finage',
  // Places trading orders (DOR-4505, Security Nov 17).
  'longbridge_mcp',
  'minerstat',
  'open_sea',
  'owl_protocol',
  'plisio',
  'polygon',
  'polygon_io',
  'polymarket',
  'poof',
  'quicknode_mcp',
  'surf',
  'token_metrics',
  'twelve_data',
  // Payments, including store administration that can charge or refund.
  'airwallex',
  'altoviz',
  'apaleo',
  'billsby',
  'brex',
  'btcpay_server',
  'cashfree_payments_mcp',
  'check_cherry',
  'clientary',
  'clio_manage',
  'clover',
  // Credits and debits accounts (DOR-4505, Security Nov 17).
  'creem',
  'debitura',
  'era_context_mcp',
  'fidel_api',
  'finmei',
  'finmo',
  'flutterwave',
  'fraudlabs_pro',
  'freshbooks',
  // Tops up and redeems gift card balances (DOR-4624, Security Nov 18).
  'gift_up',
  'gocardless_mcp',
  'gorgias',
  'gorilladesk',
  'gumroad',
  'harvest',
  'highlevel_location',
  'hitpay',
  'hotspotsystem',
  'jobber',
  'klarna',
  'lemon_squeezy',
  'linq',
  'maxio',
  'memberstack',
  // Usage billing: most writes change what customers are charged (DOR-4624, Security Nov 18).
  'metronome',
  'mindbody',
  'moonclerk',
  'netsuite',
  'paychasers',
  'payhere',
  'payhip',
  'paypal',
  'paystack',
  'plaid',
  // A payments platform: orders, checkouts, refunds, prices and metered usage (DOR-4624).
  'polar',
  // Mails physical cheques (DOR-4624, Security Nov 18).
  'postgrid',
  'quickbooks',
  // Issues cards, sets limits and releases bill payments (DOR-4624, Security Nov 18).
  // The sibling-suffix rule only strips a suffix, so `ramp_mcp` never covered it.
  'ramp',
  'ramp_mcp',
  'razorpay',
  'recurly',
  'sage_intacct',
  'servicetitan',
  'shopify',
  // Agent payments: issues pay tokens and charges them (DOR-4505, Security Nov 17).
  'skyfire',
  'smokeball',
  'spoki',
  'square',
  'storeganise',
  // Charges per call on every action (DOR-4505, Security Nov 17).
  'strale',
  'stripe',
  'stripe_mcp',
  'tipalti',
  'trackdesk',
  'wild_apricot',
  'wise',
  'workiz',
  'xero',
  'zettle',
  'zip',
  'zoho_invoice',
  'zoho_books',
  // Shopping.
  // No actions in the Composio catalog (checked 2026-11-18); kept so it fails closed
  // if the app comes back (DOR-4624, Security Nov 18).
  'amazon',
  'baselinker',
  'cloudcart',
  'commerce_layer',
  'ebay',
  'goody',
  'google_merchant',
  'merchantpro',
  'netlicensing',
  'printify',
  'shipday',
  'shipengine',
  'shippo',
]);

/**
 * Composio's safety verdicts are its tags that end in `Hint`. The same `tags`
 * list also carries category labels ("gmail", "messages", "Events
 * Management", "deprecated") and the `important` mark; those say nothing about
 * what an action does, so classification ignores them.
 */
const HINT_TAG = /Hint$/;

/** Hints that do not contradict an explicit read-only verdict. */
const READ_COMPATIBLE_HINTS = new Set(['readOnlyHint', 'idempotentHint', 'openWorldHint']);

/**
 * Composio's two verdicts for an action that makes or changes something
 * without removing it: `createHint` (sending an email, opening an issue) and
 * `updateHint` (editing something in place).
 */
const WRITE_VERDICT_HINTS = new Set(['createHint', 'updateHint']);

/**
 * Hints that do not contradict a create or update verdict. `destructiveHint`
 * and `readOnlyHint` are deliberately absent: Composio puts `destructiveHint`
 * on every irreversible action, including an irreversible update that also
 * carries `updateHint`, and a read verdict beside a write verdict is a
 * contradiction.
 */
const WRITE_COMPATIBLE_HINTS = new Set([
  'createHint',
  'updateHint',
  'idempotentHint',
  'openWorldHint',
]);

/**
 * Classify one action from the safety hints Composio sends, failing toward
 * the strictest tier. Only tags ending in `Hint` count; category tags are
 * ignored, but an unknown `…Hint` is treated as a verdict DorkOS does not
 * understand.
 *
 * - `read`: `readOnlyHint`, and every hint is one of `readOnlyHint`,
 *   `idempotentHint`, `openWorldHint`.
 * - `write`: `createHint` or `updateHint`, and every hint is one of those or
 *   `idempotentHint`, `openWorldHint` — so no `destructiveHint` and no
 *   `readOnlyHint`. Composio documents `destructiveHint` as "irreversibly
 *   removes, cancels or revokes data", so a delete never lands here.
 * - `destructive`: everything else — a destructive verdict, contradictory
 *   verdicts, no verdict at all, or an unknown hint. Idempotence does not
 *   prove read-only, and a missing hint never proves safety.
 *
 * @param tags - The action's `tags` exactly as Composio listed them.
 */
function classifyComposioTags(tags: readonly string[]): ConnectorOperationClassification {
  const hints = tags.filter((tag) => HINT_TAG.test(tag));
  if (hints.includes('readOnlyHint') && hints.every((hint) => READ_COMPATIBLE_HINTS.has(hint))) {
    return 'read';
  }
  if (
    hints.some((hint) => WRITE_VERDICT_HINTS.has(hint)) &&
    hints.every((hint) => WRITE_COMPATIBLE_HINTS.has(hint))
  ) {
    return 'write';
  }
  return 'destructive';
}

// Exact actions compare normalized words independently of the app prefix's
// word boundaries: GitHub/GITHUB and GoogleDrive/GOOGLEDRIVE are equivalent.
function exactKey(slug: string): string {
  return normalizeSlug(slug).replaceAll('_', '');
}

function exactActions(slugs: readonly string[]): ReadonlySet<string> {
  return new Set(slugs.map(exactKey));
}

/**
 * Security's persistence rule; the owner may overrule it.
 * These repository actions stay hand-picked even if their catalog hints change.
 */
const REPOSITORY_PERSISTENCE_ACTIONS = exactActions([
  'BITBUCKET_CREATE_BRANCH',
  'BITBUCKET_MERGE_PULL_REQUEST',
  'GITEA_CREATE_BRANCH',
  'GITEA_MERGE_PULL_REQUEST',
  'GITHUB_CREATE_A_REFERENCE',
  // A release with a new tag name creates the tag, and tags start release workflows.
  'GITHUB_CREATE_A_RELEASE',
  'GITHUB_CREATE_BRANCH',
  'GITHUB_MCP_CREATE_BRANCH',
  'GITHUB_MCP_MERGE_PULL_REQUEST',
  'GITHUB_MERGE_A_BRANCH',
  'GITHUB_MERGE_A_PULL_REQUEST',
  'GITHUB_RENAME_A_BRANCH',
  'GITHUB_SYNC_FORK_BRANCH_WITH_UPSTREAM',
  'GITHUB_UPDATE_A_RELEASE',
  'GITLAB_CHERRY_PICK_COMMIT',
  'GITLAB_CREATE_RELEASE',
  'GITLAB_CREATE_RELEASE_ASSET_LINK',
  'GITLAB_CREATE_REPOSITORY_BRANCH',
  'GITLAB_CREATE_REPOSITORY_TAG',
  'GITLAB_MERGE_MERGE_REQUEST',
  'GITLAB_REBASE_MERGE_REQUEST',
  'GITLAB_REVERT_COMMIT',
  'GITLAB_UPDATE_RELEASE',
  'GITLAB_UPDATE_RELEASE_ASSET_LINK',
]);

/** Repository apps whose merge, branch, tag and release actions stay hand-picked by name too. */
const REPOSITORY_TOOLKITS = new Set(['bitbucket', 'gitea', 'github', 'github_mcp', 'gitlab']);

/**
 * The persistence rule by name (DOR-4509), so a repository app's new merge,
 * branch, tag or release action needs a person to pick it without a code
 * change. It reads the verb right after the app prefix and the object right
 * after the verb, so opening a merge request (`GITLAB_CREATE_MERGE_REQUEST`),
 * an autolink reference or a reaction on a release stay ordinary writes.
 * Reads stay reads: callers apply it only to write verdicts.
 */
const REPOSITORY_PERSISTENCE_NAME =
  /^(?:MERGE(?!_REQUEST(?:_|$))|CHERRY_PICK|REBASE|REVERT|SYNC)(?:_|$)|^(?:CREATE_OR_UPDATE|CREATE|UPSERT|RENAME|UPDATE|PUBLISH|PUSH|SET)_(?:(?:A|AN|THE|NEW|REPOSITORY|PROJECT)_){0,2}(?:BRANCH(?:ES)?|TAGS?|RELEASES?|REF(?:ERENCE)?S?)(?:_|$)/;

/** Reviewed ordinary repository actions the name rule leaves as writes: a tag object isn't a tag. */
const REVIEWED_REPOSITORY_WRITES = exactActions(['GITHUB_CREATE_A_TAG_OBJECT']);

/** Whether a normalized slug names a repository persistence action of a repository app. */
function isRepositoryPersistenceName(toolkit: string, slug: string): boolean {
  if (!REPOSITORY_TOOLKITS.has(toolkit.toLowerCase())) return false;
  if (REVIEWED_REPOSITORY_WRITES.has(exactKey(slug))) return false;
  // Skip the app prefix however its words split: GITHUB_, GIT_HUB_ (from "GitHub…").
  const app = exactKey(toolkit);
  const words = slug.split('_');
  for (let end = 1; end < words.length; end += 1) {
    if (words.slice(0, end).join('') === app) {
      return REPOSITORY_PERSISTENCE_NAME.test(words.slice(end).join('_'));
    }
  }
  return false;
}

/**
 * Single actions outside money apps that spend or move money (DOR-4624,
 * Security Nov 18). They stay one-by-one picks whatever their catalog hints say.
 */
const MONEY_EXACT_ACTIONS = exactActions([
  'ELASTIC_EMAIL_ADJUST_SUBACCOUNT_CREDITS',
  'GOOGLEBIGQUERY_CREATE_CAPACITY_COMMITMENT',
  // Its settings can switch on automatic payroll runs.
  'GUSTO_UPDATE_PAY_SCHEDULE',
  'KEIKI_MCP_POST_IDENTITIES_PHONE_CALLS',
  'KERNEL_MCP_MANAGE_VAULT_CARDS',
  'MEMELORD_SWAP_VIDEO_SUBJECT_WITH_GENJUTSU',
  // Loyalty credits can usually be redeemed for value.
  'PIGGY_CREATE_CREDIT_RECEPTION',
  'PROABONO_BILL_CUSTOMER',
  'RILLET_CREATE_A_REIMBURSEMENT',
  'RIZE_CREATE_CARD',
  'SENDGRID_ADD_A_TWILIO_SEND_GRID_IP_ADDRESS',
  'SMARTHR_CREATE_PAYROLL',
  'SMARTHR_FINALIZE_PAYROLL',
  'SPLICE_MCP_DOWNLOAD_ASSET',
  'WORKDAY_CREATE_PAYROLL_INPUTS',
]);

/** Exact reach exceptions retained from the dated catalog when a family is insufficient. */
const ACCOUNT_REACH_ACTIONS = exactActions([
  // Manages stored payment cards: card data is a secret too (DOR-4624, Security Nov 18).
  'KERNEL_MCP_MANAGE_VAULT_CARDS',
  'GITHUB_UPLOAD_RELEASE_ASSET',
  'GITHUB_UPDATE_A_RELEASE_ASSET',
  'GOOGLECALENDAR_ACL_INSERT',
  'GOOGLECALENDAR_ACL_PATCH',
  'GOOGLECALENDAR_ACL_UPDATE',
  'GOOGLECALENDAR_ACL_WATCH',
  'GOOGLECALENDAR_CALENDAR_LIST_WATCH',
  'GOOGLECALENDAR_EVENTS_MOVE',
  'GOOGLECALENDAR_EVENTS_WATCH',
  'GOOGLECALENDAR_SETTINGS_WATCH',
  'GMAIL_BATCH_MODIFY_MESSAGES',
  'GMAIL_CREATE_FILTER',
  'GMAIL_FORWARD_MESSAGE',
  'GMAIL_PATCH_SEND_AS',
  'GMAIL_UPDATE_SEND_AS',
  'GMAIL_UPDATE_IMAP_SETTINGS',
  'GMAIL_UPDATE_POP_SETTINGS',
  'GMAIL_IMPORT_MESSAGE',
  'GMAIL_INSERT_MESSAGE',
  'GMAIL_UPDATE_VACATION_SETTINGS',
  'GITHUB_CREATE_REPOSITORY',
  'GITHUB_CREATE_A_REPOSITORY_FOR_THE_AUTHENTICATED_USER',
  'GITHUB_CREATE_A_REPOSITORY_USING_A_TEMPLATE',
  'GITHUB_UPDATE_A_REPOSITORY',
  'GITHUB_CREATE_A_FORK',
  'GITHUB_CREATE_A_TEMPORARY_PRIVATE_FORK',
  'GITHUB_UPDATE_THE_AUTHENTICATED_USER',
  'GITHUB_ADD_STATUS_CHECK_CONTEXTS',
  'GITHUB_SET_STATUS_CHECK_CONTEXTS',
  'GITHUB_CREATE_OR_UPDATE_AN_ENVIRONMENT',
  'GITHUB_CREATE_A_DEPLOYMENT_BRANCH_POLICY',
  'GITHUB_UPDATE_A_DEPLOYMENT_BRANCH_POLICY',
  'GOOGLEDRIVE_UPDATE_DRIVE',
  'SLACK_SET_CONVERSATION_PREFS',
  'GOOGLEDRIVE_UPDATE_FILE_REVISION_METADATA',
  'SLACK_SET_STATUS',
  'GITHUB_UPDATE_USER_STATUS',
  'SLACK_CREATE_CHANNEL_BASED_CONVERSATION',
  'GITHUB_UPDATE_A_PROJECT',
  'GITHUB_UPDATE_USER_LIST',
  'TWITTER_UPDATE_LIST',
  'GOOGLEDRIVE_MOVE_FILE',
  'GOOGLEDRIVE_ADD_PARENT',
  'GOOGLEDRIVE_INSERT_CHILD',
  'GOOGLEDRIVE_UPDATE_FILE_PUT',
  'GOOGLEDRIVE_COPY_FILE_ADVANCED',
  'NOTION_MOVE_PAGE',
  'GOOGLEDRIVE_DELETE_CHILD',
  'GOOGLEDRIVE_DELETE_PARENT',
  'GOOGLEDRIVE_UPDATE_FILE_METADATA_PATCH',
  'GITHUB_UPLOAD_SARIF_ANALYSIS',
  'GITHUB_DISMISS_A_REVIEW_FOR_A_PULL_REQUEST',
  'GITHUB_CREATE_A_SNAPSHOT_OF_DEPENDENCIES_FOR_A_REPOSITORY',
  'GITHUB_CREATE_A_COMMIT_STATUS',
  'GITHUB_CREATE_A_CHECK_RUN',
  'GITHUB_UPDATE_A_CHECK_RUN',
  'GITHUB_CREATE_A_CHECK_SUITE',
  'GITHUB_UPDATE_REPOSITORY_PREFERENCES_FOR_CHECK_SUITES',
  'GITHUB_CREATE_ISSUE_TYPE',
  'GITHUB_UPDATE_ISSUE_TYPE',
  'GITHUB_CREATE_A_DEPLOYMENT',
  'GITHUB_CREATE_A_DEPLOYMENT_STATUS',
]);

// Composio-described permanent deletes, whole-container deletes and updates
// hiding an archive, permanent data loss or batch deletions stay explicit with
// deletes on too.
// The remaining pinned delete-on list is what DOR-4451 would admit and review.
const ALWAYS_EXPLICIT_DELETES = exactActions([
  'GOOGLEDOCS_UPDATE_DOCUMENT_BATCH',
  'GOOGLECALENDAR_BATCH_EVENTS',
  'GOOGLEDOCS_UPDATE_EXISTING_DOCUMENT',
  'GITHUB_DELETE_A_RELEASE',
  'GITHUB_DELETE_A_REPOSITORY',
  'GITHUB_DELETE_DEPLOYMENT',
  'GITHUB_DELETE_ISSUE_COMMENT',
  'GITHUB_DELETE_ISSUE_REACTION',
  'GITHUB_DELETE_LABEL',
  'GITHUB_DELETE_PACKAGE',
  'GITHUB_DELETE_PROJECT',
  'GMAIL_BATCH_DELETE_MESSAGES',
  'GMAIL_DELETE_DRAFT',
  'GMAIL_DELETE_LABEL',
  'GMAIL_DELETE_MESSAGE',
  'GMAIL_DELETE_THREAD',
  'GMAIL_REMOVE_LABEL',
  'GOOGLECALENDAR_CALENDARS_DELETE',
  'GOOGLEDOCS_DELETE_TAB',
  'GOOGLEDRIVE_DELETE_COMMENT',
  'GOOGLEDRIVE_DELETE_DRIVE',
  'GOOGLEDRIVE_DELETE_FILE',
  'GOOGLEDRIVE_DELETE_REPLY',
  'GOOGLEDRIVE_DELETE_REVISION',
  'GOOGLEDRIVE_GOOGLE_DRIVE_DELETE_FOLDER_OR_FILE_ACTION',
  'LINEAR_DELETE_LINEAR_ISSUE',
  'SLACK_DELETE_CHANNEL',
  'SLACK_DELETE_FILE',
  'SLACK_DELETE_FILE_COMMENT',
  'SLACK_DELETE_REMINDER',
  'TWITTER_DELETE_DM',
  'TWITTER_DELETE_LIST',
  'TWITTER_POST_DELETE_BY_POST_ID',
  'GITHUB_DELETE_USER_PACKAGE',
  'GITHUB_DELETE_USER_LIST',
  'LINEAR_ARCHIVE_PROJECT',
  'SLACK_ARCHIVE_CONVERSATION',
  'NOTION_UPDATE_PAGE',
  'NOTION_UPDATE_SCHEMA_DATABASE',
]);

// Named reach families apply to every app, including future catalog entries.
const MAIL_REACH =
  /FORWARD|SEND_AS|_IMAP_|_POP_|FILTER|VACATION|AUTO_REPL|AUTOMATIC_REPLY|REDIRECT|ALIAS|MAILBOX_SETTINGS|DELEGAT|IMPORT_MESSAGE|INSERT_MESSAGE|_RULE/;
const LIVE_CONNECTION_REACH = /WEBHOOK|_HOOK|SUBSCRI|WATCH|_RTM_|DISPATCH|UNFURL/;
const SHARING_REACH =
  /_ACL_|PERMISSION|SHARING|SHARE|PUBLIC|PUBLISH|VISIBILITY|COLLABORAT|MEMBER|INVIT|PARTICIPANT|_ACCESS|FOLLOW|TRANSFER|GIST|PAGES|GRANT|GUEST|EXPORT/;
const CREDENTIAL_REACH =
  // Camel-case "OAuth" ("createOAuthApp") normalizes to a lone O word, O_AUTH (DOR-4506).
  /SECRET|TOKEN|_KEY|API_KEY|APIKEY|DEPLOYKEY|OAUTH|(?:^|_)O_AUTH|CREDENTIAL|GIT_?HUB_APP|INSTALL|INTEGRATION|AUTHORIZE|PASSWORD|MFA|SSO|BOT|RUNNER|OIDC|EMAIL_ADDRESS|SOCIAL_ACCOUNT/;
const PEOPLE_REACH =
  /ADMIN|OWNER|_ROLE|ROLE_|_USER_TO_|USERS_TO_|_TEAM(?:_|$)|ENTERPRISE|WORKSPACE|ORGANIZATION|_ORG(?:_|$)|DEFAULT_CHANNELS|USER_GROUP|USER_PROFILE|PROFILE_PHOTO/;
const SECURITY_CONTROLS =
  /PROTECTION|RESTRICT|RULESET|ALLOWED_ACTIONS|GIT_?HUB_ACTIONS|WORKFLOW|CODE_SCANNING|VULN|INTERACTION|SECURITY|LFS|CUSTOM_PROPERT|_VARIABLE|ENVIRONMENT|DEPLOYMENT_BRANCH_POLICY|AUTHORIZATION|DEFAULT_BRANCH/;
const MONEY_ACTIONS =
  // PAYROLL and REIMBURSE catch a new payroll action in any app (DOR-4624, Security Nov 18).
  /SPONSOR|CODESPACE|PAYMENT|CHARGE|REFUND|INVOICE|PAYOUT|PURCHASE|ORDER|BILLING|CHECKOUT|PRICE|DONAT|_AD(?:_|$)|CAMPAIGN|BUDGET|BID|BOOST|CRYPTO|WITHDRAW|TRADE|BUY|SEND_MONEY|PAYROLL|REIMBURSE/;
const IRREVERSIBLE_ACTIONS =
  /PURGE|WIPE|RESET|REVOKE|CANCEL|EMPTY|FORCE|DESTROY|TERMINATE|PERMANENT|^GIT_?HUB_UPDATE_A_REFERENCE$/;
const DELETE_ACTIONS = /DELETE|REMOVE|(?<!UN)TRASH|(?<!UN)ARCHIVE|_LEAVE(?:_|$)|CLOSE_DM/;
// Reviewed catalog exception: removing paragraph bullets changes formatting only.
// It still needs a clean write verdict; this never promotes destructive hints.
const FORMATTING_ONLY_ACTIONS = exactActions(['GOOGLEDOCS_DELETE_PARAGRAPH_BULLETS']);
const DELETE_COMPATIBLE_HINTS = new Set(['destructiveHint', 'idempotentHint', 'openWorldHint']);

/**
 * Whether a name matches an account-reach family. Callers preserve read verdicts.
 *
 * @param slug - Composio's action slug.
 * @internal Also exposed to pin catalogs with no reach actions.
 */
export function isAccountReachAction(slug: string): boolean {
  slug = normalizeSlug(slug);
  return (
    ACCOUNT_REACH_ACTIONS.has(exactKey(slug)) ||
    [
      MAIL_REACH,
      LIVE_CONNECTION_REACH,
      SHARING_REACH,
      CREDENTIAL_REACH,
      PEOPLE_REACH,
      SECURITY_CONTROLS,
    ].some((pattern) => pattern.test(slug))
  );
}

function hasOnlyDeleteHints(tags: readonly string[]): boolean {
  const hints = tags.filter((tag) => HINT_TAG.test(tag));
  return (
    hints.includes('destructiveHint') && hints.every((hint) => DELETE_COMPATIBLE_HINTS.has(hint))
  );
}

/**
 * A backstop for money apps nobody has reviewed yet (DOR-4505): an app whose
 * name starts or ends a word with a payment stem ("paystack", "hitpay",
 * "coin_wallet") keeps every change a one-by-one pick until it is listed or
 * reviewed. Word edges only, so "campayn" (email) stays an ordinary app.
 */
const MONEY_TOOLKIT_NAME =
  /(?:^|_)(?:pay|billing|invoic|wallet|checkout|crypto|coin|bank|remit|refund|money|treasury|merchant)|(?:pay|payments?|billing|invoices?|wallet|checkout|crypto|coin|bank|money)(?:_|$)/;

/** A new MCP, API or versioned copy of a listed money app ("square_mcp", "freshbooks_v2") is one too. */
const MONEY_SIBLING_SUFFIX = /(?:_(?:mcp|api|connect|online|v\d+))+$/;

/**
 * Whether an app's every change is a one-by-one pick because it moves money.
 *
 * @param toolkit - Composio's app slug.
 */
function isMoneyToolkit(toolkit: string): boolean {
  const name = toolkit.toLowerCase().replace(/[^a-z0-9]+/g, '_');
  return (
    MONEY_TOOLKITS.has(name) ||
    MONEY_TOOLKITS.has(name.replace(MONEY_SIBLING_SUFFIX, '')) ||
    MONEY_TOOLKIT_NAME.test(name)
  );
}

/**
 * Classify a Composio action for any app, then tighten write verdicts by name.
 * Reads stay reads. Reach, money and irreversible writes stay explicit.
 * Only the delete decision can admit a destructive verdict: a named delete
 * with solely destructive/idempotent/open-world hints, when enabled. Reviewed
 * permanent deletes, whole-container deletes and updates hiding an archive or
 * permanent data loss remain explicit with either setting.
 *
 * @param toolkit - Composio's app slug.
 * @param slug - Composio's action slug.
 * @param tags - Tags exactly as Composio listed them.
 * @param options - Inject the delete decision for tests; production uses the constant.
 */
export function classifyComposioAction(
  toolkit: string,
  slug: string,
  tags: readonly string[],
  options: { writeIncludesDeletes?: boolean } = {}
): ConnectorOperationClassification {
  if ([...slug].some((character) => character.charCodeAt(0) > 127)) return 'destructive';
  slug = normalizeSlug(slug);
  if (!/^[A-Z0-9_]+$/.test(slug)) return 'destructive';
  if (REPOSITORY_PERSISTENCE_ACTIONS.has(exactKey(slug))) return 'destructive';
  if (MONEY_EXACT_ACTIONS.has(exactKey(slug))) return 'destructive';
  const classification = classifyComposioTags(tags);
  if (classification === 'read') return classification;
  if (
    isMoneyToolkit(toolkit) ||
    isRepositoryPersistenceName(toolkit, slug) ||
    isAccountReachAction(slug) ||
    MONEY_ACTIONS.test(slug) ||
    IRREVERSIBLE_ACTIONS.test(slug) ||
    ALWAYS_EXPLICIT_DELETES.has(exactKey(slug))
  ) {
    return 'destructive';
  }
  if (DELETE_ACTIONS.test(slug) && !FORMATTING_ONLY_ACTIONS.has(exactKey(slug))) {
    const includesDeletes = options.writeIncludesDeletes ?? WRITE_INCLUDES_DELETES;
    return includesDeletes && (classification === 'write' || hasOnlyDeleteHints(tags))
      ? 'write'
      : 'destructive';
  }
  return classification;
}

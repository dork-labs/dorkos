/**
 * The words in an action's name that say what kind of thing it does. They apply to every app,
 * including actions a catalog adds later. `action-classes.ts` decides what each family means.
 *
 * @module connector-providers/composio/action-name-families
 */

/** Standing mail settings, and mail put somewhere new. */
export const MAIL_REACH =
  /FORWARD|SEND_AS|_IMAP_|_POP_|FILTER|VACATION|AUTO_REPL|AUTOMATIC_REPLY|REDIRECT|ALIAS|MAILBOX_SETTINGS|DELEGAT|IMPORT_MESSAGE|INSERT_MESSAGE|_RULE/;
/** Connections that keep running after the call. */
export const LIVE_CONNECTION_REACH = /WEBHOOK|_HOOK|SUBSCRI|WATCH|_RTM_|DISPATCH|UNFURL/;
/** Who else can see or join something. */
export const SHARING_REACH =
  /_ACL_|PERMISSION|SHARING|SHARE|PUBLIC|PUBLISH|VISIBILITY|COLLABORAT|MEMBER|INVIT|PARTICIPANT|_ACCESS|FOLLOW|TRANSFER|GIST|PAGES|GRANT|GUEST|EXPORT/;
/** Keys, sign-ins and installed apps. */
export const CREDENTIAL_REACH =
  // Camel-case "OAuth" ("createOAuthApp") normalizes to a lone O word, O_AUTH (DOR-4506).
  /SECRET|TOKEN|_KEY|API_KEY|APIKEY|DEPLOYKEY|OAUTH|(?:^|_)O_AUTH|CREDENTIAL|GIT_?HUB_APP|INSTALL|INTEGRATION|AUTHORIZE|PASSWORD|MFA|SSO|BOT|RUNNER|OIDC|EMAIL_ADDRESS|SOCIAL_ACCOUNT/;
/** Roles, teams and organizations. */
export const PEOPLE_REACH =
  /ADMIN|OWNER|_ROLE|ROLE_|_USER_TO_|USERS_TO_|_TEAM(?:_|$)|ENTERPRISE|WORKSPACE|ORGANIZATION|_ORG(?:_|$)|DEFAULT_CHANNELS|USER_GROUP|USER_PROFILE|PROFILE_PHOTO/;
/** Protections and what may run. */
export const SECURITY_CONTROLS =
  /PROTECTION|RESTRICT|RULESET|ALLOWED_ACTIONS|GIT_?HUB_ACTIONS|WORKFLOW|CODE_SCANNING|VULN|INTERACTION|SECURITY|LFS|CUSTOM_PROPERT|_VARIABLE|ENVIRONMENT|DEPLOYMENT_BRANCH_POLICY|AUTHORIZATION|DEFAULT_BRANCH/;
/** Money moved or spent. */
export const MONEY_ACTIONS =
  // PAYROLL and REIMBURSE catch a new payroll action in any app (DOR-4624, Security Nov 18).
  /SPONSOR|CODESPACE|PAYMENT|CHARGE|REFUND|INVOICE|PAYOUT|PURCHASE|ORDER|BILLING|CHECKOUT|PRICE|DONAT|_AD(?:_|$)|CAMPAIGN|BUDGET|BID|BOOST|CRYPTO|WITHDRAW|TRADE|BUY|SEND_MONEY|PAYROLL|REIMBURSE/;
/** Changes nobody can take back. */
export const IRREVERSIBLE_ACTIONS =
  /PURGE|WIPE|RESET|REVOKE|CANCEL|EMPTY|FORCE|DESTROY|TERMINATE|PERMANENT|^GIT_?HUB_UPDATE_A_REFERENCE$/;
/** Deletes, removals and moves to the trash. */
export const DELETE_ACTIONS = /DELETE|REMOVE|(?<!UN)TRASH|(?<!UN)ARCHIVE|_LEAVE(?:_|$)|CLOSE_DM/;

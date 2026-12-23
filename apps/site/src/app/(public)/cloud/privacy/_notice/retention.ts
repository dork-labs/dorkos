/**
 * The "How long we keep it" table of the DorkOS Cloud privacy notice. Part of
 * the approved notice text: change a row only with the operator's approval.
 *
 * @module app/cloud/privacy/retention
 */

/** Each record we keep and how long we keep it, in the order the table shows them. */
export const RETENTION: ReadonlyArray<readonly [what: string, howLong: string]> = [
  ['Your account, sign-in methods and two-step settings', 'Until you delete your account'],
  [
    'An account whose email address was never confirmed',
    '7 days, then deleted, unless it already has billing history',
  ],
  [
    'Sign-in sessions, with IP address and browser',
    'A session ends about a week after you last use it. Signing out deletes it straight away. A session that ends any other way is deleted 30 days after it ends',
  ],
  [
    'Sign-in attempt counts, by IP address',
    'One count for each address, replaced by the next attempt from it. There is no fixed period yet',
  ],
  [
    'Keys you make for outside agents',
    'Until you revoke them or they expire. When an agent key ends, its name and the last 4 characters we show you are deleted 30 days later, or straight away if you delete your account. We keep a record that the key existed and what was published with it',
  ],
  [
    'Linked computers',
    'Until you remove them. A computer that has not checked in for 30 days is unlinked. If it still has a managed connection, we email you about a week before. Its record stays until you delete your account',
  ],
  [
    'An early-access invitation',
    'While it is open. Unused or withdrawn: deleted 30 days after it ends. Accepted: until you delete your account',
  ],
  ['An early-access request, and its note', 'Until you delete your account'],
  [
    'Billing records and the ledger',
    'At least 7 years, for tax, accounting and legal reasons. When you delete your account, the ledger stops naming you',
  ],
  [
    'Stripe’s messages about your payments',
    'The personal details in them (name, email address, phone number, billing address except country and state, shipping address, tax id, card brand, last four digits and expiry date, the name on a card or bank account and bank details, links to invoices and receipts, and the IP address and browser used to set up a way to pay) are removed 90 days after each message arrives, once we have processed it. What is left is kept with the billing records, and deleted after 7 years unless it is about credits you still hold or a dispute that is still open',
  ],
  [
    'AI-model requests',
    'The counts, times and costs are billing records (above). The conversation fingerprint is deleted when the request is closed; a request that is never closed keeps it. The prompt and answer are never kept',
  ],
  ['Counts of requests without a valid key, by IP address', 'About an hour'],
  [
    'Community storage numbers',
    'The samples: 13 months after the end of the month they were taken in; the latest one for a community stays while the community exists. The monthly totals a charge came from are billing records (at least 7 years)',
  ],
  [
    'Pages you publish, and who may open them',
    'Until you take the page down, then 7 days more in case that was a mistake, then deleted. If you delete your account, they stop being shown straight away and are deleted 7 days later',
  ],
  [
    'Who opened one of your pages, and when',
    '90 days, then deleted. Deleted straight away if you take the page down',
  ],
  [
    'A link emailed to open a page, and the pass it gives',
    'A link works for 15 minutes and a pass for 12 hours. Each is deleted 7 days after it is used, runs out or is cancelled',
  ],
  ['Our record of sending one of those links', '7 days after it is sent or given up, then deleted'],
  [
    'The stop link in an email to someone on a page’s list',
    '1 year after it is sent, then deleted',
  ],
  ['A request to stop email about one page, as a one-way code', 'Until the page is deleted'],
  [
    'Counts of requests to a page, by IP address or by a one-way code of an email address',
    'Deleted a day after the period they count ends',
  ],
  ['A report about a page', '1 year'],
  [
    'An email address that bounced, complained or asked us to stop, as a one-way code',
    'Until we remove it by hand',
  ],
  [
    'Fraud and abuse signals',
    '1 year. Longer only while spending on the account is frozen, for example during a payment dispute',
  ],
  [
    'Managed connections, including ones you disconnected, and their receipts',
    'Until your account is deleted',
  ],
  [
    'What Spaces was allowed to receive when you signed in to a community',
    'Until you delete your account',
  ],
  ['Records of each sign-in to a community', 'Until you delete your account'],
  [
    'The extra copy of Composio’s id we keep while Composio deletes a connection',
    '30 days after Composio has deleted the connection. The connection’s own record keeps its id until your account is deleted (above)',
  ],
  [
    'Event text from a managed connection',
    'Until your computer collects it, and at most 7 days. The note that it happened: 30 days',
  ],
  [
    'Your statement that you are 18 or older and in the United States',
    'Until you delete your account',
  ],
  [
    'Records of what happened to your account',
    '1 year, or longer only when a legal hold requires it. They record what was done, never what you wrote to an AI model',
  ],
  [
    'Technical logs',
    '7 days, in the log search of Fly.io, which runs our server. We do not copy them anywhere else',
  ],
  [
    'Usage statistics, in PostHog',
    'Until you delete your account, or until PostHog’s own retention period ends, if sooner. The scrambled codes for an organization or a space, with only their kind, plan, ranges and the month they were made, stay, and lead to no one',
  ],
  [
    'Error reports, in PostHog',
    'As long as PostHog keeps our usage statistics. A report names no account, so deleting your account does not delete it',
  ],
];

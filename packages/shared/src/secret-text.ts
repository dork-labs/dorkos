/**
 * The credential sweep for free text: every shape a password, key or token takes in a
 * line of text, replaced in place, and the test for a name that says its value is a
 * secret. Pure (regular expressions only, no I/O, no space state), so the audit log
 * and the computer's turn-context record read one copy (spec
 * `computer-side-starts-alone` §5.14).
 *
 * @module shared/secret-text
 */
import { redactCredentialTokens } from './feedback.js';
import { redactSecretsInText } from './approval-text.js';

/** What a redacted value is replaced with. */
export const REDACTED = '[redacted]';

/** Words that make any name a secret's name wherever they appear in it. */
const SECRET_WORD =
  /pass(?:word|wd)|pwd|secret|api[-_]?key|apikey|access[-_]?key|private[-_]?key|credential|authorization/i;

/**
 * Whether a name says its value is a secret.
 *
 * Written as a few plain checks rather than one pattern with open-ended runs
 * on both sides, which backtracked quadratically: a 100,000-character name took
 * seconds and blocked the server (DOR-2738 review). Each check here is linear.
 *
 * `token` counts as the whole name or its last part (`token`, `access_token`,
 * `x-auth-token`, `accessToken`), never as a plural or a middle (`maxTokens`,
 * `tokenizer`). `auth` likewise (`auth`, `basic_auth`, `authKey`), never
 * `author`.
 *
 * @param name - A key, a setting path segment, or the name in `name=value`.
 */
export function isSecretName(name: string): boolean {
  return (
    SECRET_WORD.test(name) ||
    /(?:^|[_.-])token$/i.test(name) ||
    /[a-z]Token$/.test(name) ||
    /(?:^|[_.-])auth(?:$|[_.-])/i.test(name) ||
    /^auth[A-Z]/.test(name)
  );
}

/** A command line that runs a MySQL or MariaDB client. */
const MYSQL_CLIENT = /\b(?:mysql|mysqldump|mysqladmin|mariadb|mariadb-dump)\b/;

/** Shapes a secret takes in free text, each with what to keep around it. */
const SECRET_TEXT: readonly [RegExp, (match: string, ...groups: string[]) => string][] = [
  // `Authorization: Basic <token>`, `Bearer <token>`: first, because the
  // name-value rule below would take only the scheme word and leave the token.
  [
    /\b(Bearer|Basic|Token)(\s+)[A-Za-z0-9._~+/=-]{8,}/g,
    (_m, scheme, gap) => `${scheme}${gap}${REDACTED}`,
  ],
  // A Telegram bot token, which rides in the URL path: `/bot123456:AAE…`.
  [/\bbot(\d{5,}):[A-Za-z0-9_-]{30,}/g, () => `bot${REDACTED}`],
  // A cookie header carries a session: `Cookie: session=…; csrftoken=…`.
  [/\b((?:Set-)?Cookie:\s*)[^\n"']+/gi, (_m, head) => `${head}${REDACTED}`],
  // `curl -u user:password`, `--user user:password`: keep the user.
  [
    /(?<!\S)(-u|--user)(\s+|=)([^\s:"']+):([^\s"']+)/g,
    (_m, flag, gap, user) => `${flag}${gap}${user}:${REDACTED}`,
  ],
  // `docker login -p <password>`: `-p` is a secret only on that command.
  [
    /(\bdocker\s+login\b[^\n]*?\s)-p(\s+|=)[^\s"']+/g,
    (_m, head, gap) => `${head}-p${gap}${REDACTED}`,
  ],
  // `aws configure set aws_secret_access_key <value>`: a secret-named key
  // handed to a `set` subcommand, with its value as the next word.
  [
    /(\bset\s+)([A-Za-z0-9_.-]{1,128})(\s+)([^\s"']+)/g,
    (match, head, name, gap) => (isSecretName(name) ? `${head}${name}${gap}${REDACTED}` : match),
  ],
  // `"apiKey": "abcd1234"` — a JSON (or JSON-ish) member named like a secret.
  // The name is bounded, so each quote costs a bounded amount.
  [
    /"([^"\\\n]{1,128})"(\s*:\s*")([^"]*)"/g,
    (match, name, gap) => (isSecretName(name) ? `"${name}"${gap}${REDACTED}"` : match),
  ],
  // `password=hunter2`, `OPENAI_API_KEY=abcd`, `?access_token=…`, `token: abc`.
  // The lookbehind lets a name start only where a run of name characters
  // starts, which is what keeps this linear on one very long run. A `://` is a
  // URL scheme, not a name and its value: matching `https:` there swallowed the
  // whole URL as one value, and a secret later in it was never looked at. For
  // the same reason a value stops at `?` and `#`: `host:8080/cb?token=…` must
  // leave the query for the next match.
  [
    /(?<![A-Za-z0-9_.-])([A-Za-z0-9_.-]{1,128})(\s*[=:](?!\/\/)\s*["']?)([^\s"'&,;?#]+)/g,
    (match, name, gap) => (isSecretName(name) ? `${name}${gap}${REDACTED}` : match),
  ],
  // The password in a URL: `https://user:secret@host`.
  [
    /(\b[a-z][a-z0-9+.-]{0,31}:\/\/[^\s/:@]{1,256}:)[^\s/@]+@/gi,
    (_m, head) => `${head}${REDACTED}@`,
  ],
  // A JWT: three base64url segments, the first a JSON header.
  [/\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/g, () => REDACTED],
  // A command-line flag named like a secret with its value after a space:
  // `--password hunter2`, `--api-key abcd`. (`--token=abcd` is the rule above.)
  [
    /(?<![A-Za-z0-9_-])(--?[A-Za-z][A-Za-z0-9_-]{0,63})(\s+)(?!-)([^\s"'&;|]+)/g,
    (match, flag, gap) =>
      isSecretName(flag.replace(/^-+/, '')) ? `${flag}${gap}${REDACTED}` : match,
  ],
  // Google, Notion, Stripe and Slack app tokens by their prefixes.
  [/\b(?:AIza|ntn_|secret_|sk_live_|sk_test_|rk_live_|xapp-)[A-Za-z0-9_-]{10,}/g, () => REDACTED],
];

/**
 * The audit sweep on its own, with no length cap: every credential shape the
 * audit log recognises, replaced in place. For a caller that must keep the
 * whole text (the turn-context record) and caps nothing. Every pattern is
 * linear, so a long text costs a long, not a quadratic, sweep.
 *
 * @param text - The free text to sweep.
 */
export function sweepSecretText(text: string): string {
  let swept = redactSecretsInText(redactCredentialTokens(text));
  for (const [pattern, replace] of SECRET_TEXT) swept = swept.replace(pattern, replace);
  // MySQL and MariaDB take a password glued to `-p` (`mysql -pHunter2`). Only
  // on a line that runs one of them: elsewhere `-p…` is an ordinary flag.
  if (MYSQL_CLIENT.test(swept))
    swept = swept.replace(/(?<!\S)-p(?=[^\s"'])[^\s"']+/g, `-p${REDACTED}`);
  return swept;
}

/**
 * Say what a git network failure means, in words a person can act on.
 *
 * Git passes curl's wording through (`unable to access '<url>': The requested
 * URL returned error: 503`), which reads as "couldn't reach" whether the host
 * is down, busy, refusing this computer, or this computer is offline. Those
 * need different next steps: wait, or check the network, VPN or proxy. A line
 * that is not one of these is returned as it was.
 *
 * The result follows "Couldn't reach <host>/<repo>: " in
 * `GitRemoteUnreachableError`, so it never names the host again.
 *
 * @module services/marketplace/lib/git/git-failure
 */

/** Ordered: the first match wins, so the specific causes come before curl's catch-all. */
const CAUSES: ReadonlyArray<readonly [RegExp, (status: string) => string]> = [
  [/returned error: 429\b/i, () => 'it is limiting requests from this computer. Try again later.'],
  [
    /returned error: 5\d\d\b/i,
    (status) => `it answered ${status}, so it is down or busy. Try again in a few minutes.`,
  ],
  [/timed out/i, () => "it didn't answer in time. Try again in a few minutes."],
  [
    /connection refused/i,
    () =>
      'it refused the connection. It may be limiting this computer, or a firewall, VPN or ' +
      'proxy is in the way. Try again in a few minutes.',
  ],
  [
    /network is unreachable|no route to host|could not resolve host/i,
    () => "this computer couldn't get there. Check the internet connection.",
  ],
  [
    // curl 8 says this for a refusal, a block and a dead network alike.
    /couldn't connect to server|failed to connect to/i,
    () =>
      'the connection failed. The site may be limiting this computer, or the network, a ' +
      'firewall, VPN or proxy is in the way. Try again in a few minutes.',
  ],
];

/**
 * Turn one line of git's error output into the cause a person can act on.
 *
 * @param line - git's `fatal:`/`error:` line with the prefix removed, already
 *   redacted of any token.
 * @returns The plain cause, or `line` unchanged when it is not a network failure.
 */
export function explainGitFailure(line: string): string {
  const status = /returned error: (\d{3})/i.exec(line)?.[1] ?? '';
  const cause = CAUSES.find(([pattern]) => pattern.test(line));
  return cause ? cause[1](status) : line;
}

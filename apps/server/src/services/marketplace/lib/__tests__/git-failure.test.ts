import { describe, expect, it } from 'vitest';
import { explainGitFailure } from '../git/git-failure.js';

const ACCESS = "unable to access 'https://github.com/dork-labs/marketplace/'";
const BUSY = 'it answered 503, so it is down or busy. Try again in a few minutes.';
const SLOW = "it didn't answer in time. Try again in a few minutes.";
const OFFLINE = "this computer couldn't get there. Check the internet connection.";
const REFUSED =
  'it refused the connection. It may be limiting this computer, or a firewall, VPN or ' +
  'proxy is in the way. Try again in a few minutes.';
const FAILED =
  'the connection failed. The site may be limiting this computer, or the network, a ' +
  'firewall, VPN or proxy is in the way. Try again in a few minutes.';

describe('explainGitFailure', () => {
  it.each([
    [`${ACCESS}: The requested URL returned error: 503`, BUSY],
    ['RPC failed; HTTP 503 curl 22 The requested URL returned error: 503', BUSY],
    [
      `${ACCESS}: The requested URL returned error: 429`,
      'it is limiting requests from this computer. Try again later.',
    ],
    [`${ACCESS}: Failed to connect to github.com port 443: Connection refused`, REFUSED],
    [`${ACCESS}: Failed to connect to github.com port 443: Connection timed out`, SLOW],
    [`${ACCESS}: Operation timed out after 300004 milliseconds with 0 bytes received`, SLOW],
    [
      `${ACCESS}: Failed to connect to github.com port 443 after 3 ms: Network is unreachable`,
      OFFLINE,
    ],
    [`${ACCESS}: Failed to connect to github.com port 443: No route to host`, OFFLINE],
    [`${ACCESS}: Could not resolve host: github.com; Name or service not known`, OFFLINE],
    [
      `${ACCESS}: Failed to connect to github.com port 443 after 40 ms: Couldn't connect to server`,
      FAILED,
    ],
  ])('names the cause of %s', (line, expected) => {
    // Purpose: on Dec 18 GitHub refused and then 503'd git for minutes, and the
    // update check said only "couldn't reach github.com". Each of these needs a
    // different next step, so each must read differently, and an offline
    // computer must never be told the site is refusing it.
    expect(explainGitFailure(line)).toBe(expected);
  });

  it('leaves a line that is not a network failure as git wrote it', () => {
    // Purpose: a missing repository or a bad ref must keep git's own words.
    expect(explainGitFailure('repository not found')).toBe('repository not found');
  });
});

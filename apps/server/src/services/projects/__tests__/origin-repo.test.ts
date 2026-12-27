import { describe, expect, it } from 'vitest';
import { parseOriginRepo } from '../origin-repo.js';

describe('parseOriginRepo', () => {
  it.each([
    ['https://github.com/dork-labs/dorkos.git', 'dork-labs/dorkos'],
    ['https://github.com/dork-labs/dorkos', 'dork-labs/dorkos'],
    ['https://token@github.com/Dork-Labs/dorkos.git/', 'Dork-Labs/dorkos'],
    ['git@github.com:dork-labs/dorkos.git', 'dork-labs/dorkos'],
    ['ssh://git@github.com/dork-labs/dorkos.git', 'dork-labs/dorkos'],
    ['ssh://git@github.com:22/dork-labs/my.repo.git', 'dork-labs/my.repo'],
    ['  git@github.com:dork-labs/dorkos.git\n', 'dork-labs/dorkos'],
    ['ssh://git@GitHub.com/dork-labs/dorkos', 'dork-labs/dorkos'],
    ['https://user%40host.example:pass@GitHub.com:443/dork-labs/dorkos', 'dork-labs/dorkos'],
  ])('reads %s as %s', (url, expected) => {
    expect(parseOriginRepo(url)).toBe(expected);
  });

  it.each([
    ['a GitLab remote', 'https://gitlab.com/dork-labs/dorkos.git'],
    ['a self-hosted remote', 'git@git.example.com:dork-labs/dorkos.git'],
    ['a longer host name', 'https://github.com.host.example/dork-labs/dorkos'],
    ['a local path', '/Users/kai/repos/dorkos.git'],
    ['a nested path', 'https://github.com/dork-labs/dorkos/tree/main'],
    ['empty output', ''],
    ['a query', 'https://host.example?x@github.com/dork-labs/dorkos'],
    ['a fragment', 'https://host.example#x@github.com/dork-labs/dorkos'],
    ['a backslash', 'https://host.example\\x@github.com/dork-labs/dorkos'],
    ['inner whitespace', 'https://git\thub.com/dork-labs/dorkos'],
    ['an encoded slash', 'ssh://host.example%2Fx@github.com/dork-labs/dorkos'],
    ['brackets', 'ssh://[host.example]x@github.com/dork-labs/dorkos'],
    ['an encoded host', 'https://github%2Ecom/dork-labs/dorkos'],
    ['a password in an ssh address', 'ssh://git:pass@github.com/dork-labs/dorkos'],
    ['a colon before the @', 'host.example:x@github.com:dork-labs/dorkos'],
    ['a parent folder', 'https://github.com/dork-labs/x/../dorkos'],
  ])('answers null for %s', (_what, url) => {
    expect(parseOriginRepo(url)).toBeNull();
  });
});

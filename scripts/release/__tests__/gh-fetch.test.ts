/**
 * The release tools' only door to GitHub: it reaches the Git Data API of one
 * repository and nothing else, judged on the parsed URL, and never prints the
 * token. `fetch` is a fake here.
 */
import { describe, expect, it, vi } from 'vitest';
import { gitDataUrl, ghFetchCaller } from '../gh-fetch.ts';

const REPO = 'dork-labs/dorkos';
const TOKEN = 'ghs_made_up_token_for_tests_only';

function fakeFetch(answer: () => Response | Promise<Response>) {
  const calls: { url: string; init: RequestInit }[] = [];
  const impl = vi.fn(async (url: URL | RequestInfo, init?: RequestInit) => {
    calls.push({ url: String(url), init: init ?? {} });
    return answer();
  }) as unknown as typeof fetch;
  return { impl, calls };
}

describe('gitDataUrl', () => {
  it("keeps a call inside the repo's Git Data API", () => {
    expect(gitDataUrl(`/repos/${REPO}/git/trees/abc?recursive=1`, REPO).href).toBe(
      `https://api.github.com/repos/${REPO}/git/trees/abc?recursive=1`
    );
  });

  it.each([
    ['an encoded dot-dot segment', `/repos/${REPO}/git/%2e%2e/%2e%2e/pulls`],
    ['a mixed-case encoded dot-dot', `/repos/${REPO}/git/%2E%2e/%2e%2E/x`],
    ['a backslash', `/repos/${REPO}/git\\..\\..\\pulls`],
    ['a plain dot-dot', `/repos/${REPO}/git/../contents/x`],
    ['another repo', '/repos/someone/else/git/refs'],
    ['a path outside git/', `/repos/${REPO}/pulls`],
    ['another host', 'https://example.com/repos/dork-labs/dorkos/git/refs'],
    ['a scheme-relative host', '//example.com/repos/dork-labs/dorkos/git/refs'],
    ['credentials in the URL', `https://user:pw@api.github.com/repos/${REPO}/git/refs`],
    ['a query other than recursive=1', `/repos/${REPO}/git/refs?per_page=1&x=y`],
    ['an encoded slash', `/repos/${REPO}/git/refs%2F..%2F..%2Fpulls`],
  ])('refuses %s', (_why, path) => {
    expect(() => gitDataUrl(path, REPO)).toThrow(/Refused a call outside/);
  });
});

describe('ghFetchCaller', () => {
  it('sends the token only in the Authorization header, follows no redirect, and parses JSON', async () => {
    const { impl, calls } = fakeFetch(() => Response.json({ sha: 'x' }));
    const gh = ghFetchCaller({ token: TOKEN, repo: REPO, fetchImpl: impl });
    await expect(gh('POST', `/repos/${REPO}/git/blobs`, { content: 'a' })).resolves.toEqual({
      sha: 'x',
    });
    const init = calls[0]?.init;
    expect(init?.method).toBe('POST');
    expect(init?.redirect).toBe('error');
    expect(init?.signal).toBeInstanceOf(AbortSignal);
    expect((init?.headers as Record<string, string>).Authorization).toBe(`Bearer ${TOKEN}`);
    expect(calls[0]?.url).not.toContain(TOKEN);
    expect(String(init?.body)).not.toContain(TOKEN);
  });

  it('makes no request for a refused path or method', async () => {
    const { impl, calls } = fakeFetch(() => Response.json({}));
    const gh = ghFetchCaller({ token: TOKEN, repo: REPO, fetchImpl: impl });
    await expect(gh('GET', `/repos/${REPO}/git/%2e%2e/%2e%2e/pulls`)).rejects.toThrow(/Refused/);
    await expect(gh('DELETE' as 'GET', `/repos/${REPO}/git/refs/heads/x`)).rejects.toThrow(
      /Refused method/
    );
    expect(calls).toEqual([]);
  });

  it('names the status and path of a refusal, never the token or the body', async () => {
    const { impl } = fakeFetch(
      () => new Response(JSON.stringify({ message: `echo ${TOKEN}` }), { status: 422 })
    );
    const gh = ghFetchCaller({ token: TOKEN, repo: REPO, fetchImpl: impl });
    await expect(gh('POST', `/repos/${REPO}/git/refs`, { ref: 'r' })).rejects.toThrow(
      new RegExp(`^GitHub answered 422 to POST /repos/${REPO}/git/refs\\.$`)
    );
  });

  it('names only what failed when the request itself fails', async () => {
    const { impl } = fakeFetch(() => {
      throw new TypeError(`connect failed Authorization: Bearer ${TOKEN}`);
    });
    const gh = ghFetchCaller({ token: TOKEN, repo: REPO, fetchImpl: impl });
    const failed = gh('GET', `/repos/${REPO}/git/commits/a`);
    await expect(failed).rejects.toThrow(/did not complete \(TypeError\)/);
    await expect(failed).rejects.not.toThrow(TOKEN);
  });

  it('refuses an empty token', () => {
    expect(() => ghFetchCaller({ token: '', repo: REPO })).toThrow(/GH_TOKEN is empty/);
  });
});

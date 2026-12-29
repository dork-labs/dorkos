/**
 * A web page whose site refuses to be framed is refused before it reaches a
 * canvas (DOR-5749), and nothing else is: a canvas tab that would only ever be
 * blank becomes a sentence the agent reads, with the way that works.
 *
 * The site's answer is the edge, so each case hands its own probe.
 *
 * @vitest-environment node
 */
import { describe, it, expect, vi } from 'vitest';
import { isPublicAddress, pageRefusesEmbedding, refusesFraming } from '../embed-check.js';

/** The headers a framing decision reads. */
type FramingHeaders = Parameters<typeof refusesFraming>[0];

/** A probe that answers these headers, and records what it was asked. */
function answering(headers: FramingHeaders | null) {
  return vi.fn(async () => headers);
}

describe('refusesFraming', () => {
  it('refuses what a private published page sends', () => {
    expect(
      refusesFraming({
        'x-frame-options': 'DENY',
        'content-security-policy': "default-src 'none'; frame-ancestors 'none'; sandbox",
      })
    ).toBe(true);
  });

  it("refuses SAMEORIGIN and frame-ancestors 'self': the canvas is never the site's origin", () => {
    expect(refusesFraming({ 'x-frame-options': 'sameorigin' })).toBe(true);
    expect(refusesFraming({ 'content-security-policy': "frame-ancestors 'self'" })).toBe(true);
  });

  it('lets through a page that names other ancestors, or says nothing', () => {
    expect(refusesFraming({})).toBe(false);
    expect(
      refusesFraming({ 'content-security-policy': "frame-ancestors 'self' https://app.example" })
    ).toBe(false);
    expect(refusesFraming({ 'content-security-policy': "default-src 'self'" })).toBe(false);
  });
});

describe('pageRefusesEmbedding', () => {
  it('asks a public https page once and refuses on a framing refusal', async () => {
    const probe = answering({ 'x-frame-options': 'DENY' });
    expect(await pageRefusesEmbedding('https://page.example/', probe)).toBe(true);
    expect(probe).toHaveBeenCalledTimes(1);
  });

  it('lets the page through when the site cannot be asked', async () => {
    expect(await pageRefusesEmbedding('https://slow.example/', answering(null))).toBe(false);
  });

  it('never asks plain http, an address literal, a URL with a login, or a local path', async () => {
    const probe = answering({ 'x-frame-options': 'DENY' });
    for (const raw of [
      'http://page.example/',
      'https://127.0.0.1/',
      'https://[::1]/',
      'https://user:pw@page.example/',
      'status.html',
      `/api/rooms/R/canvas/media/${'a'.repeat(16)}-${'b'.repeat(64)}.html`,
    ]) {
      expect(await pageRefusesEmbedding(raw, probe)).toBe(false);
    }
    expect(probe).not.toHaveBeenCalled();
  });
});

describe('isPublicAddress', () => {
  it('counts only ordinary public addresses', () => {
    expect(isPublicAddress('93.184.216.34')).toBe(true);
    expect(isPublicAddress('2606:4700::1111')).toBe(true);
    for (const address of [
      '127.0.0.1',
      '10.1.2.3',
      '172.16.0.1',
      '192.168.1.1',
      '169.254.169.254',
      '100.64.0.1',
      '::1',
      'fe80::1',
      'fd00::1',
      '::ffff:93.184.216.34',
      '2002:7f00:1::1',
      '2001:0:4136:e378::1',
      'not-an-address',
    ]) {
      expect(isPublicAddress(address)).toBe(false);
    }
  });
});

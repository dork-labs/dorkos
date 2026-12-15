import { describe, expect, it } from 'vitest';
import { normalizeConnectorEventContent } from '../event-content.js';
import type { ConnectorEventDefinition } from '../connector-event-schemas.js';

// Every value here is made up. Each secret-looking one carries `zz9` so one
// check can say none of them survived anywhere in the stored content.
const definition = { displayName: 'New email' } as ConnectorEventDefinition;
const normalize = (payload: Record<string, unknown>) => {
  const result = normalizeConnectorEventContent(definition, payload);
  if (result.version !== 2) throw new Error('expected version 2');
  return result;
};
const FAKE_JWT = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ6ejkifQ.c2lnbmF0dXJleno5';
const FAKE_AWS_KEY = 'AKIAZZ9EXAMPLE000000';

describe('the event content filter never keeps a secret-looking value', () => {
  it('drops each key that names a secret, by word part or whole word', () => {
    // Fails if any of these key names is kept.
    const result = normalize({
      key: 'zz9-a',
      jwt: 'zz9-b',
      otp: 'zz9-c',
      passcode: 'zz9-d',
      verification_code: 'zz9-e',
      aws_access_key_id: 'zz9-f',
      apiKey: 'zz9-g',
      code: 'zz9-h',
      pin: 'zz9-i',
      AccessKey: 'zz9-j',
      secretKey: 'zz9-k',
      login_pin: 'zz9-l',
      'X-Goog-Key': 'zz9-m',
      sig: 'zz9-n',
    });
    expect(result.fields).toEqual({});
    expect(JSON.stringify(result)).not.toContain('zz9');
  });

  it('keeps harmless keys that only contain a secret word inside another word', () => {
    // Fails if `key`, `code`, `pin` or `auth` match inside a word.
    const kept = {
      author: 'A. Person',
      keyword: 'launch',
      monkey: 'yes',
      zipcode: '00000',
      pinned: true,
      spinner: 'on',
      shipping: 'ground',
      subject_line: 'Hello',
      title_case: 'Hi There',
      encoding: 'utf-8',
      barcode: 'n/a',
    };
    expect(normalize(kept).fields).toEqual(kept);
  });

  it('redacts secret query parameters in a URL and keeps the rest, in text and fields', () => {
    // Fails if the text line copies the URL raw, or a field keeps the token.
    const url = 'https://example.test/cb?access_token=zz9abc&page=2&code=zz9def#id_token=zz9ghi';
    const result = normalize({ url, nested: { link: `see ${url} now` } });
    expect(result.text).toBe(
      'url: https://example.test/cb?access_token=[redacted]&page=2&code=[redacted]#id_token=[redacted]'
    );
    expect(result.fields['nested.link']).toBe(
      'see https://example.test/cb?access_token=[redacted]&page=2&code=[redacted]#id_token=[redacted] now'
    );
    expect(JSON.stringify(result)).not.toContain('zz9');
  });

  it('redacts a Bearer or Basic value, as an object header and as name/value pairs', () => {
    // Fails if a header kept under an innocent key, or as array pairs, survives.
    const result = normalize({
      request: {
        headers: { 'X-Forward': 'Bearer zz9token', Proxy: 'Basic enp5OnBhc3M=' },
        rawHeaders: [
          ['Authorization', 'Bearer zz9pair'],
          ['X-Api-Key', 'zz9plainkey'],
          ['Accept', 'text/plain'],
        ],
        headerList: [
          { name: 'Authorization', value: 'zz9object' },
          { name: 'Accept', value: 'text/html' },
        ],
      },
    });
    expect(result.fields).toEqual({
      'request.headerList.1.name': 'Accept',
      'request.headerList.1.value': 'text/html',
      'request.headers.Proxy': 'Basic [redacted]',
      'request.headers.X-Forward': 'Bearer [redacted]',
      'request.rawHeaders.2.0': 'Accept',
      'request.rawHeaders.2.1': 'text/plain',
    });
    expect(JSON.stringify(result)).not.toContain('zz9');
  });

  it('redacts token-shaped values under harmless keys, in text and fields', () => {
    // Fails if a JWT, an AWS key or a Bearer line inside a body is kept.
    const body = `Use ${FAKE_JWT} with ${FAKE_AWS_KEY}.\nAuthorization: Basic zz9\nor bearer zz9inbody00.`;
    const result = normalize({ body, data: { blob: FAKE_JWT, id: FAKE_AWS_KEY } });
    expect(result.text).toBe(
      'body: Use [redacted] with [redacted].\nAuthorization: [redacted]\nor bearer [redacted]'
    );
    expect(result.fields).toEqual({ 'data.blob': '[redacted]', 'data.id': '[redacted]' });
    expect(JSON.stringify(result)).not.toContain('zz9');
    expect(JSON.stringify(result)).not.toContain('AKIA');
  });

  it('closes the ways around the filter: pair shapes, bare parameters, hidden characters, long keys', () => {
    // Fails if any shape below lets a made-up secret through.
    const result = normalize({
      body: `token ${FAKE_JWT.replace('.', '​.')}`,
      pairs: {
        keyed: [{ key: 'X-Api-Key', value: 'zz9-a' }],
        cased: { Name: 'Authorization', Value: 'zz9-b' },
        flat: ['X-Api-Key', 'zz9-c', 'Accept', 'text/plain'],
      },
      form: 'access_token=zz9-d&scope=repo',
      app: 'myapp://cb#access_token=zz9-e',
      path: '/cb?code=zz9-f',
      wrapped: 'https://example.test/go?next=https%3A%2F%2Fa.test%2Fcb%3Faccess_token%3Dzz9g',
      glued: `aws_${FAKE_AWS_KEY}`,
      [`${'a'.repeat(200)}_password`]: 'zz9-h',
    });
    expect(result.fields).toEqual({
      app: 'myapp://cb#access_token=[redacted]',
      form: 'access_token=[redacted]&scope=repo',
      glued: 'aws_[redacted]',
      path: '/cb?code=[redacted]',
      'pairs.flat.2': 'Accept',
      'pairs.flat.3': 'text/plain',
      'pairs.flat.0': 'X-Api-Key',
      wrapped: 'https://example.test/go?next=[redacted]',
    });
    expect(result.text).toBe('body: token [redacted]');
    expect(JSON.stringify(result)).not.toContain('zz9');
  });

  it('leaves everyday words after Bearer and Basic alone', () => {
    // Fails if a plain-English subject is redacted as a credential.
    const result = normalize({ subject: 'Basic Questions', note: 'Bearer of this letter' });
    expect(result.text).toBe('subject: Basic Questions');
    expect(result.fields).toEqual({ note: 'Bearer of this letter' });
  });

  it('keeps a real-shaped email once: in the text, not again in the fields', () => {
    // Fails if the subject and body are stored twice.
    const result = normalize({
      subject: 'Lunch on Friday?',
      body: 'Basic plan is fine. See https://example.test/menu?page=2',
      messageId: 'msg-0001',
      labelIds: ['INBOX', 'UNREAD'],
      sender: 'someone@example.test',
    });
    expect(result.text).toBe(
      'subject: Lunch on Friday?\nbody: Basic plan is fine. See https://example.test/menu?page=2'
    );
    expect(result.fields).toEqual({
      'labelIds.0': 'INBOX',
      'labelIds.1': 'UNREAD',
      messageId: 'msg-0001',
      sender: 'someone@example.test',
    });
  });

  it('filters a provider-shaped webhook payload end to end', () => {
    // Fails if any secret key, the URL token or the Bearer pair survives, or a
    // harmless field (the author, the trace header) is dropped with them.
    const result = normalize({
      key: 'sk_live_FAKE123',
      jwt: 'eyJhbGciOiJIUzI1NiJ9.FAKE.FAKE',
      otp: '123456',
      passcode: '4242',
      verification_code: '987654',
      aws_access_key_id: 'AKIAFAKEFAKEFAKE',
      hook: { url: 'https://hooks.example.test/x?access_token=FAKE_TOKEN&id=7' },
      headers: [
        ['Authorization', 'Bearer FAKE_BEARER'],
        ['X-Trace', 'ok'],
      ],
      issue: { title: 'Broken sign-in', author: 'octo', author_association: 'MEMBER' },
    });
    expect(result.fields).toEqual({
      'headers.1.0': 'X-Trace',
      'headers.1.1': 'ok',
      'hook.url': 'https://hooks.example.test/x?access_token=[redacted]&id=7',
      'issue.author': 'octo',
      'issue.author_association': 'MEMBER',
      'issue.title': 'Broken sign-in',
    });
    expect(JSON.stringify(result)).not.toContain('FAKE');
  });
});

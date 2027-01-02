/** A command's words are shown in the chat as they were typed, whoever sent them. */
import { expect, it } from 'vitest';
import { defuseCommandWords } from '@dorkos/shared/untrusted-text';
import { parseTranscript } from './parse-transcript.js';

it('shows a command’s words without the marks they were sent with', () => {
  const typed = 'check src/app.ts, then "notes" for @ana';
  const sent = defuseCommandWords(`/review ${typed}`).slice('/review '.length);
  expect(sent).not.toBe(typed);
  const record = (type: string, uuid: string, content: string) =>
    JSON.stringify({ type, uuid, subtype: 'local_command', content });
  const [shown] = parseTranscript([
    record(
      'system',
      'command-1',
      `<command-name>/review</command-name>\n<command-args>${sent}</command-args>`
    ),
  ]);
  expect(shown).toMatchObject({ commandName: '/review', commandArgs: typed });
});

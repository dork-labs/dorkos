/**
 * A moved chat's summary can be built from an OpenCode chat (spec
 * `chat-continues-on-another-runtime` §8): OpenCode's own history, as its
 * mapper reads it through the SDK with no turn, carries the words and the
 * tool steps the summary keeps. Codex's proof sits with its history test
 * (`codex-runtime.test.ts`); Claude Code's with the summary's own tests.
 */
import { describe, expect, it } from 'vitest';
import { OpenCodeSessionMapper } from '../../../runtimes/opencode/sessions/session-mapper.js';
import {
  DORKOS_ID,
  PROJECT_DIR,
  assistantMessage,
  createMockClient,
  createProvider,
  ocSession,
  textPart,
  toolPart,
  userMessage,
} from '../../../runtimes/opencode/__tests__/session-mapper/session-mapper.fixtures.js';
import { extractTranscriptFacts } from '../carry-over-summary.js';
import { summaryReadsHistoryOf } from '../chat-history-source.js';

describe('the summary’s history sources', () => {
  it('builds an OpenCode chat’s summary facts from its own stored history', async () => {
    // Purpose: fails if OpenCode's history reaches the summary empty (text
    // kept only in parts, or tool steps without names).
    // The client can list, create, get and read messages only: a prompt (a
    // turn on the old runtime) would throw here.
    const client = createMockClient();
    client.session.create.mockResolvedValue({ data: ocSession({ id: 'ses_moved' }) });
    client.session.messages.mockResolvedValue({
      data: [
        { info: userMessage(), parts: [textPart('Add dark mode to the settings page')] },
        {
          info: assistantMessage(),
          parts: [
            textPart('Editing the theme file.'),
            toolPart({
              status: 'completed',
              input: { command: 'pnpm test' },
              output: 'ok',
              title: 'pnpm test',
              metadata: {},
              time: { start: 1, end: 2 },
            }),
          ],
        },
      ],
    });
    const mapper = new OpenCodeSessionMapper(createProvider(client));
    await mapper.ensureSession(DORKOS_ID, { cwd: PROJECT_DIR });

    const facts = extractTranscriptFacts(await mapper.getMessageHistory(PROJECT_DIR, DORKOS_ID));

    expect(summaryReadsHistoryOf('opencode')).toBe(true);
    expect(facts.firstUserMessage).toBe('Add dark mode to the settings page');
    expect(facts.recentMessages.at(-1)).toEqual({
      role: 'assistant',
      text: 'Editing the theme file.',
    });
    expect(facts.lastToolStep).toEqual({ name: 'bash', target: 'pnpm test' });
  });
});

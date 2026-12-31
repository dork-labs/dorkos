/**
 * Runtime capabilities for images attached to messages or returned by tools.
 *
 * @module test-utils/runtime-capability-media
 */
import type { MatrixCell, RuntimeCapability } from './runtime-capability-types.js';

/** Shared offline checks for Claude Code image input and Plan mode. */
export const CLAUDE_CLI_PROBE =
  '[offline CLI test](../../apps/server/src/services/runtimes/claude-code/messaging/__tests__/capability-probes.binary.test.ts)';

/** Image input and the tool images stored by the configured server. */
export const MEDIA_CAPABILITIES: readonly RuntimeCapability[] = [
  {
    id: 'RT-MEDIA-01',
    group: 'MEDIA',
    title: 'Attach images to a message',
    expected: 'Images the person attaches reach the agent with the message.',
    cells: {
      'claude-code': {
        status: 'partial',
        reason: `In an ${CLAUDE_CLI_PROBE}, Claude Code reads a saved PNG from the message and returns its exact bytes to a scripted model. The upload and delivery to a live model remain unverified.`,
      },
      codex: {
        status: 'partial',
        reason:
          'In an [offline Linux ARM64 test](../../apps/e2e/codex-native/image-input.ts), the uploaded PNG reached a scripted local model with its original pixels. Delivery to a live model remains unverified.',
      },
      opencode: {
        status: 'partial',
        reason:
          'In an [offline Linux x64 test](../../apps/e2e/opencode-native/image-input.ts), OpenCode read the uploaded PNG from its saved path and sent the original pixels to a scripted local model. Live models and other image formats remain unverified.',
      },
      doe: { status: 'not-supported', reason: 'Images cannot be attached to Doe messages yet.' },
      'test-mode': { status: 'n/a', reason: 'Test mode has no backend to receive images.' },
    },
  },
  {
    id: 'RT-MEDIA-02',
    group: 'MEDIA',
    title: 'Show pictures returned by tools',
    expected:
      'A picture returned by an agent’s tool reaches the chat as a stored attachment announced by URL.',
    flag: { label: "mediaOutput !== 'none'", read: (caps) => caps.mediaOutput !== 'none' },
    cells: {
      'claude-code': {
        status: 'supported',
        evidence: ['U'],
        references: [
          {
            tier: 'U',
            file: 'apps/server/src/services/runtimes/claude-code/sessions/__tests__/pump-turn-stream-media.test.ts',
            title: 'announces the image by URL, with the bytes already on disk',
          },
        ],
      },
      codex: {
        status: 'supported',
        evidence: ['U'],
        references: [
          {
            tier: 'U',
            file: 'apps/server/src/services/runtimes/codex/app-server/__tests__/notification-mapper.test.ts',
            title: 'records an MCP image for the runtime to store',
          },
          {
            tier: 'U',
            file: 'apps/server/src/services/runtimes/codex/__tests__/media-capture.test.ts',
            title: 'announces the image by URL, with the bytes already on disk',
          },
        ],
      },
      opencode: {
        status: 'supported',
        evidence: ['U'],
        references: [
          {
            tier: 'U',
            file: 'apps/server/src/services/runtimes/opencode/__tests__/media-capture.test.ts',
            title: 'stores the bytes and announces them by URL',
          },
          {
            tier: 'U',
            file: 'apps/server/src/services/runtimes/opencode/__tests__/media-capture.test.ts',
            title: 'writes bytes that are actually the image, not a placeholder',
          },
        ],
      },
      doe: { status: 'not-supported', reason: 'DorkOS does not expose this feature.' },
      'test-mode': { status: 'n/a', reason: 'Test mode does not produce tool images.' },
    },
  },
];

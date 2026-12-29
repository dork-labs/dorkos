/**
 * What a chat route answers when finding the chat's runtime fails: the `/api` chain's own status,
 * code and sentence (`middleware/error-handler.ts`), on every route that looks one up. The mount
 * sends a rebuilt refusal only under a status its capability declares, so a route that declares
 * one status too few would answer `403 forbidden` in its place.
 */
import { describe, expect, it } from 'vitest';

import { errorReply } from '../../../../../middleware/error-handler.js';
import {
  AmbiguousSessionError,
  SessionDiscoveryUnavailableError,
} from '../../../../session/resolution/session-lookup-error.js';
import { declaredRefusal } from '../../../capabilities/declarations/refusal-sentences.js';
import { RuntimeNotRegisteredError } from '../../../runtime-registry.js';
import { answerAskCapability } from '../../chat-turns/answer-ask-capability.js';
import { runCommandIntentCapability } from '../../chat-turns/command-intent-capability.js';
import { sendMessageCapability } from '../../chat-turns/send-message-capability.js';
import { sendWidgetActionCapability } from '../../chat-turns/widget-action-capability.js';
import { markChatOpenedCapability } from '../chat-opened-capability.js';
import { chatProblemError } from '../chat-problem-refusal.js';
import { updateChatCapability } from '../chat-settings-capability.js';

const LOOKUP_FAILURES = [
  [503, 'runtime_not_available', new RuntimeNotRegisteredError('made-up-runtime', 'chat-1')],
  [503, 'temporarily_unavailable', new SessionDiscoveryUnavailableError('made-up-runtime')],
  [409, 'conflict', new AmbiguousSessionError()],
] as const;

describe.each([
  answerAskCapability,
  runCommandIntentCapability,
  sendMessageCapability,
  sendWidgetActionCapability,
  markChatOpenedCapability,
  updateChatCapability,
])('$id, when its chat can’t be looked up', (capability) => {
  it.each(LOOKUP_FAILURES)('answers %i %s, with the sentence', (status, code, failure) => {
    const { body } = errorReply(failure);
    const sent = declaredRefusal(capability, chatProblemError(body).payload, {});
    expect(sent).toMatchObject({ status, code, detail: body.detail });
  });
});

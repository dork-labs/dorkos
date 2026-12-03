/**
 * @vitest-environment node
 *
 * What a phone hears when the send path refused its message: a true, plain
 * line for each refusal it can act on, never the launch's own sentence.
 */
import { describe, expect, it } from 'vitest';
import { relayLaunchRefusal } from '../relay-errors.js';

describe('relayLaunchRefusal', () => {
  it.each([
    ['agent_paused', 'This agent is paused.'],
    ['account_not_allowed', "This chat's account can't work in this project."],
    ['account_out', "This chat's account is out of usage for now."],
    ['chat_busy', 'This computer could not start that chat.'],
  ] as const)('answers %s as a refusal that says so', (reason, message) => {
    expect(relayLaunchRefusal(reason)).toEqual({ status: 409, code: 'refused', message });
  });
});

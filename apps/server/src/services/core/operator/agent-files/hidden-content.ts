/**
 * Whether an approval card could show a text exactly as it is written. The two
 * operator actions that write a file an agent runs by (`update_agent_config`,
 * `update_agent_boundaries`) refuse one it could not, before any card.
 *
 * @module services/core/operator/agent-files/hidden-content
 */
import { hasHiddenCardCharacters, redactSecretsInText } from '@dorkos/shared/approval-text';

/**
 * Whether a card would hide part of `content`: a token-shaped run, or an
 * invisible or direction-changing character. Package cards follow the same rule
 * (`cannotAllowCard`). Line breaks and tabs are fine.
 *
 * @param content - The text a call would write.
 */
export function cardWouldHide(content: string): boolean {
  return (
    redactSecretsInText(content) !== content ||
    hasHiddenCardCharacters(content.replace(/[\n\t]/g, ''))
  );
}

/** What an agent reads when its boundaries text can't be shown to a person as written. */
const HIDDEN_BOUNDARIES_REFUSAL =
  'The card would hide part of this text: a long hex or token-shaped run, or an invisible ' +
  'character. Write it out plainly so a person can read all of it.';

/**
 * Why an `update_agent_boundaries` call is refused for its text, or `null`.
 *
 * @param nopeContent - The replacement NOPE.md body, as the call carries it.
 */
export function boundariesContentProblem(nopeContent: unknown): string | null {
  return typeof nopeContent === 'string' && cardWouldHide(nopeContent)
    ? HIDDEN_BOUNDARIES_REFUSAL
    : null;
}

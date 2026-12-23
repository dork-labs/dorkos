import { BrowserHandoffCard } from '@/layers/features/browser-handoff';
import { SessionWakesLine } from './SessionWakesLine';

/**
 * The chat's own lines above the composer's input: a browser the person was
 * asked to hand back, and what the chat waits on (spec `one-wake-and-watchers`
 * §8.2). Each draws nothing when it has nothing to say.
 *
 * Kept out of `SessionComposer.tsx`, which stays under the size rule.
 *
 * @param props - The chat.
 */
export function ComposerChatLines({ sessionId }: { sessionId: string }) {
  return (
    <>
      <BrowserHandoffCard sessionId={sessionId} />
      <SessionWakesLine sessionId={sessionId} />
    </>
  );
}

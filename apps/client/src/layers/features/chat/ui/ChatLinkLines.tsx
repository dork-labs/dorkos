/**
 * Where a chat came from and where it went, when it was continued on another
 * runtime (ADR `261130-135004`): "Continued from Codex" on the new chat and
 * "Continued on Claude Code" on the old one, each a link to the other chat.
 * Session adornments, never messages, and never sent to the model.
 *
 * @module features/chat/ui/ChatLinkLines
 */
import { useNavigate } from '@tanstack/react-router';
import { getRuntimeDescriptor } from '@/layers/entities/runtime';
import { useChatLinks } from '@/layers/entities/session';
import { toSession } from '@/layers/shared/lib';
import { BirthCertificate } from './BirthCertificate';

const LINE = 'text-muted-foreground mx-auto max-w-prose px-4 pt-3 pb-1 text-center text-xs';
const LINK =
  'text-foreground focus-visible:ring-ring rounded-sm font-medium underline-offset-2 hover:underline focus-visible:ring-2 focus-visible:outline-none';

/**
 * The "Continued from" and "Continued on" lines for a chat, or nothing.
 *
 * @param props.sessionId - The chat, or null for none.
 */
export function ChatLinkLines({ sessionId }: { sessionId: string | null }) {
  const navigate = useNavigate();
  const { data } = useChatLinks(sessionId);
  const from = data?.continuedFrom;
  const on = data?.continuedOn;
  const open = (session: string) => void navigate(toSession({ session }));
  return (
    <>
      {from && (
        <p data-testid="continued-from-line" className={LINE}>
          {from.gone ? (
            <>Continued from a chat on {getRuntimeDescriptor(from.runtime).label} that’s gone</>
          ) : (
            <>
              Continued from{' '}
              <button type="button" className={LINK} onClick={() => open(from.sessionId)}>
                {getRuntimeDescriptor(from.runtime).label}
              </button>
            </>
          )}
        </p>
      )}
      {on && (
        <p data-testid="continued-on-line" className={LINE}>
          Continued on{' '}
          <button type="button" className={LINK} onClick={() => open(on.sessionId)}>
            {getRuntimeDescriptor(on.runtime).label}
          </button>
          {on.more > 0 && <>, and {on.more} more</>}
        </p>
      )}
    </>
  );
}

/**
 * A session's origin lines, at the top of its transcript: where it was
 * continued from or on, then the birth certificate when it has one.
 *
 * @param props.sessionId - The chat, or null for none.
 */
export function SessionOriginLines({ sessionId }: { sessionId: string | null }) {
  return (
    <>
      <ChatLinkLines sessionId={sessionId} />
      <BirthCertificate sessionId={sessionId} />
    </>
  );
}

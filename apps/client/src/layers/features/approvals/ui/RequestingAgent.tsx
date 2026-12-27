import type { ApprovalOrigin } from '@dorkos/shared/approval-schemas';
import { useBuddyNickname, useBuddyNicknameAtPath } from '@/layers/entities/mesh';
import { cn, hashToHslColor, initialOf } from '@/layers/shared/lib';
import { IdentityAvatar, type IdentityAvatarProps } from '@/layers/shared/ui';
import { agentLabelFrom } from '../lib/agent-label';

export interface RequestingAgentProps {
  /**
   * Who asked — an agent path, a display name, or whatever label the request
   * carried. Absent when the requester presented no identity.
   */
  requestedBy?: string;
  /**
   * Whether DorkOS actually knows WHICH agent asked — the same bit
   * `ApprovalCard` reads to decide whether to offer a standing grant
   * (`PendingApproval.hasAgentPath`, `@dorkos/shared/approval-schemas`).
   *
   * `requestedBy` is only a display LABEL, and the trap the schema's own
   * TSDoc names is exactly this component's: some raise paths set
   * `requestedBy` on approvals that carry no agent path at all, so
   * a card can show a label with nothing behind it. Required rather than
   * optional for the same reason the schema field is — an absent boolean
   * would default to "agent" by accident, which is the wrong side to fail on.
   */
  hasAgentPath: boolean;
  /**
   * Which surface the request arrived over, when nothing named the caller.
   *
   * Only ever present alongside an absent `requestedBy` — the server withholds
   * it once a caller is named, so the two can never contradict each other here.
   */
  origin?: ApprovalOrigin;
  /**
   * Whether the CALLER knows an agent asked, even though nothing named which.
   *
   * A narrower fact than `hasAgentPath`, and the two are not the same question.
   * The schedule-approval card reaches this component only on the branch where
   * an agent proposed the schedule — DorkOS itself and a file on disk are both
   * handled before it — so there it knows the asker was an agent while holding
   * no path to say which one. An approvals card knows no such thing: a request
   * with no identity may equally be a person on the CLI.
   */
  attributedToAgent?: boolean;
  /**
   * The asker's display name, when the caller has it ("DorkBot"). Shown in
   * place of the label `requestedBy` yields, which for an agent path is its
   * folder name ("dorkbot"), so one card never names one agent two ways
   * (DOR-4337).
   */
  name?: string;
  /**
   * The asker's id, or its folder, as DorkOS recorded it: what its Block Buddy is
   * looked up by (DOR-5800). Never `requestedBy`, which an agent can fill with
   * another agent's name, so without either the card keeps the letter.
   */
  agentId?: string;
  agentPath?: string;
  /**
   * The agent computer the request came from, by the name this DorkOS
   * recorded for it (`PendingApproval.requestedVia`, DOR-5711). Absent for a
   * request made on this computer.
   */
  via?: string;
  className?: string;
}

/**
 * What an unattributed request can honestly be said to be.
 *
 * In-session identity is STRUCTURAL: it resolves only when the session's
 * working directory is a registered agent's home with a live token. An ordinary
 * session in an ordinary project folder therefore has no identity, and that is
 * correct rather than broken — but "Requested without an agent identity"
 * describes it as if the request came from nowhere, when the surface it arrived
 * over is known exactly. These say the known thing instead.
 */
const ORIGIN_LABEL: Record<ApprovalOrigin, string> = {
  session: 'Asked from a chat on this computer',
  'external-mcp': 'Asked by an app connected to DorkOS',
};

/**
 * The fallback when nothing at all is known about the asker.
 *
 * Plain on purpose. The sentence this replaced — "Requested without an agent
 * identity" — is internal vocabulary: "agent identity" is a thing in the code,
 * not a thing a person has a picture of. This says the same fact in words
 * somebody reads once.
 *
 * It is a stronger claim than the old wording, which is why it is not the only
 * fallback. On a card that DOES know an agent asked, saying DorkOS does not know
 * who asked would contradict the card's own next line — see
 * {@link AGENT_UNNAMED_LABEL}.
 */
const UNKNOWN_ORIGIN_LABEL = 'DorkOS doesn’t know who asked';

/**
 * The fallback when an agent asked and nothing recorded which one.
 *
 * The schedule-approval card's case: it reaches this component only on the
 * agent-proposed branch, so "we don't know who asked" would be false there and
 * would sit directly above that card's own "Proposed by an agent". Naming what
 * is known, and only that, is the same rule the origin labels follow.
 */
const AGENT_UNNAMED_LABEL = 'An agent asked. DorkOS can’t tell which.';

/**
 * What to say about an asker nothing named.
 *
 * Most specific true thing wins: that it WAS an agent beats which surface it
 * came over, and either beats admitting nothing. Every rung says only what is
 * known — the point of the whole ladder is that no rung overstates.
 *
 * @param attributedToAgent - Whether the caller knows an agent asked.
 * @param origin - Which surface the request arrived over, when known.
 * @returns The sentence to render.
 */
function unnamedAskerLabel(attributedToAgent: boolean, origin?: ApprovalOrigin): string {
  if (attributedToAgent) return AGENT_UNNAMED_LABEL;
  if (origin) return ORIGIN_LABEL[origin];
  return UNKNOWN_ORIGIN_LABEL;
}

/** The asker's mark, at the size the approvals row is built around. */
function AskerFace(props: Pick<IdentityAvatarProps, 'color' | 'fallback' | 'kind' | 'nickname'>) {
  return <IdentityAvatar data-slot="requesting-agent-avatar" aria-hidden size="xs" {...props} />;
}

/** The mark of an agent DorkOS placed, which can wear its Block Buddy. */
function PlacedAgentFace({
  agentId,
  agentPath,
  ...face
}: Parameters<typeof AskerFace>[0] & Pick<RequestingAgentProps, 'agentId' | 'agentPath'>) {
  const byId = useBuddyNickname(agentId);
  const atPath = useBuddyNicknameAtPath(agentPath);
  return <AskerFace {...face} nickname={byId ?? atPath} />;
}

/**
 * The mark and name of whoever asked for approval.
 *
 * Same visual language as an author in the message list: a letter avatar
 * hashed from the requester's own identity, so one agent always reads as the
 * same color everywhere in the cockpit. `kind="agent"` draws the square,
 * filled, Bot-badged disc every other agent surface draws — but only when
 * `hasAgentPath` confirms there IS one (spec `identity-consistency` W1.3).
 * A `requestedBy` label with no agent path behind it (a template or
 * workspace card) draws the plain, undeclared circle instead: a label
 * without a path is not evidence of an agent, and drawing one anyway would
 * put a person's or the system's request under a Bot mark it never earned.
 * An unattributed request — a person on the CLI, an external MCP client with
 * no agent token — says so plainly rather than inventing an identity at all.
 * Plainly, but not vaguely: when the request's SURFACE is known it says that,
 * because "we do not know who" and "we do not know anything" are different
 * sentences and only the first one is true (DOR-1929).
 */
export function RequestingAgent({
  requestedBy,
  hasAgentPath,
  origin,
  attributedToAgent,
  name,
  agentId,
  agentPath,
  via,
  className,
}: RequestingAgentProps) {
  if (!requestedBy) {
    // A computer is the most specific true thing an unnamed card can say.
    const said = via ? `Asked from ${via}` : unnamedAskerLabel(attributedToAgent === true, origin);
    return (
      <span
        title={via ? said : undefined}
        className={cn('text-muted-foreground text-xs', via && 'min-w-0 truncate', className)}
      >
        {said}
      </span>
    );
  }

  const label = name ?? agentLabelFrom(requestedBy);
  const face = {
    color: hashToHslColor(requestedBy),
    fallback: initialOf(label),
    kind: hasAgentPath ? ('agent' as const) : undefined,
  };

  return (
    <span className={cn('flex min-w-0 items-center gap-1.5', className)}>
      {hasAgentPath && (agentId || agentPath) ? (
        <PlacedAgentFace {...face} agentId={agentId} agentPath={agentPath} />
      ) : (
        <AskerFace {...face} />
      )}
      <span
        data-slot="requesting-agent-name"
        title={label}
        // Beside a computer the agent's name keeps its room, up to half the line.
        className={cn(
          'text-muted-foreground truncate text-xs',
          via ? 'max-w-1/2 shrink-0' : 'min-w-0'
        )}
      >
        {label}
      </span>
      {/* Cut at the end like the name; each shows whole on hover. */}
      {via && (
        <span
          data-slot="requesting-agent-computer"
          title={via}
          className="text-muted-foreground min-w-0 truncate text-xs"
        >
          on {via}
        </span>
      )}
    </span>
  );
}

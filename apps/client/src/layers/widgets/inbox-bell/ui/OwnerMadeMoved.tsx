/**
 * The Inbox notice for marked agents that moved, so their marks stopped
 * counting: one Needs you row, however many moved. One agent is answered on the
 * row; two or more open the owner-made dialog listing only them.
 *
 * @module widgets/inbox-bell/ui/OwnerMadeMoved
 */
import { UserCheck } from 'lucide-react';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import type { OwnerMadeAgent } from '@dorkos/shared/permissions';
import { AgentAvatar, resolveAgentVisual } from '@/layers/entities/agent';
import { useRegisteredAgents } from '@/layers/entities/mesh';
import { InboxDecisionRow, type InboxDecisionRowProps } from '@/layers/features/inbox';
import {
  OWNER_MADE_MOVED_CHOOSE,
  OWNER_MADE_MOVED_LEAVE,
  OWNER_MADE_MOVED_LEAVE_ALL,
  OWNER_MADE_MOVED_MARK,
  OwnerMadeFolderLine,
  ownerMadeMovedBody,
  ownerMadeMovedNames,
  ownerMadeMovedTitle,
  useAnswerMovedNotice,
} from '@/layers/features/permissions';
import { useOwnerMadeDialogStore } from '../model/owner-made-dialog-store';
import { INBOX_CLOSE_MS } from './OwnerMadeQuestion';

/** Props for {@link OwnerMadeMovedItem}. */
export interface OwnerMadeMovedItemProps {
  /** The marked agents that moved, from the waiting queue. No row when empty. */
  agents: readonly OwnerMadeAgent[];
  /** Called as Choose opens the list, to close the Inbox. */
  onChoose: () => void;
}

/**
 * The Needs you row. One moved agent: its face, where it is now, and Mark again
 * or Leave it on the row. Two or more: Choose opens the list, Leave them leaves
 * every one. The row fades out over 150ms once answered, at once under reduced
 * motion; another agent moving meanwhile only changes the count.
 *
 * @param props - See {@link OwnerMadeMovedItemProps}.
 */
export function OwnerMadeMovedItem({ agents, onChoose }: OwnerMadeMovedItemProps) {
  const show = useOwnerMadeDialogStore((state) => state.show);
  const reduced = useReducedMotion();
  const { send, isPending } = useAnswerMovedNotice();
  const { data: registry } = useRegisteredAgents();
  const one = agents.length === 1 ? agents[0] : undefined;

  let icon: InboxDecisionRowProps['icon'] = UserCheck;
  if (one) {
    const face = registry?.agents.find((entry) => entry.id === one.id);
    const visual = resolveAgentVisual({
      id: one.id,
      color: face?.color,
      icon: face?.icon,
      nickname: face?.nickname,
    });
    icon = <AgentAvatar {...visual} size="xs" badge={null} />;
  }

  const actions: InboxDecisionRowProps['actions'] = one
    ? {
        kind: 'yes-no',
        words: true,
        approveLabel: OWNER_MADE_MOVED_MARK,
        rejectLabel: OWNER_MADE_MOVED_LEAVE,
        onApprove: () => send([one], []),
        onReject: () => send([], [one]),
      }
    : {
        kind: 'yes-no',
        words: true,
        approveLabel: OWNER_MADE_MOVED_CHOOSE,
        rejectLabel: OWNER_MADE_MOVED_LEAVE_ALL,
        onApprove: () => {
          onChoose();
          // The Inbox's own sheet closes first, so two sheets never stack on a phone.
          window.setTimeout(() => show('moved'), reduced ? 0 : INBOX_CLOSE_MS);
        },
        onReject: () => send([], agents),
      };

  return (
    <AnimatePresence initial={false}>
      {agents.length > 0 && (
        <motion.div
          key="owner-made-moved"
          className="mt-2"
          data-testid="owner-made-moved"
          exit={{ opacity: 0, transition: { duration: reduced ? 0 : 0.15, ease: 'easeIn' } }}
        >
          <InboxDecisionRow
            icon={icon}
            title={ownerMadeMovedTitle(agents)}
            why={ownerMadeMovedBody(agents.length)}
            details={
              one ? (
                <OwnerMadeFolderLine folder={one.folder} />
              ) : (
                <span className="text-muted-foreground block truncate text-xs">
                  {/* A–Z, the order the list Choose agents opens shows them in. */}
                  {ownerMadeMovedNames(
                    agents
                      .map((agent) => agent.name)
                      .sort((a, b) => a.localeCompare(b, undefined, { sensitivity: 'base' }))
                  )}
                </span>
              )
            }
            actions={actions}
            pending={isPending ? 'approve' : null}
          />
        </motion.div>
      )}
    </AnimatePresence>
  );
}

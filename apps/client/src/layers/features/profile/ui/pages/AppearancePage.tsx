/**
 * Appearance — the face an agent wears and the voice it speaks in, on one page
 * (spec `profile-unification` §1.4, D4).
 *
 * A page rather than a popover because the pickers are large: eighteen colours,
 * a grid of emoji and eight personality archetypes do not belong in a panel
 * hanging off a row. Two sections, no tabs — an agent's colour and its manner
 * are the same decision made twice, and the operator arrives here having tapped
 * one thing: its face.
 *
 * @module features/profile/ui/pages/AppearancePage
 */
import { useState } from 'react';
import { seedAgentFace } from '@dorkos/shared/agent-face';
import { useBlockBuddies } from '@/layers/shared/lib';
import { IdentityAvatar, Skeleton } from '@/layers/shared/ui';
import { AvatarPickerPanel, PersonalityPicker } from '@/layers/entities/agent';
import { teamMemberFace } from '@/layers/entities/team';
import { useProfileAgent } from '../../model/use-profile-agent';
import { usePersonalityCommit } from '../../model/use-personality-commit';
import type { ProfilePageContentProps } from './types';

/** A section heading, in the quiet register the rest of the profile uses. */
function SectionLabel({ children }: { children: string }) {
  return (
    <h3 className="text-muted-foreground text-3xs font-medium tracking-wider uppercase">
      {children}
    </h3>
  );
}

/**
 * Change how an agent looks and how it talks.
 *
 * The page draws its **own** big face above the swatches, and that is what the
 * hover preview paints. The Hub previewed into a hero the picker had replaced,
 * so a colour under the cursor changed something off screen; here the thing
 * being chosen is the thing you are looking at. It is a plain `IdentityAvatar`
 * rather than `ProfileFace` on purpose — the strip above already carries the
 * shared layout id, and two discs claiming one id fight over the flight.
 */
export function AppearancePage({ member }: ProfilePageContentProps) {
  const { agent, isPending, update } = useProfileAgent(member);
  const personality = usePersonalityCommit(agent, update);
  const buddies = useBlockBuddies();
  const [preview, setPreview] = useState<string | null>(null);

  if (isPending) return <Skeleton className="h-64 w-full" />;
  if (!agent) {
    return <p className="text-muted-foreground text-sm">Couldn’t read this agent’s appearance.</p>;
  }

  const face = teamMemberFace(member);
  // The same seeded face the picker below shows on its auto swatch (DOR-949),
  // not a second derivation. This disc and that swatch are inches apart, so two
  // answers here read as two different agents on one screen — which is exactly
  // what a hashed pair did for every agent created before faces were seeded.
  const auto = seedAgentFace(agent.id);
  const color = preview ?? agent.color ?? auto.color;
  const emoji = agent.icon ?? auto.icon;
  const drawsBuddy = buddies.draws(agent.nickname);
  const traits = agent.nickname ? buddies.describe(agent.nickname) : null;

  return (
    <div className="flex flex-col gap-5" data-slot="profile-appearance">
      <div className="flex justify-center pt-1">
        <IdentityAvatar
          size={drawsBuddy ? 'hero' : 'lg'}
          kind={face.kind}
          color={color}
          emoji={emoji}
          nickname={agent.nickname}
          fallback={face.fallback}
          origin={face.origin}
        />
      </div>
      {/* The pickers below still save, but a buddy ignores both, so say so. */}
      {agent.nickname && drawsBuddy && (
        <div className="text-muted-foreground -mt-3 space-y-1 text-center text-xs text-balance">
          <p data-slot="buddy-traits">
            <span className="text-foreground font-medium">{agent.nickname}</span>
            {traits && <span className="block">{traits}</span>}
          </p>
          <p>Block Buddies draws this face. Your color and icon return when you turn it off.</p>
        </div>
      )}

      <AvatarPickerPanel agent={agent} onUpdate={update} onPreviewColor={setPreview} />

      <div className="space-y-2 border-t pt-4">
        <SectionLabel>Personality</SectionLabel>
        <PersonalityPicker
          // Manifest AND SOUL.md, saved once the sliders settle rather than on
          // every step they pass through — see `usePersonalityCommit`.
          traits={personality.traits}
          onTraitsChange={personality.onTraitsChange}
          compact
        />
      </div>
    </div>
  );
}

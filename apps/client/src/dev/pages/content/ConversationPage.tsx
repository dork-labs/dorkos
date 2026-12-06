import { PlaygroundPageLayout } from '../../PlaygroundPageLayout';
import {
  CHAT_LINK_SECTIONS,
  CONVERSATION_SECTIONS,
  IMAGE_LIGHTBOX_SECTIONS,
} from '../../playground-registry';
import { SurfacesShowcase } from '../../showcases/SurfacesShowcases';
import { MessageShowcases } from '../../showcases/MessageShowcases';
import { ImageLightboxShowcases } from '../../showcases/ImageLightboxShowcases';
import { ChatMessagingShowcases } from '../../showcases/ChatMessagingShowcases';
import { TimelineShowcase } from '../../showcases/TimelineShowcases';
import { ToolShowcases } from '../../showcases/ToolShowcases';
import { AsksShowcase } from '../../showcases/AsksShowcases';
import { ApprovalCardShowcase } from '../../showcases/ApprovalsShowcases';
import { ChipShowcases } from '../../showcases/ChipShowcases';
import {
  ComposerShowcases,
  SlashCommandListShowcase,
  QuestionPromptShowcase,
} from '../../showcases/ComposerShowcases';
import { StatusShowcases } from '../../showcases/StatusShowcases';
import { LiveLaneShowcase, LivePeekShowcase } from '../../showcases/LiveLaneShowcases';
import { StatusLineShowcases } from '../../showcases/StatusLineShowcases';
import {
  AccountItemShowcases,
  AccountPopoverShowcases,
} from '../../showcases/AccountChipShowcases';
import { ContinueOnAccountShowcases } from '../../showcases/ContinueOnAccountShowcases';
import {
  AccountLimitBannerShowcases,
  AccountLimitMarkerShowcases,
} from '../../showcases/AccountLimitShowcases';
import { ChatLinkShowcases } from '../../showcases/ChatLinkShowcases';
import { ModelPickerShowcases } from '../../showcases/ModelPickerShowcases';
import { TrustDialShowcases } from '../../showcases/TrustDialShowcases';
import { SessionInspectorShowcases } from '../../showcases/SessionInspectorShowcases';
import { MiscShowcases } from '../../showcases/MiscShowcases';

/** Conversation compound showcase page for the dev playground. */
export function ConversationPage() {
  return (
    <PlaygroundPageLayout
      title="Conversation"
      description="The Conversation compound every messaging surface composes — session, room and DM."
      sections={[...CONVERSATION_SECTIONS, ...IMAGE_LIGHTBOX_SECTIONS, ...CHAT_LINK_SECTIONS]}
    >
      <SurfacesShowcase />
      <MessageShowcases />
      <ImageLightboxShowcases />
      <ChatMessagingShowcases />
      <TimelineShowcase />
      <ToolShowcases />
      <AsksShowcase />
      <ChipShowcases />
      <ComposerShowcases />
      <SlashCommandListShowcase />
      <QuestionPromptShowcase />
      <StatusShowcases />
      <LiveLaneShowcase />
      <LivePeekShowcase />
      <StatusLineShowcases />
      <AccountItemShowcases />
      <AccountPopoverShowcases />
      <ContinueOnAccountShowcases />
      <AccountLimitBannerShowcases />
      <AccountLimitMarkerShowcases />
      <ChatLinkShowcases />
      <ModelPickerShowcases />
      <TrustDialShowcases />
      <SessionInspectorShowcases />
      <MiscShowcases />
      {/* Borrowed, not registered: Home, Inbox & Approvals owns this section's
          entry and its canonical `/dev/home-inbox#approvalcard` anchor, and
          Conversation renders it per CONVERSATION_CROSS_LISTED. At page level like IdentityPage's
          borrows, and last, because that is where the page's own TOC lists it —
          nesting it inside Asks drew a section card inside a section card and
          buried its anchor mid-section. */}
      <ApprovalCardShowcase />
    </PlaygroundPageLayout>
  );
}

import type { Metadata } from 'next';
import { Suspense } from 'react';
import { siteConfig } from '@/config/site';
import { rssFeedAlternateTypes, twitterFromOpenGraph } from '@/lib/metadata';
import {
  PresentationShell,
  StoryHero,
  FounderSection,
  MondayMorningSection,
  HowItBuiltSection,
  JustPromptsSection,
  DemoSection,
  CloseSection,
  FutureVisionSection,
  MarketingHeader,
  MarketingFooter,
  FOOTER_SOCIAL_LINKS,
} from '@/layers/features/marketing';

const storyTitle = 'The Story | DorkOS';
const storyDescription =
  'How DorkOS started: one founder, an agent team, and the bet that one person with good help can build and run a whole business.';

export const metadata: Metadata = {
  title: 'The Story',
  description: storyDescription,
  alternates: { canonical: '/story', types: rssFeedAlternateTypes },
  openGraph: {
    title: storyTitle,
    description: storyDescription,
    url: '/story',
    type: 'article',
    siteName: siteConfig.name,
  },
  twitter: twitterFromOpenGraph({ title: storyTitle, description: storyDescription }),
};

/**
 * The DorkOS origin story: the founder's personal arc from LifeOS to DorkOS. The closing
 * vision cards frame its value as the three differentiators (mini apps, built for
 * founders, ownership).
 *
 * Add ?present=true for presentation mode: full-screen snap sections + keyboard navigation.
 */
export default function StoryPage() {
  return (
    // Suspense required: PresentationShell uses useSearchParams internally
    <Suspense fallback={null}>
      <PresentationShell>
        <div data-marketing-header>
          <MarketingHeader />
        </div>

        <StoryHero />
        <FounderSection />
        <MondayMorningSection />
        <HowItBuiltSection />
        <JustPromptsSection />
        <DemoSection />
        <CloseSection />
        <FutureVisionSection />

        <div data-marketing-footer>
          <MarketingFooter email={siteConfig.contactEmail} socialLinks={FOOTER_SOCIAL_LINKS} />
        </div>
      </PresentationShell>
    </Suspense>
  );
}

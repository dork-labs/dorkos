import { createFileRoute } from '@tanstack/react-router';
import { PublishedPagesPage } from '@/layers/widgets/published-pages';
import { PublishedPagesBar } from '../app/route-headers';

export const Route = createFileRoute('/_shell/published-pages')({
  staticData: { header: PublishedPagesBar },
  component: PublishedPagesPage,
});

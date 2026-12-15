/**
 * An old `?profilePage=` (a page folded into another, like `work-queue`) opens the page that took
 * it in; this hook makes the address say so too, so the URL a person ends up on is the one this
 * build speaks (DOR-5705).
 *
 * @module features/profile/model/use-renamed-page-link
 */
import { useEffect } from 'react';
import { useInPlaceNavigate, useSafeSearch } from '@/layers/shared/model';
import { asProfilePageId } from './profile-stack';

/**
 * Rewrite a folded page's old id in `?profilePage=` to the page that took it in. `replace`, so the
 * old address is not a place Back returns to, and in place, so the session-navigation guard does
 * not read it as leaving the page (DOR-928). Mounted once at the app root.
 */
export function useRenamedProfilePageLink(): void {
  const search = useSafeSearch() as { profilePage?: string };
  const inPlaceNav = useInPlaceNavigate();
  const raw = search.profilePage;
  const page = asProfilePageId(raw);
  const renamed = raw !== undefined && page !== null && page !== raw;
  useEffect(() => {
    if (!renamed || !inPlaceNav) return;
    inPlaceNav({ search: (prev) => ({ ...prev, profilePage: page }), replace: true });
  }, [renamed, page, inPlaceNav]);
}

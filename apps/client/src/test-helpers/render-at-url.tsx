/**
 * Render a component as the page at a URL, with a real TanStack router, so a
 * test can see what a link (`?update=…`, `?profile=…`) does on page load
 * without mocking the hooks that read the search.
 *
 * @module test-helpers/render-at-url
 */
import type { ReactNode } from 'react';
import { render, type RenderResult } from '@testing-library/react';
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from '@tanstack/react-router';

/**
 * Render `ui` as the only route, opened at `url`.
 *
 * @param ui - The component under test.
 * @param url - The path and search the page opens at, e.g. `/?update=/p/flow`.
 */
export function renderAtUrl(ui: ReactNode, url: string): RenderResult {
  const routeTree = createRootRoute({ staticData: { header: null }, component: () => ui });
  const history = createMemoryHistory({ initialEntries: [url] });
  return render(<RouterProvider router={createRouter({ routeTree, history })} />);
}

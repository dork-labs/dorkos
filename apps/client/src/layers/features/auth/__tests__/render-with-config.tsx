/**
 * `@testing-library/react` with a `render` that provides the config read, for a
 * component that words the computer DorkOS runs on. It answers as a Mac, with
 * the person at it.
 */
import type { ReactNode } from 'react';
import { vi } from 'vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render as renderBare, type RenderResult } from '@testing-library/react';
import { createMockTransport } from '@dorkos/test-utils/mock-factories';
import type { ServerConfig } from '@dorkos/shared/types';
import { TransportProvider } from '@/layers/shared/model';

export { act, cleanup, screen, waitFor } from '@testing-library/react';

/** Render `ui` inside the query and transport providers; `config` overrides the answer. */
export function render(ui: ReactNode, config: Partial<ServerConfig> = {}): RenderResult {
  const transport = createMockTransport();
  vi.mocked(transport.getConfig).mockResolvedValue({
    platform: 'darwin-arm64',
    isLocalCaller: true,
    ...config,
  } as ServerConfig);
  const queryClient = new QueryClient();
  return renderBare(ui, {
    wrapper: ({ children }) => (
      <QueryClientProvider client={queryClient}>
        <TransportProvider transport={transport}>{children}</TransportProvider>
      </QueryClientProvider>
    ),
  });
}

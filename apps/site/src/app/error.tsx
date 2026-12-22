'use client';

import { useEffect } from 'react';
import { trackClientError } from '@/lib/analytics';
import { Button } from '@dork-labs/ui/button';
import { RefreshCw, Home } from 'lucide-react';
import Link from 'next/link';

export default function Error({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  useEffect(() => {
    // Log the error to an error reporting service
    console.error('Error:', error);
    // Capture error in PostHog (no-op when analytics is not configured)
    trackClientError(error, 'route');
  }, [error]);

  return (
    <div className="container-default flex min-h-[calc(100vh-4rem)] flex-col items-center justify-center py-16">
      <div className="mx-auto max-w-md space-y-6 text-center">
        <div className="space-y-2">
          <p className="text-muted-foreground/30 text-7xl font-bold">500</p>
          <h1 className="text-2xl font-semibold tracking-tight">Something went wrong</h1>
          <p className="text-muted-foreground">An unexpected error occurred. Please try again.</p>
          {error.digest && (
            <p className="text-muted-foreground font-mono text-xs">Error ID: {error.digest}</p>
          )}
        </div>

        <div className="flex flex-col gap-3 sm:flex-row sm:justify-center">
          <Button onClick={() => reset()}>
            <RefreshCw className="mr-2 size-4" />
            Try again
          </Button>
          <Button variant="secondary" asChild>
            <Link href="/">
              <Home className="mr-2 size-4" />
              Go home
            </Link>
          </Button>
        </div>
      </div>
    </div>
  );
}

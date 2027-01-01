import { useMemo } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { PROGRAM_LEVELS, type ProgramView } from '@dorkos/shared/program-schemas';
import type { Transport } from '@dorkos/shared/transport';
import { ProgramsSection } from '@/layers/features/auth';
import { TransportProvider } from '@/layers/shared/model';
import { createPlaygroundTransport } from '../playground-transport';
import { PlaygroundSection } from '../PlaygroundSection';
import { ShowcaseDemo } from '../ShowcaseDemo';
import { ShowcaseLabel } from '../ShowcaseLabel';

const DAY = 24 * 60 * 60 * 1000;

/** Made-up programs: one set to Act, two that read all chats (carried over, Full), the command line's own. */
function samplePrograms(): ProgramView[] {
  const now = Date.now();
  const base = {
    wordsTrusted: false,
    carriedOver: false,
    savedKey: false,
    enabled: true,
    expiresAt: null,
    files: false,
  };
  return [
    {
      ...base,
      programId: 'key-nightly',
      name: 'Nightly report',
      level: PROGRAM_LEVELS.Act,
      reach: 'own',
      createdAt: new Date(now - 2 * DAY).toISOString(),
    },
    {
      ...base,
      programId: 'key-sync',
      name: 'Old calendar sync',
      level: null,
      reach: 'all',
      carriedOver: true,
      files: null,
      createdAt: new Date(now - 90 * DAY).toISOString(),
    },
    {
      ...base,
      programId: 'key-full',
      name: 'Release helper',
      level: PROGRAM_LEVELS['Full autonomy'],
      reach: 'all',
      createdAt: new Date(now - 100 * DAY).toISOString(),
    },
    {
      ...base,
      programId: 'key-cli',
      name: 'This laptop',
      level: null,
      reach: 'own',
      savedKey: true,
      createdAt: new Date(now - 120 * DAY).toISOString(),
    },
  ];
}

/** The playground transport, answering the programs list and its writes in memory. */
function programsTransport(): Transport {
  const programs = samplePrograms();
  const base = createPlaygroundTransport();
  return new Proxy(base, {
    get: (target, prop, receiver) => {
      if (prop === 'listPrograms') return async () => ({ programs, nextCursor: null });
      if (prop === 'createProgram') {
        return async (input: { name: string }) => ({
          ...programs[0]!,
          programId: `key-${programs.length}`,
          name: input.name,
          level: null,
          key: 'dork_made-up-key-for-the-playground',
        });
      }
      if (prop === 'updateProgram') {
        return async (programId: string, change: Partial<ProgramView>) => {
          const at = programs.findIndex((p) => p.programId === programId);
          programs[at] = {
            ...programs[at]!,
            ...change,
            // Setting the reach is a choice: it ends "carried over", as on the server.
            ...(change.reach !== undefined ? { carriedOver: false } : {}),
          };
          return programs[at];
        };
      }
      if (prop === 'revokeProgram') return async () => undefined;
      return Reflect.get(target, prop, receiver);
    },
  });
}

/** The Programs list in Login & security, and its sheet (DOR-5313). */
export function ProgramsShowcases() {
  const client = useMemo(() => new QueryClient(), []);
  const transport = useMemo(() => programsTransport(), []);
  return (
    <PlaygroundSection
      title="Programs"
      description="The owner's API keys in Settings → Security, each with a level and what it may read. Open one to change it."
    >
      <ShowcaseLabel>
        Four programs: set to Act, carried over, Full autonomy, the command line’s own
      </ShowcaseLabel>
      <ShowcaseDemo>
        <QueryClientProvider client={client}>
          <TransportProvider transport={transport}>
            <ProgramsSection />
          </TransportProvider>
        </QueryClientProvider>
      </ShowcaseDemo>
    </PlaygroundSection>
  );
}

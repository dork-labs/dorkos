import { vi } from 'vitest';

/** Script the managed directory and a complete system Node/npm pair for installer tests. */
export function provisionFiles() {
  return {
    mkdir: vi.fn(async () => undefined),
    rm: vi.fn(async () => undefined),
    realpath: vi.fn(async (file: string) => file),
    stat: vi.fn(async () => ({ isFile: () => true })),
  };
}

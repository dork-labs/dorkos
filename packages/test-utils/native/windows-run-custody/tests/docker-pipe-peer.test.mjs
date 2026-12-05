import process from 'node:process';
import test from 'node:test';
import { runDockerPipePeerWitness } from './docker-pipe-peer-witness.mjs';

test(
  'a private pipe recognizes its exact Windows child and another child survives cancellation',
  {
    skip: process.platform !== 'win32' || process.arch !== 'x64',
    timeout: 120_000,
  },
  async (context) => {
    const receipt = await runDockerPipePeerWitness();
    context.diagnostic(JSON.stringify(receipt));
  }
);

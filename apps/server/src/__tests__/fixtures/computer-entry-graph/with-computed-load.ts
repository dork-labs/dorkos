// W3: the computer entry plus a load by a name no walk can read. The import-graph test must fail it.
import '../../../computer-entry.js';

const chosen = process.argv[2] ?? 'node:os';
await import(chosen);

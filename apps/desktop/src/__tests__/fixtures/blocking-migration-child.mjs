// A made-up server child during a data update: it says so, then holds its event
// loop the way a synchronous migration does, then says it finished. Forked by
// `migration-message-flush.test.ts`.
import process from 'node:process';

const blockMs = Number(process.argv[2]);

process.send({ type: 'migrating', total: 1, firstBoot: false });

const until = Date.now() + blockMs;
while (Date.now() < until) {
  // Busy on purpose: no timer, no I/O, no turn of the event loop.
}

process.send({ type: 'migrated', blockEndedAt: Date.now() }, () => process.disconnect());

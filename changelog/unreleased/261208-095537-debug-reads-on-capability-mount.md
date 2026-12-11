---
covers:
  - 'feat(api): the seven debug reads move onto the capability mount (DOR-4978)'
---

### Changed

- DorkOS's diagnostic reads (who is working, recent refusals, live chats, a room's conversations, one delivery's steps and the document metrics) now go through the same door as DorkOS's other reads. Nothing changes for you: the addresses, the answers and who may read them are the same.
- In the API document, these seven reads have new operation names: `debug.listDispatches` is now `debug.dispatches`, `debug.listRefusals` is `debug.refusals`, `debug.listPhantomCancellations` is `debug.phantom_cancellations`, `debug.getProjectors` is `debug.projectors`, `debug.getRoomsBindings` is `debug.room_bindings`, `debug.getRelayTraces` is `debug.relay_trace` and `debug.getDocChannels` is `debug.doc_channel_metrics`. A generated client needs regenerating.

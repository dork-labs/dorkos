---
covers:
  - 'feat(api): the seven debug reads move onto the capability mount (DOR-4978)'
  - "fix(api): the doc metrics read takes the mount's owner bar; files under 500 lines (DOR-4978)"
  - 'fix(api): debug read wording passes the vocabulary gate (DOR-4978)'
  - 'fix(api): every app composition hands the doors the owner-bar policy (DOR-4978)'
  - 'fix(api): tests follow the debug-reads move after the merge (DOR-4978)'
---

### Changed

- DorkOS's diagnostic reads (who is working, recent refusals, live chats, a room's conversations, one delivery's steps and the document metrics) now go through the same door as DorkOS's other reads. The addresses, the answers and who may read them stay the same.
- The document metrics still answer only the owner, in the DorkOS app. When they refuse someone, the answer now says why, like other owner-only pages: an agent or a program gets `person_only`, a page from another site gets `origin_not_allowed`, and another signed-in person still gets `owner_only`. Before, every refusal said `owner_only`.
- In the API document, these seven reads have new operation names: `debug.listDispatches` is now `debug.dispatches`, `debug.listRefusals` is `debug.refusals`, `debug.listPhantomCancellations` is `debug.phantom_cancellations`, `debug.getProjectors` is `debug.projectors`, `debug.getRoomsBindings` is `debug.room_bindings`, `debug.getRelayTraces` is `debug.relay_trace` and `debug.getDocChannels` is `debug.doc_channel_metrics`. A generated client needs regenerating.

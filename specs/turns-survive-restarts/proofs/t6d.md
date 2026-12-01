# T6d: proof cases

Status: built. Work item: DOR-5505. Pull requests: #4653.

The step is in the build order (section 9 of [the specification](../02-specification.md#9-build-order)); the rules every case follows are in [section 8](../02-specification.md#8-proof). Only this step edits this file.

## Tier A: kill cases

`apps/server/src/services/runs/__tests__/restart-matrix.test.ts` and the files a row names.

| Case | Kill point                                                                                                 | After the restart                                                                                                                                                                                                                                                                          | Provable after |
| ---- | ---------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------- |
| K16  | a message from the web waiting `machine_full` (T6d, §3.7; `restart-matrix-composer.test.ts`)               | kept `queued`; handed over once by the next boot's worker, with the words it was sent, and ends `completed`; its start then holds no `content` or `seedContext`; a third boot runs nothing again                                                                                           | T6d            |
| K17  | a heartbeat's beat, and a relay delivery, before they start (`restart-matrix-composer.test.ts`)            | `cancelled` `start_lost`, as before T6d; neither start ever held `content`                                                                                                                                                                                                                 | T6d            |
| K18  | a chat message that opened a new direct chat, while running (K4's form; `restart-matrix-composer.test.ts`) | one continuation, attempt 2, that runs to `completed` as the chat that sent it; it carries no `newDirectChat`, `seedContext` or `content`; the dead run's start keeps no `seedContext`; a sender's teammate bound and carried hold reach the continuation as its ceiling and outsider mark | T6d            |

## Dispatcher feed cases

`apps/server/src/services/runs/__tests__/dispatcher-feed.test.ts` and the files a row names.

| Case | What happens                                                                                                                                                  | The record shows                                                                                                                                                                           | Provable after |
| ---- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------- |
| F36  | A message from the web into a running chat, queued as a row behind its turn; that run ending; a spin-off with a seed context ending (`hand-over-now.test.ts`) | Once the row is recorded, the run's start holds no `content` while the run still waits; after the end, none; the spin-off's start keeps its level and launcher but no `seedContext`        | T6d            |
| F37  | Every non-test server file that reaches a start payload (`composer-words-reader.test.ts`)                                                                     | One reader of a payload's `content` (`composerWordsOf`), called only by `SpaceTurnPort.wordsOf`; a payload parsed with its schema never carries the words; the rules catch made-up readers | T6d            |

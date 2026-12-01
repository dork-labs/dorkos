# Proof cases for turns survive restarts

Each step of the build order (section 9 of [the specification](../02-specification.md#9-build-order)) keeps its proof cases here, in one file named for the step. Section 8 of the specification holds the rules every case follows and lists these files.

## How a step uses its file

- Only that step edits its file. Its first lines say what is built and name its pull requests, so the plan table in section 9 does not change.
- Ids never change and are never reused. A Tier A kill case is `K`, a dispatcher feed case is `F`.
- A step not yet finished has a block of ids reserved in its file. A step that needs more takes the next free block below and moves this line on in the same pull request. It takes the block in its first pull request, not its last, so two steps rarely want this line at once.

## Next free block

F159 to F168, K59 to K63.

F66 is taken by the pull request for DOR-4440, which adds it to the file for its step.

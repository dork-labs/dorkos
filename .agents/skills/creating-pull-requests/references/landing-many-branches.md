# Landing many branches at once

When one programme has several branches in flight, opening each PR is the easy half. The
branches then have to survive each other and the merge queue. This is what a 20-batch
programme taught (167 findings, 2026-09). Everything in `SKILL.md` still holds for each PR;
this file adds only what changes when there are many.

## Order the waves by what each branch touches

Before you start any work, write down for each branch what it will edit: folders, shared
parts, user-visible strings, config files. Order the waves from that list, not from priority.

- **Foundation first.** Shared parts, design tokens and other code many branches build on go
  in an early wave, so later branches build on the new version instead of racing it.
- **Same-domain sweeps travel together.** All the copy edits in one wave, all the layout
  fixes in another. Their conflicts get settled once, between siblings that know about each
  other.
- **A dependent branch does not wait for its dependency to merge.** It stacks on that branch
  (`SKILL.md`, "Stack on a PR you depend on") and lands with it.
- **File moves and renames go last.** A move collides with every branch that has the file
  open, and it is the one change that cannot be rebased cheaply.
- **Same-surface tickets land as one PR or in a strict sequence.** When two tickets touch one
  component family, put them in one PR, or cut the second branch from the first one's merged
  commit, not its in-flight tip. Rebasing a same-surface stack later always costs more.
- **Hold a ceiling on live worktrees.** The 2026-09 programme held at four; past that,
  rebasing cost more than the parallel work saved. Pick a number for your machine and keep it.

## Rebasing a branch that fell behind

- **Resolve to both intents.** Keep what the incoming change meant and what yours meant;
  do not pick a side by reflex. When one side deleted what the other edited, the deletion
  wins, and the edit's intent goes somewhere else if it still matters.
- **A stacked branch whose base just merged:** take the merged state as the base and apply
  your change again on top, rather than resolving hunk by hunk. Treat each component and its
  test as one unit. A mixed resolution gives a green suite that checks a contract the code
  no longer has.
- **Semantic conflicts have no markers.** After the rebase, follow "A textually clean merge
  is not a semantically clean one" in `SKILL.md`, then push; CI runs the full suite.
- **Give a repeat rebase to the chat that owns the branch.** Continue that worker chat or
  helper rather than starting a fresh one: it already knows the conflict history.

## Trying two in-flight branches together

Once a PR is in the merge queue, the queue does this for you: it tests the PR on top of
`main` plus everything ahead of it. Before that, try it by hand from your branch, and throw
the trial away after:

```bash
git merge --no-commit --no-ff <other-branch-ref>
pnpm vitest run <the tests both branches touch>   # a full run goes through `pnpm heavy`
git merge --abort
```

## Closing out the programme

Keep a list of everything you leave out, the moment you find it, with enough context to act
on. Before you call the programme done, settle each item by the review-findings rule
([prioritization.md](../../../../contributing/prioritization.md#review-findings-fix-note-or-file-a-must)):
fix it, note it as a `## Left out` line in the last PR's body, or file it only if it is a
Must.

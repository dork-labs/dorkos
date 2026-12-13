---
name: git-commit
description: Stage, validate, and commit changes with lint and type checks
argument-hint: '[-m "message"] [--amend] [--no-verify] [files...]'
allowed-tools: Bash, Read, Grep
---

# Git Commit

Stage and commit changes after validating that there are no lint or type errors.

## Arguments

Parse `$ARGUMENTS` for these optional flags:

| Argument       | Effect                                                 |
| -------------- | ------------------------------------------------------ |
| `-m "message"` | Use provided commit message instead of auto-generating |
| `--amend`      | Amend the previous commit instead of creating new one  |
| `--no-verify`  | Skip lint and typecheck validation                     |
| `<files...>`   | Stage only specified files (default: all changes)      |

**Examples:**

- `/git-commit` — Auto-generate message, stage all, validate
- `/git-commit -m "fix: resolve auth race condition"` — Use provided message
- `/git-commit --amend` — Amend previous commit
- `/git-commit src/lib/auth.ts` — Only stage and commit specific file
- `/git-commit -m "wip" --no-verify` — Quick WIP commit, skip checks

## Task

### Step 0: Parse Arguments

Extract flags from `$ARGUMENTS`:

- Check for `-m "..."` or `-m '...'` — store as `USER_MESSAGE`
- Check for `--amend` flag — store as `AMEND=true`
- Check for `--no-verify` flag — store as `SKIP_VERIFY=true`
- Remaining arguments are file paths — store as `FILES`

### Step 1: Run Validation Checks (unless --no-verify)

**Skip this step if `--no-verify` flag was provided.**

Run lint and typecheck in parallel. Both must pass before proceeding.

```bash
pnpm lint
```

```bash
pnpm typecheck
```

**If either fails**: Stop and report the errors. Do not proceed to commit.

### Step 2: Review Changes

Show the current state of the repository:

```bash
# Show status
git status

# Show staged changes
git diff --staged

# Show unstaged changes
git diff
```

### Step 3: Stage Changes

Stage changes for commit:

**If specific files were provided:**

```bash
git add <files...>
```

**Otherwise, stage all changes:**

```bash
git add -A
```

If there are no changes to commit (or stage), report this and stop.

### Step 4: Review Recent Commits

Check recent commit style for consistency:

```bash
git log --oneline -5
```

### Step 5: Generate Commit Message (unless -m provided)

**Skip this step if `-m "message"` was provided** — use the user's message directly.

Otherwise, analyze the staged changes and generate an appropriate commit message:

1. Look at `git diff --staged` to understand what changed
2. Summarize the nature of changes (feature, fix, refactor, docs, etc.)
3. Write a concise message focusing on "why" not "what"

### Step 5.5: Verification Gate

Before committing, verify all checks pass with FRESH evidence:

1. Confirm Step 1 validation passed (or was skipped with --no-verify)
2. Review the staged diff one more time
3. Ensure no incomplete work is being committed (no TODO markers, no commented-out code, no partial implementations)

Refer to the `verification-before-completion` skill: never claim work is ready to commit without fresh verification evidence.

### Step 6: Create Commit

**If `--amend` flag was provided:**

```bash
git commit --amend -m "$(cat <<'EOF'
<commit message here>

<your harness's attribution trailer, if it sets one>
EOF
)"
```

**Otherwise, create a new commit:**

```bash
git commit -m "$(cat <<'EOF'
<commit message here>

<your harness's attribution trailer, if it sets one>
EOF
)"
```

**Note**: When using `-m` with a user-provided message, still append the attribution trailer your harness asks for (Claude Code's `Co-Authored-By: Claude …` line, for example). Never claim another harness's authorship.

### Step 7: Verify

Confirm the commit was successful:

```bash
git log -1 --oneline
git status
```

## Output Format

```
Git Commit

Validation:
  [x] Lint passed
  [x] Typecheck passed

Changes:
  - X files changed
  - [brief summary of changes]

Commit:
  [hash] [commit message first line]

Status: Ready to push
```

## Edge Cases

- **Lint fails**: Report errors, suggest fixes, do not commit (unless `--no-verify`)
- **Typecheck fails**: Report errors with file locations, do not commit (unless `--no-verify`)
- **No changes**: Report "Nothing to commit, working tree clean"
- **Merge conflict markers**: Warn user about unresolved conflicts
- **Large number of files**: Summarize by category (e.g., "15 component files, 3 test files")
- **--amend on pushed commit**: Warn user that amending will require force push
- **Specified files don't exist**: Report which files weren't found, stage what exists

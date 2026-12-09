### Changed

- An agent's `git commit` and `git push` no longer wait in the computer's line for heavy jobs. They run at once.
- When every heavy-job slot is taken but the computer has memory to spare, the next job in line can start too, up to three at a time.

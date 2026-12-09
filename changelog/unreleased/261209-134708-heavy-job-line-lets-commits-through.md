### Changed

- An agent's `git commit` and `git push` no longer wait in the computer's line for heavy jobs. They start within about a minute, even while a build runs.
- When every heavy-job slot is taken but the computer has memory to spare, the next job in line can start too, up to three at a time.

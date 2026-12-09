---
covers:
  - "fix(runtimes): an agent's chat that runs out of usage moves to another account by itself"
---

### Fixed

- An agent's chat that runs out of usage in the middle of its work now moves to another account by itself and keeps going, instead of waiting for you. It only moves to accounts you let agents pick, never your main sign-in unless you let agents use it, and never one that is 80% used or more. Chats already waiting move as soon as an account has room. Your own chats still wait for your choice.

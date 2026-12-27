---
covers:
  - 'fix(auth): hardening for API keys that open terminals'
---

### Changed

- Hardening for API keys: a key opens a terminal without asking you only at **Full autonomy**. Set a key's level in Settings → Login & security → Programs. The key saved for the command line works on the computer DorkOS runs on.
- Lowering a key's level closes the terminals it opened.
- Terminal log lines use a short label.

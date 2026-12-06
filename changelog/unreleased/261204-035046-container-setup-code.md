---
covers:
  - 'fix(auth): containers use the setup code for the first sign-up'
---

### Changed

- A Docker container now asks for a setup code when you create the owner account. Run `docker logs dorkos` to read it, then sign up in your browser. Until the owner exists, the container shows only the sign-up page.

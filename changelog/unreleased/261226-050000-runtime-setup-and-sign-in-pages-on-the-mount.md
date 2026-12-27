---
covers:
  - 'refactor(server): a capability can ask only that its caller is at this computer'
  - 'feat(api): runtime setup, vendor sign-ins and the sign-in page move onto the capability mount'
  - 'fix(api): a sign-in request that names its runtime in the body hears the caller check first'
  - 'refactor(server): leave out a front-door subject nothing on this branch uses'
---

### Changed

- Setting up a runtime now goes through the same door as DorkOS's other actions: starting a sign-in, choosing the DorkOS model, finding Ollama, checking an account's usage and hiding a found account folder. So does the page a sign-in ends on. Each still answers only the people and the computer it did before.

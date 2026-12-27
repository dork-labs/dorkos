---
covers:
  - 'feat(server): name five more things a confirm hold may guard'
  - 'refactor(server): list the owner sentences for unlinking and model setup'
  - 'refactor(server): let the front-door bar guard eight more things'
  - 'refactor(server): let the front-door bar guard adding and removing a package source'
  - 'refactor(shared): list what a decision bar may guard besides permissions'
  - "refactor(server): run a decision bar's declared subject on the mount"
  - 'refactor(api): closed lists for how a capability answers and what it learns of its caller'
  - "refactor(api): split a capability's input and answer out of the mount"
  - 'refactor(api): a capability may pick its success status per call'
  - 'refactor(api): a capability may declare what its answer varies on'
  - "refactor(api): a capability's refusal may say how long to wait"
  - 'refactor(api): a capability may ask for a sign-in first'
  - "refactor(api): a capability's path segment may hold slashes"
  - 'refactor(api): a capability may take its whole JSON body as one field'
  - 'refactor(api): a capability may declare its own rate limit'
  - "refactor(api): a chat route's caller keeps its own name on the mount"
  - 'refactor(api): a capability may read which window called it'
  - 'refactor(api): a capability may read who is at the app'
  - 'refactor(api): a capability may read where an answer comes from'
  - 'refactor(api): what a capability opens may end with its sign-in'
  - 'refactor(api): a document capability gets its actor from the server'
  - 'refactor(api): a step-up hold may be bound to what the ask worked out'
  - "fix(api): a capability's declared headers go out on every refusal its handler gives"
  - 'refactor(server): give package sources a caller bar of their own'
  - 'refactor(server): the shared mount pieces pass the import and person-bar checks'
  - 'refactor(server): a capability can ask only that its caller is at this computer'
  - 'feat(api): runtime setup, vendor sign-ins and the sign-in page move onto the capability mount'
  - 'fix(api): a sign-in request that names its runtime in the body hears the caller check first'
  - 'refactor(server): leave out a front-door subject nothing on this branch uses'
---

### Changed

- Setting up a runtime now goes through the same door as DorkOS's other actions: starting a sign-in, choosing the DorkOS model, finding Ollama, checking an account's usage and hiding a found account folder. So does the page a sign-in ends on. Each still answers only the people and the computer it did before.
- Try again on a sign-in page now follows an API key’s level. A Read only key can’t use it, and an Ask first key waits for your yes each time. A key with no level counts as Read only. To keep using a key for this, give it a higher level in Settings → Login & security → Programs, or do it in the app.

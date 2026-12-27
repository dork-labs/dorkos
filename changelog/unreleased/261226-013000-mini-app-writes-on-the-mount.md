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
  - 'feat(api): approving mini apps, their project settings and saved data, and saving a chat folder move onto the capability mount'
  - 'fix(api): saving a chat folder asks who is calling before it says the folder is missing'
  - 'feat(api): listing what mini apps are asking moves onto the capability mount'
  - "refactor(api): changing a mini app's settings for one project keeps its own route for now"
  - "feat(api): changing a mini app's settings for one project moves onto the capability mount"
  - "fix(api): a confirmed change to a mini app's project settings saves to the project it was asked for"
  - 'refactor(server): leave out a front-door subject nothing on this branch uses'
---

### Changed

- Approving a mini app, changing its project settings, reading what it saved, listing what mini apps are asking, and saving a folder to chat in now go through the same door as DorkOS's other actions. Each approval still waits for "Confirm it's you" exactly when it did before.

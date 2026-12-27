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
  - 'feat(api): eight settings and agent file routes move onto the capability mount'
  - 'feat(api): syncing agent files and moving a skill take a signed-in person'
  - 'fix(api): a refused change to agent files says to use the app'
  - 'chore: shared lists for these routes'
  - 'chore: generated API docs and client for these routes'
  - 'refactor(server): leave out a front-door subject nothing on this branch uses'
---

### Changed

- Syncing agent files and moving a skill through the API now need you, signed in to DorkOS. No API key can do either any more, whatever its level, so a script that did needs another way: use the buttons in the app, or the `dorkos harness` commands on this computer. Both work as before.
- Unlinking your DorkOS account, turning your own link on, syncing agent files, moving a skill, reading your sign-in checks, reading what your agents are told, and listing the approvals that wait on you now go through the same door as DorkOS's other actions. Apart from the change above, who may use each one, and what it asks you to confirm, stays the same.

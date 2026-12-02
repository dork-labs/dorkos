---
covers:
  - 'feat(api): chat route changes that let more people reach an agent go through their own door'
  - 'fix(server): drop a route import entry the relay step-up no longer needs'
---

### Changed

- A chat route change that lets more people outside reach an agent still asks you to confirm it's you. In the API it now has its own address, and the app uses it for you. Moving a chat to another agent asks too, as before.
- Every other chat route change still happens at once, and now meets the same permission check an agent's chat route tool does.
- An agent can still ask for a wider chat route. It goes on your card, as before.

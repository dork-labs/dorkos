---
covers:
  - 'fix(relay): a chat route answers the kind of chat it is set to'
---

### Note for people upgrading

- A chat route limited to direct messages answers the direct messages it covers, ahead of a route for every chat. Only that route's agent can start direct chats there, and only if the route allows it. A route for one exact chat still comes first in that chat. If you have one, check that its agent and settings are what you want.
- A chat route can take direct messages, groups or every kind of chat. A route saved as "Broadcast channel" or "Thread" keeps its setting and gets no messages. The app says so and how to change it. For channels and threads, choose Group. The API refuses `channel` and `thread` on a new route.

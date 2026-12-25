---
covers:
  - 'fix(api): failed connection requests log no outside words, and the API docs say when extra fields are refused'
  - "fix(connectors): reviews, agents' requests and sign-ins log only the request's id and the kind of error"
  - "fix(connectors): every connection request logs only the request's id and the kind of error"
  - 'docs(api): say where the documented body is stricter than the server'
---

### Fixed

- When a connection request fails in a way DorkOS doesn’t recognize, the line it logs for that failure holds only the request’s id and the kind of error
- API: the docs now say when a request body refuses extra fields on paths that carry an id. What the API accepts is unchanged

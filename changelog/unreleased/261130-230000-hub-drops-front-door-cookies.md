---
covers:
  - 'fix(server): a hub drops the front door cookies before anything reads a request (DOR-5573)'
---

### Security

- Your DorkOS in the cloud now removes the hosted front door's own two cookies from every request and every live connection before anything on it reads them, so no route, extension or sign-in code can see, log or pass them on. The front door already removes them on its side; this is a second guard. Nothing you see changes (DOR-5573).

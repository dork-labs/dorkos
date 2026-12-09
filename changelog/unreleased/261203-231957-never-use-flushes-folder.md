---
covers:
  - 'fix(accounts): a never-use change flushes the root index, watcher roots and warm processes on that folder (DOR-3418)'
  - 'fix(accounts): a never-use flush re-derives first, keeps marks until close, and survives a failure (DOR-3418)'
  - 'fix(accounts): a launch asks again whether its folder is never-use before it starts (DOR-3418)'
  - 'fix(accounts): the launch re-check goes through claudeConfigDirEnv, adding no runtimes-to-health import (DOR-3418)'
---

### Security

- When you tell DorkOS never to use a Claude folder, it stops reading and watching that folder right away and closes idle Claude processes on it; a reply already running finishes first (DOR-3418).

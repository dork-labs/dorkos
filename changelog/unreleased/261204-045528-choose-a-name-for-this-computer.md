---
covers:
  - 'fix(cloud): a linked computer sends the name you choose, never its hostname (DOR-4991)'
---

### Changed

- Privacy: when you link this computer from Settings, you now choose the name your account shows for it. It starts as a plain name like "Mac 4F2", and you can change it before linking. With `dorkos cloud login`, use `--name`. While the code waits for approval, the app shows the name it is linking as.
- Privacy: your computer's own name (like "Sam's MacBook Pro"), which often includes your name, is no longer sent to your DorkOS account when you link or when the computer checks in.
- A computer you already linked keeps a name you chose when you link it again. A name from an older version, which may be the computer's own name, is replaced with a plain one. To replace a name your account already shows, unlink, then link again from Settings with a new name.
- Privacy: linking a computer for chatting from the web now suggests a plain name too, instead of the computer's own name.

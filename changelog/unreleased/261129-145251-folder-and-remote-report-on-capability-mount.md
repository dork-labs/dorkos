---
covers:
  - 'feat(api): making a folder and the remote access report move onto the capability mount (DOR-4978)'
---

### Changed

- Making a new folder in the folder picker, and the report of where remote access stands, now come from the same place as DorkOS's other actions and reads. Their addresses and answers are the same. Both are now listed in the internal part of the API document.
- Only a person can make a folder now. An agent, or an API key while login is on, is told no. Before, any caller could.
- Making a folder with no request body at all now names the two missing fields, as an empty body always did.

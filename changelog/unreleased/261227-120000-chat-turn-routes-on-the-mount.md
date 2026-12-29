---
covers:
  - 'feat(api): sending a message, seven more chat routes and eight settings routes move onto the capability mount'
  - 'fix(api): two chat routes say when the chat’s runtime isn’t running here'
  - 'fix(approvals): the card for changing an agent uses the words on its profile'
---

### Changed

- These go through the same door as DorkOS's other actions, at the same addresses:
  - **In a chat:** sending a message, editing, removing or sending a waiting message, answering what the chat asks, running a command, pressing a widget's button, and listing the hooks you declined.
  - **In settings:** moving a backup, finishing first run, restarting DorkOS, letting an agent use a browser profile, choosing DorkOS credits, linking this computer, previewing a package and changing an agent's details.
- An API key can't change, remove or send a waiting message, answer a chat's question, move a backup, finish first run, let an agent use a browser profile, choose DorkOS credits as a default or link this computer to a hub. One that tries gets the code `person_only`.
- A message with a mistake in it gets a `400` before DorkOS looks for the chat.
- When an agent removes a message another chat sent, the sender sees that agent's name.
- When an agent has to wait for your yes to change an agent's details, the answer is `202` with `status: "approval_required"`, and nothing changes until you approve. The approval card names the agent, uses the words on its profile, names who it would report to, and shows every character of each new value. Only you see those values. A change too long for one card gets a `400` that names its longest part.
- An agent can't turn an agent's limits (`NOPE.md`) or memory (`MEMORY.md`) on or off by changing its details. For limits, it asks you with `update_agent_boundaries`.
- An agent whose turn has read words from outside can't change what an agent is told, such as its persona, or waits for your yes, unless its chat is at **Full autonomy**.
- When an agent changes another agent's details, the answer leaves out that agent's private fields.

### Note for people upgrading

- An API key needs **Full autonomy** to run a chat command such as `/compact`, press a button in a chat's widget, restart DorkOS, preview a package or change an agent's details. A key at any other level gets a `403`. To let a script do this, open Settings → Login & security → Programs and set its key to Full autonomy.
- If you generate a client from DorkOS's API document, regenerate it and update the method names you call. The paths stay the same. Eight operation ids have new names (old → new):
  - `sessions.createMessages` → `sessions.send_message`
  - `sessions.updateQueue` → `sessions.update_queued_message`
  - `sessions.deleteQueue` → `sessions.remove_queued_message`
  - `sessions.createQueueSteer` → `sessions.send_queued_message`
  - `sessions.createAnswers` → `sessions.answer_ask`
  - `mesh.updateAgents` → `mesh.update_agent`
  - `marketplace.previewPackages` → `marketplace.preview_package`
  - `cloud.updateCreditsDefault` → `cloud.set_default_credits`

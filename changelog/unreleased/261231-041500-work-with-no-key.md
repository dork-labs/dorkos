---
covers:
  - 'feat(server): work a script starts with no key of its own runs as Read only'
---

### Note for people upgrading

- **Agent work a script starts without a key of its own is Read only.** That means a script that uses `MCP_API_KEY` or the local MCP token, or one that sends no key once DorkOS has an owner account. The agent can read and answer. Inside a skill, only commands that are plain reads run.
- **When that work needs to change something, it waits for you.** A card shows in its chat in the app, and the script's run stays open until you answer.
- **To let a script do more, give it its own key.** Make a program in Settings → Login & security → Programs and raise its level. Then use its key in the script.
- **When you use a skill from a device on your own network, only commands in it that are plain reads run, unless the chat is at Full autonomy.** To run the others, turn on "Run agents from this device" for it in Settings → Login & security → Signed-in devices, or use the skill in a new chat on the computer running DorkOS. Some other turns DorkOS limits follow the same rule. The chat tells you when a command didn't run.

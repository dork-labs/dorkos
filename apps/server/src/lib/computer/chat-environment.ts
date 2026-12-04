/** OpenCode session metadata key used for the guest's informational chat reference. */
export const COMPUTER_CHAT_METADATA_KEY = 'dorkos.sessionId';

/** Source for the guest-only OpenCode hook. It sets metadata on one shell. */
export const COMPUTER_CHAT_ENV_PLUGIN = `export default async ({ client }) => ({
  'shell.env': async ({ sessionID }, { env }) => {
    delete env.DORKOS_SESSION_ID;
    try {
      const visited = new Set();
      while (sessionID && !visited.has(sessionID) && visited.size < 32) {
        visited.add(sessionID);
        const result = await client.session.get({ path: { id: sessionID } });
        const chat = result.data?.metadata?.[${JSON.stringify(COMPUTER_CHAT_METADATA_KEY)}];
        if (typeof chat === 'string' && chat.length && !chat.includes(String.fromCharCode(0))) {
          env.DORKOS_SESSION_ID = chat;
          return;
        }
        sessionID = result.data?.parentID;
      }
    } catch {
      // A missing chat reference does not fail the shell.
    }
  },
});
`;

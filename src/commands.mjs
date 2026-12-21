// The bot used to add one slash command, /ci. It has none now: everything it does runs by itself, and the
// click-to-view trace is reached through the internal API (src/api.mjs) from the relays page.
// On start it deletes its old /ci from each server. Only that one command: the application may be shared with
// another bot, so the command list is never replaced as a whole.
export const LEGACY_COMMAND = 'ci';

export async function removeLegacyCommand(rest, appId, gid) {
  const path = `/applications/${appId}/guilds/${gid}/commands`;
  const old = ((await rest.call('GET', path)) || []).find((c) => c.name === LEGACY_COMMAND);
  if (!old) return false;
  await rest.call('DELETE', `${path}/${old.id}`);
  return true;
}

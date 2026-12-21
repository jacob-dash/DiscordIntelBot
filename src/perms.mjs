// Who can see a channel, worked out the way Discord does it.

export const P = {
  ADMIN: 1n << 3n,
  MANAGE_CHANNELS: 1n << 4n,
  MANAGE_GUILD: 1n << 5n,
  VIEW: 1n << 10n,
  SEND: 1n << 11n,
  MANAGE_MESSAGES: 1n << 13n,
  EMBED_LINKS: 1n << 14n,
  MANAGE_ROLES: 1n << 28n,
};
export const ALL = (1n << 60n) - 1n;

// Server-wide permissions. Owners and administrators get everything and no overwrite can take it away.
export function basePerms(guild, member) {
  if (member.id === guild.owner_id) return ALL;
  let p = BigInt((guild.roles.get(guild.id) || { permissions: '0' }).permissions);
  for (const id of member.roles) {
    const role = guild.roles.get(id);
    if (role) p |= BigInt(role.permissions);
  }
  return p & P.ADMIN ? ALL : p;
}

export function channelPerms(guild, channel, member) {
  let p = basePerms(guild, member);
  if (p === ALL) return ALL;
  const ow = channel.permission_overwrites || [];
  const everyone = ow.find((o) => o.id === guild.id);
  if (everyone) p = (p & ~BigInt(everyone.deny)) | BigInt(everyone.allow);
  let allow = 0n;
  let deny = 0n;
  for (const o of ow) {
    if (Number(o.type) === 0 && o.id !== guild.id && member.roles.includes(o.id)) {
      allow |= BigInt(o.allow);
      deny |= BigInt(o.deny);
    }
  }
  p = (p & ~deny) | allow;
  const own = ow.find((o) => Number(o.type) === 1 && o.id === member.id);
  if (own) p = (p & ~BigInt(own.deny)) | BigInt(own.allow);
  return p;
}

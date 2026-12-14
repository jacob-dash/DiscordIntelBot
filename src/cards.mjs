// Text helpers and the member card posted for joins and /ci whois.

export const snowflakeMs = (id) => Number((BigInt(id) >> 22n) + 1420070400000n);
export const stamp = (ms, style = 'f') => `<t:${Math.floor(ms / 1000)}:${style}>`;
export const displayName = (m) => m.nick || m.global_name || m.username || m.id;

// "3 years 2 months", "12 days", "5 hours", "40 s"
export function span(ms) {
  const s = Math.max(0, Math.round(ms / 1000));
  const units = [['year', 31557600], ['month', 2629800], ['day', 86400], ['hour', 3600], ['minute', 60]];
  const parts = [];
  let rest = s;
  for (const [name, size] of units) {
    const n = Math.floor(rest / size);
    if (n) { parts.push(`${n} ${name}${n === 1 ? '' : 's'}`); rest -= n * size; }
    if (parts.length === 2) break;
  }
  return parts.length ? parts.join(' ') : `${s} s`;
}

// How the member got in, from Discord's member search (join_source_type).
export function sourceText(src) {
  if (!src || src.join_source_type == null) return null;
  const by = src.inviter_id ? ` made by <@${src.inviter_id}>` : '';
  switch (src.join_source_type) {
    case 1: return 'Added as a bot';
    case 2: return 'Added by an integration';
    case 3: return 'Server Discovery';
    case 4: return 'Student Hub';
    case 5: return `Invite \`${src.source_invite_code || 'unknown'}\`${by}`;
    case 6: return `Vanity link \`${src.source_invite_code || ''}\``;
    case 7: return 'Approved join request';
    default: return `Other (type ${src.join_source_type})`;
  }
}

// opts: { title, src (member search row), before ({ n, left } from earlier visits), newDays }
export function memberCard(guild, m, { title, src, before, newDays }) {
  const made = snowflakeMs(m.id);
  const ageDays = (Date.now() - made) / 86400000;
  const fresh = ageDays < newDays;
  const notes = [];
  if (fresh) notes.push(`**New account**: ${span(Date.now() - made)} old`);
  if (m.bot) notes.push('**Bot account**');
  if (!m.avatar) notes.push('No profile picture');
  if (m.pending) notes.push('Has not passed the rules screen yet');
  const fields = [
    { name: 'Account created', value: `${stamp(made, 'D')} (${stamp(made, 'R')})`, inline: true },
    { name: 'Joined', value: m.joined_at ? `${stamp(Date.parse(m.joined_at), 'f')} (${stamp(Date.parse(m.joined_at), 'R')})` : 'unknown', inline: true },
  ];
  const how = sourceText(src);
  if (how) fields.push({ name: 'Came in through', value: how });
  if (before && before.n) fields.push({ name: 'Been here before', value: `${before.n} time${before.n === 1 ? '' : 's'}${before.left ? `, last left ${stamp(before.left, 'R')}` : ''}` });
  else if (m.flags & 1) fields.push({ name: 'Been here before', value: 'Yes (Discord marks this as a rejoin)' });
  if (m.tag) fields.push({ name: 'Server tag worn', value: `\`${m.tag}\`${m.tag_guild ? ` (server id ${m.tag_guild})` : ''}`, inline: true });
  if (notes.length) fields.push({ name: 'Notes', value: notes.join('\n') });
  const card = {
    color: fresh || (before && before.n) ? 0xd97757 : 0x3a3834,
    description: `**${title}:** <@${m.id}> **${displayName(m)}** (\`${m.username}\`, id ${m.id})`,
    fields,
    footer: { text: `${guild.name}: ${guild.member_count} members` },
  };
  if (m.avatar) card.thumbnail = { url: `https://cdn.discordapp.com/avatars/${m.id}/${m.avatar}.png?size=128` };
  return card;
}

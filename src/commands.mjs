// The one slash command, /ci, and its subcommands. Administrators only.
const sub = (name, description, options = []) => ({ type: 1, name, description, options });
const channel = (name, description, required = false) => ({ type: 7, name, description, required, channel_types: [0, 5] });

export const COMMAND = {
  name: 'ci',
  type: 1,
  description: 'Counter-intelligence: find relays and leakers',
  default_member_permissions: '8',
  dm_permission: false,
  options: [
    sub('probe', 'Post a canary and see whether the channel is being copied', [
      channel('channel', 'Channel to test (default: this one)'),
      { type: 3, name: 'text', description: 'What the canary message says', max_length: 300 },
      { type: 5, name: 'keep', description: 'Leave the canary messages in place, so later reposts are caught too' },
    ]),
    sub('hunt', 'Find which account is relaying a channel', [
      channel('channel', 'Channel being copied (default: this one)'),
      { type: 3, name: 'mode', description: 'auto: canaries decide. manual: you say whether each check showed up', choices: [{ name: 'auto', value: 'auto' }, { name: 'manual', value: 'manual' }] },
      { type: 8, name: 'role', description: 'Only test members with this role' },
      { type: 4, name: 'quiet_days', description: 'Only test members with no sign of life in this many days', min_value: 1, max_value: 365 },
    ]),
    sub('stop', 'Stop the running hunt and put permissions back'),
    sub('status', 'Settings, canaries that were posted again, recent hunts'),
    sub('sentinel', 'Probe a channel on a schedule', [
      channel('channel', 'Channel to probe', true),
      { type: 4, name: 'hours', description: 'About every this many hours (0 = off)', required: true, min_value: 0, max_value: 720 },
    ]),
    sub('set', 'Where the bot reports, and what its canary messages say', [
      channel('log', 'Channel for alerts and hunt results'),
      channel('joins', 'Channel for joins and leaves'),
      { type: 3, name: 'text', description: 'Default text of canary messages', max_length: 300 },
    ]),
    sub('lurkers', 'Members who can read a channel and never show a sign of life', [
      channel('channel', 'Channel (default: this one)'),
      { type: 4, name: 'days', description: 'Look back this many days (default 30)', min_value: 1, max_value: 365 },
    ]),
    sub('gate', 'Post a click-to-view message: every reader is logged and gets a marked copy', [
      { type: 3, name: 'text', description: 'The text readers get after pressing View', required: true, max_length: 1800 },
      channel('channel', 'Channel (default: this one)'),
      { type: 3, name: 'title', description: 'The line everyone sees above the button', max_length: 300 },
    ]),
    sub('gates', 'Who pressed View on recent click-to-view messages, and how often'),
    sub('trace', 'Whose copy is this leaked text?', [{ type: 3, name: 'found', description: 'The reference code, or the leaked text exactly as copied', required: true, max_length: 2000 }]),
    sub('whois', 'What the bot knows about a member', [{ type: 6, name: 'user', description: 'Member', required: true }]),
    sub('search', 'Members whose name contains some text', [{ type: 3, name: 'text', description: 'Text to look for, such as a corp ticker', required: true, max_length: 50 }]),
    sub('copyperms', 'Copy permission overwrites from one channel to another', [channel('source', 'Copy from', true), channel('target', 'Copy to', true)]),
    sub('lookup', 'Look up an EVE Online character', [{ type: 3, name: 'character_id', description: 'Character id', required: true, max_length: 12 }]),
  ],
};

// { sub: 'probe', opt: { channel: '123', keep: true } }
export function optionsOf(interaction) {
  const first = ((interaction.data && interaction.data.options) || [])[0] || {};
  const opt = {};
  for (const o of first.options || []) opt[o.name] = o.value;
  return { sub: first.name, opt };
}
